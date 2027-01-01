"""The prebuilt-tool roster: every tool a deep agent has that is not an MCP tool.

Two origins, one roster. The **framework** tools are constructed inside
``create_deep_agent``, downstream of the tool list we hand it, so we never hold
them and cannot filter them — only ``interrupt_on`` reaches them. The **native**
tools are ours (``harness/tools/registry.py`` owns their builders), but the
Agents tab is not where their presence is decided either.

That is why a builtin's approval is configurable and its enablement never is —
with one exception: the **UX tools** (``ask_user``, ``present_artifact``, the live page tools,
``write_todos``, ``render_chart``, ``notify_user``, the canvas tools and those that write a
workflow's draft) never ask, in any mode:
they only help the person follow the run, and ``ask_user`` *is* the human step,
so an approval in front of it would ask twice.

Each tool has a **category** — what it does to the world — which the approval
modes read (``harness.tools.approval_policy``): a read, a change, code
execution, or a UX helper.

Descriptions for native tools are not duplicated here — the catalog reads them
from the registry, which owns them.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from enum import Enum
from typing import Any

from harness.tools.on_demand.names import DISCOVER_TOOLS_NAME, LOAD_TOOLS_NAME, USE_TOOL_NAME
from harness.tools.schedules.names import LIST_TOOL_NAME as LIST_SCHEDULES_TOOL_NAME, SCHEDULE_TOOL_NAMES
from harness.tools.workflow_builder.names import ASKING_TOOL_NAMES, WORKFLOW_TOOL_NAMES


class Availability(str, Enum):
    """What a builtin's presence in a given run depends on."""

    ALWAYS = "always"
    USE_MEMORY = "use_memory"
    SEARCH_PAST_CONVS = "search_past_convs"
    CONVERSATION = "conversation"
    SANDBOX = "sandbox"


class ToolCategory(str, Enum):
    """What a tool does to the world, as the approval modes see it.

    ``DESTRUCTIVE`` is only ever an MCP tool's (from its server's hints, or its
    lack of them); no prebuilt tool is destructive.
    """

    READ = "read"
    CHANGE = "change"
    DESTRUCTIVE = "destructive"
    EXECUTE = "execute"
    #: Helps the person follow the run and changes nothing outside it: never asks.
    UX = "ux"


_UNAVAILABLE_REASON: dict[Availability, str] = {
    Availability.USE_MEMORY: "Memory is off in Personalization.",
    Availability.SEARCH_PAST_CONVS: "Past-conversation search is off in Personalization.",
    Availability.CONVERSATION: "Needs a conversation.",
    Availability.SANDBOX: "Sandboxed execution is disabled on this deployment.",
}


@dataclass(frozen=True)
class BuiltinTool:
    """One prebuilt tool: where it belongs, how it gates, when it exists."""

    name: str
    group: str
    description: str = ""
    hitl_default: bool = False
    #: Approval cannot be turned off by anyone. Enforced last in the merge.
    locked: bool = False
    #: Asks in every approval mode, Autopilot included, and only for a yes or a
    #: no: it can neither be edited nor allowed for the chat (``approval_policy``).
    guarded: bool = False
    availability: Availability = Availability.ALWAYS
    category: ToolCategory = ToolCategory.READ
    #: Shown in the agent builder and on an agent's page. False for the
    #: envelope a call is written in, which nobody but the model ever sees.
    listed: bool = True

    @property
    def gateable(self) -> bool:
        """Whether approval can be turned on at all: never for a UX tool, whose
        call only helps the person follow the run (``ask_user`` is itself the
        pause). Stripped after every layer of the merge, so no gate reaches it."""
        return self.category is not ToolCategory.UX


#: deepagents' tool that starts a background sub-agent (plan 41) — the only
#: way to delegate, and the delegation gate.
START_ASYNC_TASK_TOOL_NAME = "start_async_task"

#: The two tools between agents (plan 56, ``harness.async_tasks.talk``).
MESSAGE_AGENT_TOOL_NAME = "message_agent"
CHECK_SUBAGENT_TOOL_NAME = "check_subagent"

#: Deprecated gate keys a stored agent definition may still use, and the key
#: they are rewritten to on load (``AgentSpec``): ``task`` was the blocking
#: delegation tool, removed at plan 41's cut-over; the next two are deepagents'
#: tools that ours replaced (plan 56), and ``check_session`` an earlier name of
#: ours. Stored per-user preferences were migrated by the bridge
#: (``0046_async_tasks``, ``0096_agent_message_tools``, ``0104_check_subagent``);
#: definitions are rewritten when read, so a gate an author set on an old name still gates.
DEPRECATED_GATE_KEYS: dict[str, str] = {
    "task": START_ASYNC_TASK_TOOL_NAME,
    "update_async_task": MESSAGE_AGENT_TOOL_NAME,
    "check_async_task": CHECK_SUBAGENT_TOOL_NAME,
    "check_session": CHECK_SUBAGENT_TOOL_NAME,
}

#: The way back to what a compaction folded away (``harness.tools.look_back``).
#: Every agent has it, a sub-agent with a tool list of its own included.
LOOK_BACK_TOOL_NAME = "look_back"

#: deepagents' sandbox tool. Named once so the approval merge can force its
#: gate by name (``gates.resolve_interrupt_on``) and validation can refuse a
#: definition that tries to clear it.
EXECUTE_TOOL_NAME = "execute"

BUILTIN_TOOLS: tuple[BuiltinTool, ...] = (
    BuiltinTool("write_todos", "Planning", "Track a structured task list for the run.", category=ToolCategory.UX),
    BuiltinTool("ls", "Filesystem", "List a directory."),
    BuiltinTool("read_file", "Filesystem", "Read a file, including images and PDFs."),
    BuiltinTool("glob", "Filesystem", "Find files by pattern."),
    BuiltinTool("grep", "Filesystem", "Search text across files."),
    BuiltinTool("write_file", "Filesystem", "Create a file in the conversation workspace.", hitl_default=True,
                category=ToolCategory.CHANGE),
    BuiltinTool("edit_file", "Filesystem", "Replace text in an existing file.", hitl_default=True,
                category=ToolCategory.CHANGE),
    BuiltinTool(
        EXECUTE_TOOL_NAME,
        "Execution",
        "Run a shell command in an isolated sandbox (no network; the conversation's "
        "input/ read-only, output/ writable). Asks for approval in every mode but Autopilot.",
        hitl_default=True,
        locked=True,
        availability=Availability.SANDBOX,
        category=ToolCategory.EXECUTE,
    ),
    # The sub-agent tools (plan 41): every deep agent has them, for its
    # general-purpose sub-agent at least. Starting a task is the delegation
    # gate. A message between agents grants nothing, so it never asks, but for
    # the one that puts a finished sub-agent back to work: that is a change
    # like a start (``approval_policy.should_ask``).
    BuiltinTool(
        START_ASYNC_TASK_TOOL_NAME,
        "Delegation",
        "Start a sub-agent in the background; it returns at once.",
        hitl_default=True,
        category=ToolCategory.CHANGE,
    ),
    BuiltinTool(MESSAGE_AGENT_TOOL_NAME, "Delegation",
                "Write to a sub-agent while it works, or put a finished one back to work. A sub-agent writes to the "
                "agent that started it with the same tool.", category=ToolCategory.CHANGE),
    BuiltinTool(CHECK_SUBAGENT_TOOL_NAME, "Delegation",
                "Look into a sub-agent's work: an overview of what it did, then any of it in full."),
    BuiltinTool("cancel_async_task", "Delegation", "Stop a background sub-agent.", category=ToolCategory.CHANGE),
    BuiltinTool("list_async_tasks", "Delegation", "List the background sub-agents and their status."),
    BuiltinTool("remember", "Memory", availability=Availability.USE_MEMORY, category=ToolCategory.CHANGE),
    BuiltinTool("forget", "Memory", hitl_default=True, availability=Availability.USE_MEMORY,
                category=ToolCategory.CHANGE),
    BuiltinTool(
        "search_past_conversations", "Memory", availability=Availability.SEARCH_PAST_CONVS
    ),
    BuiltinTool("view_image", "Filesystem", availability=Availability.CONVERSATION),
    BuiltinTool("render_chart", "Output", category=ToolCategory.UX),
    BuiltinTool("present_artifact", "Output", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    BuiltinTool("start_page", "Output", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    BuiltinTool("present_page", "Output", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    BuiltinTool("create_skill", "Skills", hitl_default=True, category=ToolCategory.CHANGE),
    BuiltinTool("ask_user", "Interaction", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    # A notification on the user's own phone: a chat or a scheduled run, when the
    # bridge says so. It informs the person and changes nothing, so it never asks.
    BuiltinTool("notify_user", "Interaction", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    # The canvas comment tools (plan 44 v2): attached only when the
    # conversation has a canvas document (a per-run fact the catalog cannot
    # know, so it lists them under the conversation gate). Not gated by
    # default — they only touch comments, and a per-run cap bounds them.
    # There is no resolve tool: resolving a thread is the user's call.
    # `list_comments` is the one read (open / resolved / all), never counted
    # against the write cap.
    BuiltinTool("list_comments", "Canvas", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    BuiltinTool("reply_to_comment", "Canvas", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    BuiltinTool("add_comment", "Canvas", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    # The user's pending suggestions (plan 44, Phase 4.6): accept or reject the
    # set, only when the user asks. Same gate as the comment tools; not gated
    # (it runs on the user's request) and not counted against the comment cap.
    BuiltinTool("review_suggestions", "Canvas", availability=Availability.CONVERSATION, category=ToolCategory.UX),
    # The user's conversations (plan 57, ``harness.tools.conversations``): only
    # in a chat with them, never a private one (a per-run fact, as for the canvas).
    BuiltinTool("start_conversation", "Conversations", hitl_default=True, availability=Availability.CONVERSATION,
                category=ToolCategory.CHANGE),
    BuiltinTool("list_conversations", "Conversations", availability=Availability.CONVERSATION),
    BuiltinTool("rename_conversations", "Conversations", hitl_default=True, availability=Availability.CONVERSATION,
                category=ToolCategory.CHANGE),
    BuiltinTool("pin_conversations", "Conversations", hitl_default=True, availability=Availability.CONVERSATION,
                category=ToolCategory.CHANGE),
    BuiltinTool("archive_conversations", "Conversations", hitl_default=True, availability=Availability.CONVERSATION,
                category=ToolCategory.CHANGE),
    # The part of the run's own conversation that a compaction folded away: every
    # agent has it, a sub-agent for its own thread.
    BuiltinTool(LOOK_BACK_TOOL_NAME, "Conversations", availability=Availability.CONVERSATION),
    # The app itself: its user guide, for every agent, and what the user has
    # set up in it, with the conversation tools' gate. Both only read.
    BuiltinTool("user_guide", "App"),
    BuiltinTool("user_setup", "App", availability=Availability.CONVERSATION),
    # Building a workflow (``harness.tools.workflow_builder``): only in a chat with
    # the user, where the bridge says so. Only two do something beyond the build:
    # the one that saves it and puts it live, and the test of a step that changes
    # something outside. They ask in every mode.
    *(BuiltinTool(name, "Automations", availability=Availability.CONVERSATION, category=ToolCategory.UX)
      if name not in ASKING_TOOL_NAMES else
      BuiltinTool(name, "Automations", hitl_default=True, locked=True, guarded=True,
                  availability=Availability.CONVERSATION, category=ToolCategory.CHANGE)
      for name in WORKFLOW_TOOL_NAMES),
    # The user's schedules: a schedule acts for them, on their money, when nobody
    # is looking, so making, changing and deleting one asks in every mode.
    *(BuiltinTool(name, "Automations", hitl_default=True, locked=True, guarded=True,
                  availability=Availability.CONVERSATION, category=ToolCategory.CHANGE)
      if name != LIST_SCHEDULES_TOOL_NAME else
      BuiltinTool(name, "Automations", availability=Availability.CONVERSATION)
      for name in SCHEDULE_TOOL_NAMES),
    # How an agent reaches the tools it does not see (plan 59): its connectors'
    # and the built-in groups'. They change nothing themselves, and the tool a
    # call is for is what the approval modes decide on.
    BuiltinTool(DISCOVER_TOOLS_NAME, "Tools", "See which connectors and tools are available.", category=ToolCategory.UX),
    BuiltinTool(LOAD_TOOLS_NAME, "Tools", "Read how a tool is used, before using it.", category=ToolCategory.UX),
    BuiltinTool(USE_TOOL_NAME, "Tools", "Run a loaded tool.", category=ToolCategory.UX, listed=False),
)

BUILTIN_BY_NAME: dict[str, BuiltinTool] = {t.name: t for t in BUILTIN_TOOLS}


def builtin_hitl_defaults() -> dict[str, bool]:
    """Approval gates every deep agent starts with, before any user choice."""
    return {t.name: True for t in BUILTIN_TOOLS if t.hitl_default or t.locked}


def locked_gates() -> dict[str, bool]:
    """Gates no layer may clear. Merged last, after the user's choices."""
    return {t.name: True for t in BUILTIN_TOOLS if t.locked}


#: Tools only the main agent has: only it talks to the person, so only it asks
#: them a question (sub-agents are built without ``ask_user``,
#: ``deep_agent.tools.without_ask_user``), acts on their conversations or
#: schedules, builds their workflows or notifies them (a background task's context never says it may).
MAIN_ONLY_TOOLS: frozenset[str] = frozenset(
    {"ask_user", "start_conversation", "list_conversations", "rename_conversations", "pin_conversations",
     "archive_conversations", "user_setup", "notify_user", *WORKFLOW_TOOL_NAMES, *SCHEDULE_TOOL_NAMES}
)


def builtin_tool_catalog(*, sandbox_enabled: bool = False) -> list[dict[str, Any]]:
    """Every prebuilt tool as the agent builder lists it (``GET /builtin-tools``):
    what it does, its group, and how its approval behaves.

    A sandbox-only tool (``execute``) is listed only where sandboxed execution
    is active, so the builder never offers a gate for a tool no run can have.
    It stays in :data:`BUILTIN_BY_NAME` either way — that roster is also the
    reserved-name list MCP tools are filtered against."""
    return [
        {
            "name": t.name,
            "description": t.description,
            "group": t.group,
            "hitlDefault": t.hitl_default or t.locked,
            "locked": t.locked,
            "gateable": t.gateable,
            "category": t.category.value,
            "mainOnly": t.name in MAIN_ONLY_TOOLS,
        }
        for t in BUILTIN_TOOLS
        if t.listed and (t.availability is not Availability.SANDBOX or sandbox_enabled)
    ]


def has_finished(state: Mapping[str, Any], task_id: str) -> bool:
    """Whether an agent knows its sub-agent ``task_id`` to have ended, from the
    record deepagents' middleware keeps in its state. One it does not track
    counts as ended, so messaging it asks first (it can only put it to work)."""
    tracked = (state.get("async_tasks") or {}).get(task_id)
    return tracked is None or tracked.get("status") not in ("pending", "running", "waiting")


def ungateable_tools() -> frozenset[str]:
    """Tools no layer may gate. Removed after the merge, locked gates included."""
    return frozenset(t.name for t in BUILTIN_TOOLS if not t.gateable)


def resolve_availability(
    tool: BuiltinTool,
    *,
    use_memory: bool,
    search_past_convs: bool,
    has_conversation: bool,
    sandbox_enabled: bool,
) -> tuple[bool, str | None]:
    """Whether this run actually has ``tool``, and why not when it does not."""
    present = {
        Availability.ALWAYS: True,
        Availability.USE_MEMORY: use_memory,
        Availability.SEARCH_PAST_CONVS: search_past_convs,
        Availability.CONVERSATION: has_conversation,
        Availability.SANDBOX: sandbox_enabled,
    }[tool.availability]
    return present, None if present else _UNAVAILABLE_REASON[tool.availability]


__all__ = [
    "BUILTIN_BY_NAME",
    "BUILTIN_TOOLS",
    "CHECK_SUBAGENT_TOOL_NAME",
    "MAIN_ONLY_TOOLS",
    "MESSAGE_AGENT_TOOL_NAME",
    "Availability",
    "BuiltinTool",
    "DEPRECATED_GATE_KEYS",
    "EXECUTE_TOOL_NAME",
    "LOOK_BACK_TOOL_NAME",
    "START_ASYNC_TASK_TOOL_NAME",
    "ToolCategory",
    "builtin_hitl_defaults",
    "builtin_tool_catalog",
    "has_finished",
    "locked_gates",
    "resolve_availability",
    "ungateable_tools",
]
