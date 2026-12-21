"""Hard limits for an agent command's build, enforced in the harness (plan 50 §3.8).

An agent command's agent (the Workflow builder and Deep Research; ``/plan``
later) works in one bounded loop: ask a little, build, check, finish.
The prompt asks for that loop; this middleware makes sure of it, whatever the
model does:

=====================  ======================================================
tool calls             counted per distinct call id (a call re-run on a
                       ``/resume`` counts once)
ask rounds             each call of a pausing tool (``ask_user``, or one of
                       the session's ``pausing_tools`` such as Deep
                       Research's clarify and plan confirms) is one round;
                       past the limit the call is refused and the model is
                       told to assume
wall clock             only the time the agent works counts: a pause on a
                       pausing tool or on an approval gate (waiting for
                       the user) does not
output tokens          the model's ``usage_metadata.output_tokens``, summed
=====================  ======================================================

**Ask before giving up.** An agent command must not end on a prose reply
when it has nothing to show and never asked the user what they want (a vague
request such as "can you build workflows?"). When the session says so
(:meth:`BudgetedBuild.must_ask_first`), a final reply with no tool calls is
turned into an ``ask_user`` call with the session's opening questions
(:meth:`BudgetedBuild.opening_questions`): the reply's text stays, the run
pauses on the questions, and the build goes on with the answers. The prompt
asks the model to do this itself; this is the guarantee, once per build.

A tool that raises counts as an error of the build (:attr:`BudgetedBuild.errors`),
so a build that ends empty because of it reads as failed, not as answered.

What a "tool call" is, is the session's: by default every distinct call, but
a session may count only some (:attr:`BudgetedBuild.tool_calls`, fed by
:meth:`BudgetedBuild.on_tool_call` for each call that passed the budget) —
Deep Research counts its searches and page reads, not its own bookkeeping.

**Soft limit** (any budget reached): every tool but the session's terminal
ones (the finish call) is refused with the session's "finish now"
(:meth:`BudgetedBuild.soft_refusal`, announced once through
:meth:`BudgetedBuild.on_budget_spent`), so the model wraps up on its own. **Hard limit** (calls past the soft limit by ``hard_extra_calls``,
time past it by ``hard_time_factor``, or the token cap): before the next model
call the session is stopped (:meth:`BudgetedBuild.force_stop`) and the run
ends with the session's closing text — no further model call is made.

When the agent ends on its own without finishing, :meth:`BudgetedBuild.settle`
closes the session (the Workflow builder finishes its draft, or reports that
nothing was built). The session is the agent's: this module never logs
arguments or results, only counts.
"""
from __future__ import annotations

import time
import uuid
from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

from langchain.agents.middleware.types import AgentMiddleware, ToolCallRequest, hook_config
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.errors import GraphBubbleUp, GraphInterrupt
from langgraph.types import Command

from core.logging import get_logger

logger = get_logger(__name__)


@dataclass(frozen=True)
class BuildLimits:
    """One build's budget."""

    max_tool_calls: int = 60
    max_ask_rounds: int = 2
    max_seconds: float = 240.0
    max_output_tokens: int = 40_000
    #: The hard stop comes this many calls after the soft limit…
    hard_extra_calls: int = 5
    #: …or at this multiple of the wall-clock budget.
    hard_time_factor: float = 1.25
    #: The soft token limit is this share of the cap (the hard stop is the cap).
    soft_token_share: float = 0.9


@dataclass
class BudgetedBuild(ABC):
    """What a bounded build counts, and how it stops. One per run (its legs share it)."""

    limits: BuildLimits = field(default_factory=BuildLimits)
    call_ids: set[str] = field(default_factory=set)
    ask_ids: set[str] = field(default_factory=set)
    output_tokens: int = 0
    counted_messages: set[str] = field(default_factory=set)
    active_seconds: float = 0.0
    leg_started: float | None = None
    paused: bool = False
    finished: bool = False
    #: Tool calls that raised, or found a service down: a build that ends empty failed.
    errors: int = 0
    #: The stream writer of the current leg (card events go there).
    writer: Callable[[Any], None] | None = None

    #: Tools still allowed once the budget is spent (the finish call).
    terminal_tools: frozenset[str] = frozenset()
    #: The tool that pauses the build on a question (and that the forced opening questions call).
    ask_tool: str = "ask_user"
    #: More tools that pause the run on the user the same way (each call is an ask round).
    pausing_tools: frozenset[str] = frozenset()
    #: Tools behind an approval gate (LangChain's ``HumanInTheLoopMiddleware``, which
    #: pauses in ``after_model``, before the tools run): the clock stops for the wait.
    approval_tools: frozenset[str] = frozenset()
    #: Replies that called an approval tool: the user was asked something, so a build
    #: that then ends empty is not one that never asked (no forced opening questions).
    approvals_asked: set[str] = field(default_factory=set)

    # -- clock -------------------------------------------------------------
    def start_leg(self) -> None:
        """The agent starts (or resumes) working."""
        if self.leg_started is None:
            self.leg_started = time.monotonic()
        self.paused = False

    def stop_leg(self) -> None:
        """The agent stops working (a pause or the end): bank the leg's time."""
        if self.leg_started is not None:
            self.active_seconds += time.monotonic() - self.leg_started
            self.leg_started = None

    def elapsed(self) -> float:
        """Seconds the agent has worked on this build so far."""
        running = time.monotonic() - self.leg_started if self.leg_started is not None else 0.0
        return self.active_seconds + running

    # -- budgets -----------------------------------------------------------
    @property
    def tool_calls(self) -> int:
        return len(self.call_ids)

    @property
    def ask_rounds(self) -> int:
        return len(self.ask_ids)

    def soft_spent(self) -> str | None:
        """Which budget is spent (``calls``, ``time``, ``tokens``), or ``None``."""
        if self.tool_calls >= self.limits.max_tool_calls:
            return "calls"
        if self.elapsed() >= self.limits.max_seconds:
            return "time"
        if self.output_tokens >= self.limits.max_output_tokens * self.limits.soft_token_share:
            return "tokens"
        return None

    def hard_spent(self) -> str | None:
        """Which hard limit is reached, or ``None``."""
        if self.tool_calls >= self.limits.max_tool_calls + self.limits.hard_extra_calls:
            return "calls"
        if self.elapsed() >= self.limits.max_seconds * self.limits.hard_time_factor:
            return "time"
        if self.output_tokens >= self.limits.max_output_tokens:
            return "tokens"
        return None

    def is_pausing(self, name: str | None) -> bool:
        """Whether a tool pauses the run on the user (an ask round, clock stopped while it waits)."""
        return bool(name) and (name == self.ask_tool or name in self.pausing_tools)

    # -- the build's own behaviour ----------------------------------------
    def on_tool_call(self, name: str, call_id: str) -> None:
        """A non-pausing call passed the budget and is about to run (first time only)."""
        return None

    def soft_refusal(self, spent: str) -> str:
        """What a call refused at the soft limit returns to the model."""
        finish = " or ".join(sorted(self.terminal_tools)) or "finishing"
        return f"The build's budget is spent ({spent}). Call {finish} now."

    async def on_budget_spent(self, spent: str) -> None:
        """A call was refused at the soft limit (the card may say so)."""
        return None

    @abstractmethod
    async def on_ask(self) -> None:
        """The agent is asking the user (the card shows it)."""

    @abstractmethod
    async def force_stop(self, reason: str) -> str:
        """A hard limit ended the build: close it and return the answer's closing text."""

    @abstractmethod
    async def settle(self) -> None:
        """The agent ended on its own: close the build if it did not finish it."""

    async def on_answered(self) -> None:
        """The user answered (or skipped) the questions; the agent works again."""
        return None

    def must_ask_first(self) -> bool:
        """Whether a final reply now must become questions (nothing made, nothing asked yet)."""
        return False

    def opening_questions(self) -> list[dict[str, Any]]:
        """The ``ask_user`` questions asked when the agent would end without asking."""
        return []


def _refusal(request: ToolCallRequest, text: str) -> ToolMessage:
    call = request.tool_call
    return ToolMessage(content=text, tool_call_id=str(call.get("id") or ""), name=call.get("name"), status="error")


class BuildBudgetMiddleware(AgentMiddleware):
    """Counts and enforces one :class:`BudgetedBuild` (see the module docstring)."""

    def __init__(self, session: BudgetedBuild) -> None:
        super().__init__()
        self.session = session

    async def abefore_agent(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """A new leg of the build starts."""
        self.session.writer = getattr(runtime, "stream_writer", None) or self.session.writer
        self.session.start_leg()
        return None

    @hook_config(can_jump_to=["end"])
    async def abefore_model(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """Stop before a model call once a hard limit is reached."""
        session = self.session
        session.writer = getattr(runtime, "stream_writer", None) or session.writer
        if session.leg_started is None:
            session.start_leg()  # a resumed leg starts at its first model call
        reason = session.hard_spent()
        if reason is None:
            return None
        logger.info("build_hard_stop", "A build reached a hard limit", reason=reason,
                    tool_calls=session.tool_calls, output_tokens=session.output_tokens,
                    seconds=round(session.elapsed(), 1))
        text = await session.force_stop(reason)
        session.finished = True
        session.stop_leg()
        return {"messages": [AIMessage(content=text)], "jump_to": "end"}

    async def aafter_model(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """Add the reply's output tokens (each message once); turn a premature
        final reply into the session's opening questions (the module docstring)."""
        session = self.session
        messages = state.get("messages") if isinstance(state, dict) else getattr(state, "messages", None)
        last = messages[-1] if messages else None
        usage = getattr(last, "usage_metadata", None)
        key = str(getattr(last, "id", None) or id(last))
        if isinstance(usage, dict) and key not in session.counted_messages:
            session.counted_messages.add(key)
            session.output_tokens += int(usage.get("output_tokens") or 0)
        if isinstance(last, AIMessage) and any(
            call.get("name") in session.approval_tools for call in last.tool_calls or []
        ):
            # An approval gate pauses right after this hook (it must be listed before this
            # middleware, so its ``after_model`` runs after this one): bank the time now.
            # The leg starts again at the next tool call or model call.
            session.approvals_asked.add(key)
            session.stop_leg()
            return None
        if (
            isinstance(last, AIMessage) and not last.tool_calls and not session.finished
            and session.ask_rounds == 0 and not session.approvals_asked and session.must_ask_first()
        ):
            questions = session.opening_questions()
            if questions:
                logger.info("build_questions_forced", "A build would end without asking; asking the opening questions",
                            question_count=len(questions))
                call = {"name": session.ask_tool, "args": {"questions": questions},
                        "id": f"mx_ask_{uuid.uuid4().hex}", "type": "tool_call"}
                # Same message id: the reply is replaced in place (its text kept), and the
                # graph routes on to the tools, where the call pauses on the questions.
                return {"messages": [last.model_copy(update={"tool_calls": [call]})]}
        return None

    async def awrap_tool_call(
        self,
        request: ToolCallRequest,
        handler: Callable[[ToolCallRequest], Awaitable[ToolMessage | Command]],
    ) -> ToolMessage | Command:
        """Count the call; refuse it past a budget; keep the clock off while asking."""
        session = self.session
        call = request.tool_call
        name, call_id = call.get("name"), str(call.get("id") or "")
        runtime = getattr(request, "runtime", None)
        session.writer = getattr(runtime, "stream_writer", None) or session.writer
        first = call_id not in session.call_ids
        if session.finished:
            return _refusal(request, "The build is finished. Reply to the user in one or two sentences.")
        # Spent counts the calls made before this one (a refused call still counts).
        spent = session.soft_spent()
        if first:
            session.call_ids.add(call_id)

        if session.is_pausing(name):
            resuming = session.paused  # the same call, re-run on /resume with the user's answer
            if resuming:
                session.start_leg()
            elif first:
                if session.ask_rounds >= session.limits.max_ask_rounds:
                    return _refusal(request, (
                        f"No more questions: you already asked the user {session.ask_rounds} times. "
                        "Continue with reasonable assumptions and list them when you finish."
                    ))
                session.ask_ids.add(call_id)
            if not resuming:
                await session.on_ask()
            try:
                result = await handler(request)
            except GraphInterrupt:
                # The run pauses for the user's answer: the wait is not work.
                session.stop_leg()
                session.paused = True
                raise
            await session.on_answered()
            return result

        if spent is not None and name not in session.terminal_tools:
            await session.on_budget_spent(spent)
            return _refusal(request, session.soft_refusal(spent))
        if session.leg_started is None:
            session.start_leg()  # back from an approval gate's wait
        if first:
            session.on_tool_call(str(name or ""), call_id)
        try:
            return await handler(request)
        except GraphBubbleUp:
            raise  # an interrupt or a jump, not a failure
        except Exception:
            # Counted, then left to the tool-error middleware outside this one.
            session.errors += 1
            raise

    async def aafter_agent(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """The agent ended: close the build if it is still open, and bank the time."""
        session = self.session
        session.writer = getattr(runtime, "stream_writer", None) or session.writer
        if not session.finished:
            await session.settle()
            session.finished = True
        session.stop_leg()
        return None


__all__ = ["BudgetedBuild", "BuildBudgetMiddleware", "BuildLimits"]
