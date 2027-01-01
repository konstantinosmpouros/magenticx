"""Approval modes: which tool calls stop for the person, decided at every call (plan 39 A).

A conversation runs in one of four **modes**, from the most careful to the most
hands-off:

=================  ==========================================================
``always_ask``     Every tool call asks.
``ask_changes``    Built-in tools that change something ask (``execute``
                   included); read-only built-ins run; **every MCP tool**
                   asks, whatever its server's hints say.
``ask_selected``   Only the tools the person switched on in Approvals (their
                   per-tool gates) ask, plus ``execute`` always.
``autopilot``      Nothing asks — not ``execute``, not any MCP tool, except the
                   guarded ones: a reviewed connector's, the two of a workflow's build,
                   and those that make, change or delete a schedule.
=================  ==========================================================

**MCP tools in ``ask_changes``.** A server's ``readOnlyHint`` /
``destructiveHint`` are its own claims, and nothing on our side checks them,
so they never relax an approval: in "Ask before changes" every MCP tool asks.
The hints still set the tool's category (shown in the UI), nothing more.

**A reviewed connector** (plan 53) is the one exception, in both directions.
The platform, not the server, named which of its tools only read and which
send, share or delete (the bridge puts both lists in the access bundle, and
``utils.mcp_sessions`` stamps the rule on each tool): its reads run in
"Ask before changes", and its **guarded** tools ask in every mode, Autopilot
included — an email sent or a file shared cannot be taken back, and the text
that asks for it may come from an email or a file the agent just read.

**``workflow_finish``** and **``workflow_test_step``** are guarded too: one saves
the workflow an agent built and puts it live, the other runs one of its steps.
They ask for a yes or a no, and only when their **reviewer**
(:attr:`ApprovalPolicy.reviewers`) checked the call and wrote what the card shows,
from the workflow itself. That is pinned in the state like a connector's item.
Without it nobody is asked, and the tool does nothing that needs a yes: it acts
only on what was pinned for its own call.

**``create_schedule``, ``update_schedule`` and ``delete_schedule``** are guarded:
a schedule acts for the person, on their money, when nobody is looking. Each
call asks, for a yes or a no.

**How a built-in joins the guarded ones:** its row in ``builtins.BUILTIN_TOOLS``
says ``guarded=True`` (with ``hitl_default=True, locked=True`` and the category
``CHANGE``). Nothing here is written for it: :func:`build_policy` reads the flag,
so it asks in every mode, takes only a yes or a no and is never offered for the
whole chat. What the person is asked must be in the call's arguments, in words.

**No trust.** Whether a person marked a server Trusted (the ``trusted``
column the bridge keeps) plays no part here, in any mode: the mode alone
decides, so a server is never more or less careful than the mode the person
picked.

The **UX tools** (``ask_user``, ``present_artifact``, ``start_page``, ``present_page``, ``write_todos``,
``render_chart``, ``notify_user``, the canvas tools, those that build a workflow) never ask, in any mode — ``ask_user`` is
itself a question, and a question cannot need approval. The per-tool
**Ask first** gates count only in ``ask_selected``: they are that mode's
"selected tools". In ``ask_changes`` the mode alone decides, so one switch
never means two things depending on the mode.

**Allowed for this chat.** The person may let one exact tool run without asking
in one conversation, its sub-agents and background tasks included
(``Snapshot.allowed``, tool keys the bridge stores on the conversation). It
counts in every mode, whatever the call's arguments. It relaxes neither a
guarded tool nor one this run does not know, and only a tool that may be
allowed carries the offer (:func:`chat_allow_offer`) on its approval request:
the bridge reads the key from there, never from what a client names.

**Where it is decided.** Not at build time any more: every tool reaches
LangChain's ``HumanInTheLoopMiddleware`` (built by deepagents, in its usual
place in the stack) with a ``when`` predicate, :meth:`ApprovalPolicy.should_ask`.
The predicate reads the mode from the run's **state**, where
:class:`ApprovalModeMiddleware` writes it before every model call — live from
Redis (``approval:{conversation_id}``, written by the bridge when the person
switches mode), else from the snapshot the run started with.

**Why the state, not Redis, at decision time.** On resume after an approval
LangGraph re-runs the step, and the stock middleware recomputes which calls
are gated and requires one decision per gated call. Read live, a mode switched
during the pause would change that set and the resume would fail ("N decisions
vs M calls"). The state of the re-run step is the one it paused with, so the
set is the same; a switch applies from the next model call — which is when the
next tool calls are decided anyway.

**No mode at all** (a bridge from before modes): the run gates exactly what it
did before — today's merged ``interrupt_on`` (``gates.resolve_interrupt_on``).
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from enum import Enum
from typing import Annotated, Any, NamedTuple

import redis.asyncio as aioredis
from langchain.agents.middleware import AgentMiddleware, InterruptOnConfig
from langchain.agents.middleware.types import AgentState, ExtendedModelResponse, PrivateStateAttr
from langchain_core.messages import AIMessage
from langgraph.types import Command
from redis.exceptions import RedisError
from typing_extensions import NotRequired

from core.logging import get_logger
from harness.async_tasks.events import create_redis_client
from harness.middlewares.whole_calls import cut_calls_of, is_cut_call
from harness.tools.builtins import (
    BUILTIN_BY_NAME,
    DEPRECATED_GATE_KEYS,
    EXECUTE_TOOL_NAME,
    MESSAGE_AGENT_TOOL_NAME,
    ToolCategory,
    has_finished,
)
from harness.tools.gates import key_set
from utils import get_tool_cache_key
from utils.mcp_items import ItemReader
from utils.mcp_sessions import META_RULE, RULE_GUARDED, RULE_READ, item_reader_of

logger = get_logger(__name__)


class ApprovalMode(str, Enum):
    """The four modes, most careful first. The value is what crosses the wire."""

    ALWAYS_ASK = "always_ask"
    ASK_CHANGES = "ask_changes"
    ASK_SELECTED = "ask_selected"
    AUTOPILOT = "autopilot"

    @classmethod
    def parse(cls, value: Any) -> "ApprovalMode | None":
        """The mode named by ``value``, or None for anything else."""
        if isinstance(value, str):
            try:
                return cls(value.strip())
            except ValueError:
                return None
        return None


#: Categories that ask in ``ask_changes``.
_CHANGES = frozenset({ToolCategory.CHANGE, ToolCategory.DESTRUCTIVE, ToolCategory.EXECUTE})

#: The private state key the mode is pinned in for the step (see the module doc).
SNAPSHOT_KEY = "approval_policy"

#: The private state key of what the step's calls are about: ``{tool call id: item}``
#: (``utils.mcp_items``, or a reviewer's).
ITEMS_KEY = "approval_items"


class Reviewer(NamedTuple):
    """What checks a built-in's call before the person is asked."""

    #: The word before the card's JSON in the approval's text.
    label: str
    #: Given the call, all the calls of the reply and the model request: what the card
    #: shows, or None when there is nothing to ask.
    check: Callable[[Mapping[str, Any], Sequence[Mapping[str, Any]], Any], Awaitable[dict[str, Any] | None]]


#: Every decision a gated call accepts — what ``interrupt_on={name: True}`` gave.
_ALL_DECISIONS = ["approve", "edit", "reject", "respond"]

#: What a guarded built-in accepts: what the person is shown is what runs, or nothing does.
_YES_OR_NO = ["approve", "reject"]

#: Opens the extra entry of an approval request's ``allowed_decisions`` that says
#: the tool may be allowed for the whole chat, and under which key. The library
#: copies that list into the interrupt as it is and never acts on an entry it
#: does not know; the bridge (``engine/inference/hitl.py``) reads the same prefix.
CHAT_ALLOW_PREFIX = "allow_for_chat:"


def chat_allow_offer(key: str) -> str:
    """The ``allowed_decisions`` entry offering to allow the tool ``key`` for the chat."""
    return f"{CHAT_ALLOW_PREFIX}{key}"


def redis_key(conversation_id: str) -> str:
    """The live policy of one conversation; the bridge's writer uses the same key."""
    return f"approval:{conversation_id}"


def category_from_hints(read_only: Any, destructive: Any) -> ToolCategory:
    """An MCP tool's category from its server's two hints.

    ``readOnlyHint`` → read; ``destructiveHint`` → destructive; both explicitly
    false → a change. **No hints at all → destructive**: a server that says
    nothing gets the cautious answer, and the person's gate can relax it.
    """
    if read_only is True:
        return ToolCategory.READ
    if destructive is True:
        return ToolCategory.DESTRUCTIVE
    if read_only is False and destructive is False:
        return ToolCategory.CHANGE
    return ToolCategory.DESTRUCTIVE


def mcp_category(tool: Any) -> ToolCategory:
    """A live MCP tool's category, from the hints on ``tool.metadata``."""
    meta = getattr(tool, "metadata", None)
    hints = meta if isinstance(meta, Mapping) else {}
    return category_from_hints(hints.get("readOnlyHint"), hints.get("destructiveHint"))


def category_of(name: str, tool: Any | None = None) -> ToolCategory:
    """A tool's category: the roster's for a prebuilt tool, the hints' for an MCP one."""
    builtin = BUILTIN_BY_NAME.get(name)
    if builtin is not None:
        return builtin.category
    return mcp_category(tool) if tool is not None else ToolCategory.DESTRUCTIVE


@dataclass(frozen=True)
class Snapshot:
    """The policy one step decides with: the mode, the person's gates and what they allowed for this chat."""

    mode: ApprovalMode | None
    #: ``{tool key: ask first}`` — a cache key (``server/tool``) or a builtin name.
    gates: Mapping[str, bool] = field(default_factory=dict)
    #: The tool keys the person allowed for this conversation: these do not ask.
    allowed: frozenset[str] = frozenset()

    def as_state(self) -> dict[str, Any]:
        return {
            "mode": self.mode.value if self.mode else None,
            "gates": dict(self.gates),
            **({"allowed": sorted(self.allowed)} if self.allowed else {}),
        }

    @classmethod
    def from_state(cls, value: Any) -> "Snapshot | None":
        if not isinstance(value, Mapping):
            return None
        return cls(
            mode=ApprovalMode.parse(value.get("mode")),
            gates=_clean_gates(value.get("gates")),
            allowed=key_set(value.get("allowed")),
        )


def _clean_gates(value: Any) -> dict[str, bool]:
    """``{key: bool}`` from whatever crossed the wire; anything else is dropped."""
    if not isinstance(value, Mapping):
        return {}
    gates: dict[str, bool] = {}
    for key, wanted in value.items():
        if isinstance(key, str) and key and isinstance(wanted, bool):
            gates[DEPRECATED_GATE_KEYS.get(key, key)] = wanted
    return gates


def _restarts_work(args: Any, state: Mapping[str, Any]) -> bool:
    """Whether a ``message_agent`` call puts a finished sub-agent back to work:
    like starting one, so the mode decides. Any other message only informs an
    agent that is already at work."""
    to = str(args.get("to") or "parent").strip() if isinstance(args, Mapping) else ""
    return to != "parent" and has_finished(state, to)


@dataclass(frozen=True)
class ApprovalPolicy:
    """Everything a run needs to decide "ask first?" for any of its tools.

    Built once per agent build from the run's tools; the mode and the person's
    gates come per step from the state (:class:`Snapshot`).

    * ``key_of`` — a tool's name → its gate key (cache key for MCP tools,
      the name for prebuilt ones).
    * ``categories`` — a tool's name → its category.
    * ``author_gates`` — the agent's own gates (``spec.hitl`` / ``hitl_gates``):
      the starting value of a tool's "Ask first" until the person sets it.
    * ``legacy_gated`` — what the run gated before modes existed, used when no
      mode reached it.
    * ``start`` — the snapshot from the run context, the fallback when Redis has
      nothing (or is down).
    """

    key_of: Mapping[str, str]
    categories: Mapping[str, ToolCategory]
    author_gates: Mapping[str, bool]
    legacy_gated: frozenset[str]
    start: Snapshot
    #: The tools with a rule of their own, by name (``read`` / ``guarded``): a reviewed
    #: connector's, and the guarded built-in ones.
    rules: Mapping[str, str] = field(default_factory=dict)
    #: A connector's tools by name → what reads the item their call is about.
    readers: Mapping[str, ItemReader] = field(default_factory=dict)
    #: A guarded built-in by name → what checks its call before it may ask.
    reviewers: Mapping[str, Reviewer] = field(default_factory=dict)
    #: Whether the run belongs to a chat a tool can be allowed for.
    in_chat: bool = False

    def chat_key(self, name: str) -> str | None:
        """The key ``name`` may be allowed for the chat under; None when it never may:
        a UX tool, a guarded one, or a tool this run does not know."""
        if self.categories.get(name, ToolCategory.UX) is ToolCategory.UX or self.rules.get(name) == RULE_GUARDED:
            return None
        return self.key_of.get(name)

    def gate(self, name: str, snapshot: Snapshot) -> bool:
        """Whether "Ask first" is on for ``name``: the person's choice, else the author's."""
        key = self.key_of.get(name, name)
        if key in snapshot.gates:
            return snapshot.gates[key]
        return bool(self.author_gates.get(name, False))

    def decide(self, name: str, snapshot: Snapshot) -> tuple[bool, str]:
        """``(ask, why)`` for one call of ``name`` under ``snapshot``."""
        category = self.categories.get(name, ToolCategory.DESTRUCTIVE)
        if category is ToolCategory.UX:
            return False, "ux_tool"
        rule = self.rules.get(name)
        if rule == RULE_GUARDED:
            return True, "guarded"
        if self.chat_key(name) in snapshot.allowed:
            return False, "allowed_in_chat"
        mode = snapshot.mode
        if mode is None:
            return name in self.legacy_gated, "legacy"
        if mode is ApprovalMode.ALWAYS_ASK:
            return True, "mode"
        if mode is ApprovalMode.AUTOPILOT:
            return False, "mode"
        if name == EXECUTE_TOOL_NAME:
            return True, "execute"
        if mode is ApprovalMode.ASK_CHANGES:
            # An MCP tool's hints are the server's own unchecked claims: in
            # this mode every MCP tool asks, whatever they say.
            if name not in BUILTIN_BY_NAME:
                if rule == RULE_READ:
                    return False, "reviewed_read"
                return True, "mcp_tool"
            return category in _CHANGES, "mode"
        # ask_selected: only the selected tools ("Ask first" on) ask.
        if self.gate(name, snapshot):
            return True, "gate"
        return False, "mode"

    def snapshot_of(self, state: Any) -> Snapshot:
        """The policy pinned in the step's state, else the one the run started with."""
        pinned = state.get(SNAPSHOT_KEY) if isinstance(state, Mapping) else None
        return Snapshot.from_state(pinned) or self.start

    def should_ask(self, request: Any) -> bool:
        """The ``when`` predicate the approval middleware calls for each tool call."""
        name = str(request.tool_call.get("name") or "")
        state = request.state if isinstance(request.state, Mapping) else {}
        snapshot = self.snapshot_of(state)
        if is_cut_call(state, request.tool_call.get("id")):
            ask, why = False, "cut"  # it will not run: nobody is asked about half a call
        elif name == MESSAGE_AGENT_TOOL_NAME and not _restarts_work(request.tool_call.get("args"), state):
            ask, why = False, "agent_message"
        elif name in self.reviewers and not self.item_of(request.tool_call, state):
            ask, why = False, "nothing_to_ask"  # the tool does nothing that needs a yes
        else:
            ask, why = self.decide(name, snapshot)
        logger.info(
            "approval_decision",
            "Decided whether a tool call asks first",
            tool=name,
            mode=snapshot.mode.value if snapshot.mode else "legacy",
            reason=why,
            ask=ask,
        )
        return ask

    @staticmethod
    def item_of(tool_call: Mapping[str, Any], state: Any) -> dict[str, Any] | None:
        """What was pinned for this very call, or None."""
        items = state.get(ITEMS_KEY) if isinstance(state, Mapping) else None
        return items.get(tool_call.get("id")) if isinstance(items, Mapping) else None

    def describe(self, tool_call: Mapping[str, Any], state: Any, _runtime: Any) -> str:
        """The request's text for a tool with a reader or a reviewer: the library's own opening, so
        a client that knows no items shows what it always did, and the item (when it
        was read) as JSON on a line of its own. The arguments are left out: they are
        the model's, and nothing it writes may look like that line."""
        text = f"Tool execution requires approval\n\nTool: {tool_call['name']}"
        item = self.item_of(tool_call, state)
        reviewer = self.reviewers.get(tool_call["name"])
        label = reviewer.label if reviewer else "Item"
        return f"{text}\n{label}: {json.dumps(item, ensure_ascii=False)}" if item else text

    def _decisions(self, name: str) -> list[str]:
        """What the person may answer for ``name``, with the offer to allow it for the chat when it stands."""
        if name in BUILTIN_BY_NAME and self.rules.get(name) == RULE_GUARDED:
            return list(_YES_OR_NO)
        key = self.chat_key(name) if self.in_chat else None
        return [*_ALL_DECISIONS, chat_allow_offer(key)] if key else list(_ALL_DECISIONS)

    def interrupt_on(self, names: Sequence[str]) -> dict[str, InterruptOnConfig]:
        """What deepagents gets instead of a fixed map: every gateable tool, with
        :meth:`should_ask` as its ``when``. A UX tool gets no entry at all."""
        return {
            name: InterruptOnConfig(
                allowed_decisions=self._decisions(name),
                when=self.should_ask,
                **({"description": self.describe} if name in self.readers or name in self.reviewers else {}),
            )
            for name in dict.fromkeys(names)
            if self.categories.get(name) is not ToolCategory.UX
        }


def build_policy(
    tools: Sequence[Any],
    *,
    builtin_names: Sequence[str],
    author_gates: Mapping[str, Any] | None,
    legacy_gated: Mapping[str, Any],
    context: Mapping[str, Any] | None,
    approvals: Mapping[str, bool],
    reviewers: Mapping[str, Reviewer] | None = None,
) -> ApprovalPolicy:
    """The policy for one agent build.

    ``tools`` are the live tool objects (MCP and native); ``builtin_names`` the
    framework tools deepagents adds (never in ``tools``). ``approvals`` is the
    person's per-tool choice from the run context (``tool_config.approvals``),
    the gates of the start snapshot. ``reviewers`` are this run's, by tool name.
    """
    key_of: dict[str, str] = {}
    categories: dict[str, ToolCategory] = {}
    rules: dict[str, str] = {name: RULE_GUARDED for name, builtin in BUILTIN_BY_NAME.items() if builtin.guarded}
    readers: dict[str, ItemReader] = {}
    for tool in tools:
        name = getattr(tool, "name", None)
        if not isinstance(name, str) or not name:
            continue
        key_of[name] = name if name in BUILTIN_BY_NAME else get_tool_cache_key(tool)
        categories[name] = category_of(name, tool)
        metadata = getattr(tool, "metadata", None)
        if name not in BUILTIN_BY_NAME and isinstance(metadata, Mapping) and metadata.get(META_RULE):
            rules[name] = str(metadata[META_RULE])
        if name not in BUILTIN_BY_NAME and (reader := item_reader_of(tool)) is not None:
            readers[name] = reader
    for name in builtin_names:
        key_of.setdefault(name, name)
        categories.setdefault(name, category_of(name))
    author = {
        DEPRECATED_GATE_KEYS.get(name, name): bool(wanted)
        for name, wanted in (author_gates or {}).items()
        if isinstance(name, str)
    }
    ctx = context or {}
    start = Snapshot(
        mode=ApprovalMode.parse(ctx.get("approval_mode")),
        gates=_clean_gates(approvals),
        allowed=key_set(ctx.get("chat_allowed_tools")),
    )
    return ApprovalPolicy(
        key_of=key_of,
        categories=categories,
        author_gates=author,
        legacy_gated=frozenset(name for name, wanted in legacy_gated.items() if wanted),
        start=start,
        rules=rules,
        readers=readers,
        reviewers=reviewers or {},
        # The bridge names the list, even empty, for a chat that can hold one: not
        # for a "Try it" trial or a workflow's step, which have nowhere to take it back.
        in_chat=ctx.get("chat_allowed_tools") is not None,
    )


class _ApprovalState(AgentState):
    approval_policy: NotRequired[Annotated[dict[str, Any], PrivateStateAttr]]
    approval_items: NotRequired[Annotated[dict[str, dict[str, Any]], PrivateStateAttr]]


#: One process-wide client, opened on the first read.
_REDIS: aioredis.Redis | None = None


def _shared_redis() -> aioredis.Redis:
    global _REDIS
    if _REDIS is None:
        _REDIS = create_redis_client()
    return _REDIS


class ApprovalModeMiddleware(AgentMiddleware):
    """Pins the conversation's approval mode into the state before each model call.

    Reads the live value from Redis (the bridge writes it when the person
    switches mode, changes a gate, or allows a tool for the chat); falls back to
    the snapshot the run started with. Writes the state only when the value
    changed. A Redis failure never stops a step: it decides with the start's mode
    and gates, and with nothing allowed, since what the person took back since
    cannot be known.

    After the call it reads what the connector calls that will ask are about
    (``utils.mcp_items``), and has a built-in's reviewer check its call. Here and not in the approval step, which runs again on
    resume and cannot wait for a service.
    """

    state_schema = _ApprovalState

    def __init__(
        self,
        policy: ApprovalPolicy,
        *,
        conversation_id: str | None,
        redis_client: aioredis.Redis | None = None,
        redis_factory: Callable[[], aioredis.Redis] | None = None,
    ) -> None:
        super().__init__()
        self._policy = policy
        self._conversation_id = conversation_id
        self._redis = redis_client
        self._redis_factory = redis_factory or _shared_redis

    def before_model(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        """Sync runs cannot reach Redis here: they decide with the start snapshot."""
        return self._pin(state, self._policy.start)

    async def abefore_model(self, state: Any, runtime: Any) -> dict[str, Any] | None:
        return self._pin(state, await self._live() or self._policy.start)

    async def awrap_model_call(self, request: Any, handler: Callable[[Any], Any]) -> Any:
        response = await handler(request)
        items = await self._items(response, request)
        if not items:
            return response
        return ExtendedModelResponse(model_response=response, command=Command(update={ITEMS_KEY: items}))

    async def _items(self, response: Any, request: Any) -> dict[str, dict[str, Any]]:
        """``{tool call id: item}`` for the reply's calls that will ask and name something."""
        policy = self._policy
        if not policy.readers and not policy.reviewers:
            return {}
        snapshot = policy.snapshot_of(request.state)
        whole = [
            call
            for message in getattr(response, "result", None) or []
            if isinstance(message, AIMessage)
            for call in message.tool_calls
            if call["id"] not in cut_calls_of(message)
        ]

        def reading(call: Mapping[str, Any]) -> Awaitable[dict[str, Any] | None]:
            reviewer = policy.reviewers.get(call["name"])
            return reviewer.check(call, whole, request) if reviewer else policy.readers[call["name"]](call["args"])

        calls = [
            call for call in whole
            if (call["name"] in policy.readers or call["name"] in policy.reviewers) and policy.decide(call["name"], snapshot)[0]
        ]
        found = await asyncio.gather(*(reading(call) for call in calls))
        return {str(call["id"]): item for call, item in zip(calls, found) if item}

    def _pin(self, state: Any, snapshot: Snapshot) -> dict[str, Any] | None:
        current = state.get(SNAPSHOT_KEY) if isinstance(state, Mapping) else None
        value = snapshot.as_state()
        if current == value:
            return None
        return {SNAPSHOT_KEY: value}

    async def _live(self) -> Snapshot | None:
        """The bridge's current value for this conversation, or None."""
        if not self._conversation_id:
            return None
        try:
            client = self._redis or self._redis_factory()
            raw = await client.get(redis_key(self._conversation_id))
        except (RedisError, OSError) as exc:
            logger.warning("approval_policy_read_failed", "Could not read the live approval mode; using the run's",
                           conversation_id=self._conversation_id, error_type=type(exc).__name__)
            return replace(self._policy.start, allowed=frozenset())
        if not raw:
            return None
        try:
            payload = json.loads(raw)
        except (TypeError, ValueError):
            return None
        snapshot = Snapshot.from_state(payload)
        if snapshot is None or snapshot.mode is None:
            return None
        # A live value without gates keeps the run's (the bridge may write the mode alone).
        return snapshot if "gates" in payload else replace(snapshot, gates=self._policy.start.gates)


__all__ = [
    "CHAT_ALLOW_PREFIX",
    "ITEMS_KEY",
    "SNAPSHOT_KEY",
    "ApprovalMode",
    "ApprovalModeMiddleware",
    "ApprovalPolicy",
    "Reviewer",
    "Snapshot",
    "build_policy",
    "category_from_hints",
    "category_of",
    "chat_allow_offer",
    "mcp_category",
    "redis_key",
]
