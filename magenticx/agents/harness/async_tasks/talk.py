"""How an agent writes to, and looks into, the agents one step from it (plan 56).

Two tools, the same for the orchestrator and for every sub-agent:

* ``message_agent`` — one message into the other's conversation, down to a
  sub-agent or up to the agent that started this one; only the direction
  changes;
* ``check_subagent`` — look into the work of one of your own sub-agents: an
  overview first, then the actions you choose. Never another conversation.

Both act as the run they were built for: the caller comes from the signed
launch claims bound here, never from an argument, so a model can only name a
task, and the runner refuses any that is not its own.

:class:`TaskTalkMiddleware` also delivers: before each model call it adds what
the run has not read yet, and marks it read once that call has gone through.
Until then the row stays unread, so a run cut in between leaves it for the
next one; a message already in the conversation is never added twice.
"""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Mapping
from datetime import datetime, timezone
from typing import Annotated, Any, Literal

import psycopg
from fastapi import HTTPException
from langchain.agents.middleware import AgentMiddleware
from langchain.tools import ToolRuntime
from langchain_core.messages import ToolMessage
from langchain_core.tools import BaseTool, StructuredTool, ToolException
from langgraph.types import Command
from pydantic import BaseModel, Field

from core.logging import get_logger
from harness.async_tasks.activity import MAX_OPEN, MAX_ACTIONS, SessionQuery
from harness.async_tasks.current import get_task_runner
from harness.async_tasks.mail import mail_ids, mail_message
from harness.async_tasks.notification import to_human_message
from harness.async_tasks.run_state import TaskRefused
from harness.async_tasks.token import LaunchClaims
from harness.tools.builtins import (
    CHECK_SUBAGENT_TOOL_NAME,
    MESSAGE_AGENT_TOOL_NAME,
    has_finished,
)

logger = get_logger(__name__)

#: ``to`` for the agent that started this one.
PARENT = "parent"

_TASK_ID = "the exact task_id returned by `start_async_task`"
_TEXT = Field(description="What you want it to know, do or answer, complete in itself. At most 4,000 characters.")


class CheckSubagentIn(BaseModel):
    """``actions`` opens those; every other field narrows the overview, and together they all apply."""
    task_id: str = Field(description=f"Which of your sub-agents: {_TASK_ID}.")
    actions: list[Annotated[int, Field(ge=1)]] | None = Field(default=None, max_length=MAX_OPEN, description=(
        f"Open these actions in full, by their numbers in the overview, at most {MAX_OPEN}: a tool's whole arguments "
        "and result, a thought, a message. Leave it out for the overview."))
    search: str | None = Field(default=None, max_length=200, description=(
        "Only actions where this regular expression matches, in a text, a tool's arguments or its result, with the "
        "words around the match. Case and accents do not matter. `price|cost` finds either."))
    show: Literal["all", "messages", "thoughts", "tools", "errors"] = Field(default="all", description=(
        "`messages`: only what it received and said. `thoughts`: only its thoughts. `tools`: only the tools it ran. "
        "`errors`: only tools that failed."))
    tool: str | None = Field(default=None, max_length=100, description="Only the runs of this tool, e.g. `write_file`.")
    start: Literal["end", "beginning"] = Field(default="end", description=(
        "Which end to look from: `end` for the latest actions first, `beginning` for how it started."))
    offset: int = Field(default=0, ge=0, description=(
        "Overview: how many actions to skip from that end. `limit: 10` shows the last ten, `limit: 10, offset: 30` ten "
        "further back."))
    limit: int = Field(default=30, ge=1, le=MAX_ACTIONS, description="Overview: how many actions to list.")
    page: int = Field(default=1, ge=1, description="With `actions` only: the next part, when they are too long for one look.")


class MessageChildIn(BaseModel):
    to: str = Field(description=f"Which of your sub-agents: {_TASK_ID}.")
    message: str = _TEXT


class MessageParentIn(BaseModel):
    to: Literal["parent"] = Field(default=PARENT, description="`parent`: the agent that started you.")
    message: str = _TEXT
    needs_reply: bool = Field(default=False, description=(
        "True only when you cannot finish without the reply: your task then stays open until it comes."))


class MessageBothIn(MessageParentIn):
    to: str = Field(description=f"`parent` for the agent that started you, or one of your sub-agents: {_TASK_ID}.")


_MESSAGE_DOWN = (
    "To a sub-agent of yours: a question, an answer it asked for, a correction, more work. While it works it reads "
    "the message at its next step, without being interrupted; one that has finished, failed or was stopped goes on "
    "with it from where it was."
)
_MESSAGE_UP = (
    "To the agent that started you: something only it can tell you, a reply to what it asked, or something it must "
    "know before you finish. Your result needs no message: it is handed back when you end."
)
_MESSAGE_TAIL = "Returns at once and nobody waits: whatever comes back reaches you later as a message."


async def _call(work: Awaitable[Any]) -> Any:
    """Carry a tool's work through, and turn a refusal into an error the model reads.

    Shielded: when the calling run is cancelled mid-call, a stored message is
    still delivered; only the tool's result is dropped.
    """
    try:
        return await asyncio.shield(asyncio.ensure_future(work))
    except (TaskRefused, HTTPException) as exc:
        raise ToolException(str(exc.detail)) from exc


def _tool(coroutine: Any, name: str, description: str, args: type[BaseModel]) -> BaseTool:
    return StructuredTool.from_function(
        coroutine=coroutine, name=name, description=description, args_schema=args, infer_schema=False,
        handle_tool_error=True,
    )


def talk_tools(claims: LaunchClaims, *, has_children: bool) -> list[BaseTool]:
    """The tools of one run: towards its sub-agents, its parent, or both."""
    has_parent = claims.caller_task_id is not None

    async def check_subagent(task_id: str, **query: Any) -> str:
        return await _call(get_task_runner().check_subagent(claims, task_id.strip(), SessionQuery(**query)))

    async def message_agent(
        message: str, runtime: ToolRuntime, to: str = PARENT, needs_reply: bool = False
    ) -> str | Command:
        to = to.strip()
        if has_parent and to == PARENT:
            await _call(get_task_runner().message_parent(claims, message, needs_reply=needs_reply))
            if needs_reply:
                return ("Sent. Go on with everything that does not depend on the reply. If nothing is left, end your "
                        "turn: your task stays open and you are woken with the reply.")
            return "Sent. Go on with your task."
        finished = has_finished(runtime.state, to)
        run = await _call(get_task_runner().message_child(claims, to, message, may_continue=finished))
        if run is None:
            return ("Sent. It keeps working and reads this at its next step. If it writes back you are told, even if "
                    "your turn has ended, so don't wait or check for it.")
        return _continued(runtime, to, run)

    tools: list[BaseTool] = []
    if has_children:
        tools.append(_tool(
            check_subagent, CHECK_SUBAGENT_TOOL_NAME,
            "Look into the work of one of your own sub-agents, running or finished. First you get an overview, one "
            "short entry for each action in order: what it received, thought and said, each tool it ran, how it went "
            "and how much came back, and what it is doing now. Then open with `actions` only those whose content you "
            "need, or find them with `search`. Instant, and the sub-agent does not notice.", CheckSubagentIn))
    if has_children or has_parent:
        ways = [_MESSAGE_DOWN] if has_children else []
        ways += [_MESSAGE_UP] if has_parent else []
        schema = (MessageBothIn if has_parent else MessageChildIn) if has_children else MessageParentIn
        tools.append(_tool(
            message_agent, MESSAGE_AGENT_TOOL_NAME, " ".join(["Write to another agent.", *ways, _MESSAGE_TAIL]), schema))
    return tools


def _continued(runtime: ToolRuntime, task_id: str, run: Mapping[str, Any]) -> Command:
    """The result for a sub-agent that had finished and goes on.

    Its tracked record is running again, or the middleware that watches the
    sub-agents (``client``) would take the old outcome for the new one. The
    text names the task: the normalizer draws its card from that.
    """
    text = (f"Sent. It had finished, and goes on with this and all its work so far; you are notified with the new "
            f"result. task_id: {task_id}")
    update: dict[str, Any] = {"messages": [ToolMessage(
        text, name=MESSAGE_AGENT_TOOL_NAME, tool_call_id=runtime.tool_call_id)]}
    tracked = (runtime.state.get("async_tasks") or {}).get(task_id)
    if tracked is not None:
        update["async_tasks"] = {task_id: {
            **tracked, "run_id": run["run_id"], "status": "running",
            "last_updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }}
    return Command(update=update)


class TaskTalkMiddleware(AgentMiddleware):
    """Gives a run its talk tools and delivers what it has not read (see module doc)."""

    def __init__(self, claims: LaunchClaims, *, has_children: bool) -> None:
        super().__init__()
        self._claims = claims
        self._unmarked: list[dict[str, Any]] = []
        self.tools = talk_tools(claims, has_children=has_children)

    async def abefore_model(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        """Add the unread messages, oldest first. Fails open: they stay unread."""
        try:
            unread = await get_task_runner().inbox(self._claims)
        except (psycopg.Error, HTTPException) as exc:
            self._warn("async_task_inbox_failed", "Could not read a run's messages from other agents", exc)
            return None
        if not unread:
            return None
        self._unmarked = unread
        known = mail_ids(state.get("messages") or [])
        new = [mail for mail in unread if mail["message_id"] not in known]
        return {"messages": [to_human_message(mail_message(mail)) for mail in new]} if new else None

    async def aafter_model(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        """The model has read them, and they are in the saved conversation."""
        if self._unmarked:
            try:
                await get_task_runner().mark_read(self._unmarked)
                self._unmarked = []
            except (psycopg.Error, HTTPException) as exc:
                self._warn("async_task_mark_read_failed", "Could not mark messages between agents read", exc)
        return None

    def _warn(self, event: str, message: str, exc: Exception) -> None:
        logger.warning(event, message, task_id=self._claims.caller_task_id, error_type=type(exc).__name__)


class HeadlessTalkMiddleware(TaskTalkMiddleware):
    """The orchestrator of a run with no user (a schedule): nobody will come back
    to a message it leaves without a reply, so its sub-agents go on without one."""

    async def aafter_agent(self, state: Mapping[str, Any], runtime: Any) -> dict[str, Any] | None:
        try:
            await _call(get_task_runner().release_unanswered(self._claims))
        except (psycopg.Error, ToolException) as exc:
            self._warn("async_task_release_failed", "Could not release the sub-agents of a run with no user", exc)
        return None


def talk_middleware(claims: LaunchClaims, *, has_children: bool) -> TaskTalkMiddleware:
    """The middleware for one run, by whether a user is behind it."""
    headless_root = claims.caller_task_id is None and not claims.context.interactive
    kind = HeadlessTalkMiddleware if headless_root else TaskTalkMiddleware
    return kind(claims, has_children=has_children)


__all__ = ["PARENT", "TaskTalkMiddleware", "talk_middleware", "talk_tools"]
