"""Native-tool registry — the in-code catalog of platform (native) tools.

Native tools are Python tools that ship in the image (as opposed to MCP tools,
which come from the remote MCP servers a user adds, reached through the
``mcp_gateway`` egress proxy). This registry is their single
source of truth: each tool registers its **description** plus a **builder**
that produces the per-run, context-bound LangChain tool (its group, category and
default approval live in ``harness.tools.builtins``). It exists so that

* a declarative ``agent.yaml`` can select a native tool **by name**
  (``{native: <name>}``) — resolved via :func:`resolve_native_tool`;
* the ``AgentSpec`` loader can validate ``{native: ...}`` refs
  (:func:`is_known_native_tool`);
* ``DeepAgent._builtin_tools`` can attach the always-on builtins from one place
  (:func:`build_auto_attach_tools`).

Native tools are platform-owned: adding one is a code change here, never a
user upload (``docs/development/tool-harness.md``).
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import cached_property
from typing import Any, Callable, Optional

from harness.conversation_files import ConversationFiles
from harness.tools.ask_user import build_ask_user_tool
from harness.tools.canvas_comments import (
    ADD_TOOL_NAME,
    LIST_TOOL_NAME,
    REPLY_TOOL_NAME,
    CommentWriteBudget,
    build_add_comment_tool,
    build_list_comments_tool,
    build_reply_to_comment_tool,
)
from harness.tools.canvas_suggestions import REVIEW_TOOL_NAME, build_review_suggestions_tool
from harness.tools.charts import build_render_chart_tool
from harness.tools.conversations import (
    ARCHIVE_TOOL_NAME,
    LIST_TOOL_NAME as LIST_CONVERSATIONS_TOOL_NAME,
    PIN_TOOL_NAME,
    RENAME_TOOL_NAME,
    START_TOOL_NAME,
    build_archive_conversations_tool,
    build_list_conversations_tool,
    build_pin_conversations_tool,
    build_rename_conversations_tool,
    build_start_conversation_tool,
)
from harness.tools.conversations.client import ConversationCaller
from harness.tools.create_skill import build_create_skill_tool
from harness.tools.forget import build_forget_tool
from harness.tools.live_pages import (
    PRESENT_PAGE_TOOL_NAME,
    START_PAGE_TOOL_NAME,
    build_present_page_tool,
    build_start_page_tool,
)
from harness.tools.look_back import LOOK_BACK_TOOL_NAME, build_look_back_tool
from harness.tools.memory_search import build_memory_search_tool
from harness.tools.notify_user import NOTIFY_USER_TOOL_NAME, build_notify_user_tool
from harness.tools.present_artifact import build_present_artifact_tool
from harness.tools.remember import build_remember_tool
from harness.tools.schedules.names import (
    CREATE_TOOL_NAME as CREATE_SCHEDULE_TOOL_NAME,
    DELETE_TOOL_NAME as DELETE_SCHEDULE_TOOL_NAME,
    LIST_TOOL_NAME as LIST_SCHEDULES_TOOL_NAME,
    UPDATE_TOOL_NAME as UPDATE_SCHEDULE_TOOL_NAME,
)
from harness.tools.schedules.tool import (
    build_create_schedule_tool,
    build_delete_schedule_tool,
    build_list_schedules_tool,
    build_update_schedule_tool,
)
from harness.tools.user_guide import USER_GUIDE_TOOL_NAME, build_user_guide_tool
from harness.tools.user_setup import USER_SETUP_TOOL_NAME, build_user_setup_tool
from harness.tools.view_image import build_view_image_tool


@dataclass(frozen=True)
class NativeToolContext:
    """Per-run binding a native-tool builder needs. Assembled from the agent's
    ``self.context`` at build time; safe to hold identity because every request
    builds its own agent instance (nothing shared across users)."""

    user_id: str
    agent_slug: str
    conversation_id: Optional[str]
    use_memory: bool = True
    search_past_convs: bool = False
    # Provenance for anything this run writes durably. `run_id`/`thread_id` come
    # straight from the run config; `trust_level` is decided by the agent, which
    # is the only layer that can see the whole tool set (a builder cannot).
    run_id: Optional[str] = None
    thread_id: Optional[str] = None
    trust_level: str = "unknown"
    # The run's conversation files (plan 36), shared with its filesystem
    # mounts. None when the run has no conversation.
    files: ConversationFiles | None = None
    # Someone is there to answer: a chat turn. A scheduled task's run is not
    # (nobody would ever resume it), so it never gets `ask_user`.
    interactive: bool = True
    # The background task this run is (plan 41), or None for a chat turn. A
    # task never asks the user anything: only the orchestrator may pause on a
    # question, so ``ask_user`` is not even attached to a task run.
    async_task_id: Optional[str] = None
    # The run's conversation has at least one canvas document (plan 44 v2):
    # probed by the agent at build time from the same version rows the
    # per-turn canvas note reads. Gates the comment tools.
    has_canvas_documents: bool = False
    # The run's comment-write budget, shared by the two comment writes. The
    # agent instance owns it (one per run), so every context it builds — the
    # builtins and any `{native: …}` reference — counts against the same cap.
    comment_writes: Optional[CommentWriteBudget] = None
    # This answer's workflow builds (``harness.tools.workflow_builder.session.WorkflowBuilds``),
    # or None where the run may not build. Untyped: that package registers its tools itself,
    # because the workflow engine it needs reads this registry.
    workflow_builds: Any = None
    # The bridge lets this run's agent start conversations and tidy the user's
    # (plan 57), see what they have set up and keep their schedules: a chat with them, not private, not a trial. It checks again on
    # every call.
    manage_conversations: bool = False
    # The bridge lets this run's agent notify its user's phone: a chat with them
    # or a schedule's run, never a workflow's step or a trial. It checks again on
    # every call, and counts them.
    notify_user: bool = False

    @property
    def comments_available(self) -> bool:
        """The comment tools' gate: a user's conversation with canvas documents, not a background task."""
        return bool(
            self.user_id and self.conversation_id and self.has_canvas_documents
            and self.comment_writes is not None and not self.async_task_id
        )

    @cached_property
    def conversation_caller(self) -> ConversationCaller | None:
        """What the conversation tools call the bridge with; None where the run may not have them."""
        if not (self.manage_conversations and self.interactive and self.conversation_id and self.run_id):
            return None
        if self.async_task_id:
            return None
        return ConversationCaller(user_id=self.user_id, conversation_id=self.conversation_id, run_id=self.run_id)

    @cached_property
    def notify_caller(self) -> ConversationCaller | None:
        """What ``notify_user`` calls the bridge with; None where the run may not have it.

        Unlike the conversation tools, a schedule's run has it: nobody is watching that one.
        """
        if not (self.notify_user and self.conversation_id and self.run_id) or self.async_task_id:
            return None
        return ConversationCaller(user_id=self.user_id, conversation_id=self.conversation_id, run_id=self.run_id)


@dataclass(frozen=True)
class NativeToolDef:
    """A registered native tool: metadata + a context-bound builder.

    ``builder(ctx)`` returns the LangChain tool, or ``None`` when this run does
    not satisfy the tool's gate (e.g. ``remember`` when memory is off). Reserved
    deepagents names (``write_todos``, ``read_file`` …) are NOT registered here —
    those are provided by deepagents itself.
    """

    name: str
    description: str
    builder: Callable[[NativeToolContext], Optional[Any]]
    # Auto-attach tools are given to every deep agent (subject to their gate),
    # not selected in `agent.yaml`. Non-auto tools are opt-in via `{native: ...}`.
    auto_attach: bool = False


# Registration order is preserved (dict insertion order) and is the order
# auto-attach tools are appended to a deep agent.
NATIVE_TOOLS: dict[str, NativeToolDef] = {}


def register_native_tool(defn: NativeToolDef) -> NativeToolDef:
    """Register a native tool. Raises on a duplicate name (fail-closed)."""
    if defn.name in NATIVE_TOOLS:
        raise ValueError(f"Native tool {defn.name!r} is already registered.")
    NATIVE_TOOLS[defn.name] = defn
    return defn


# --- Built-in native tools --------------------------------------------------
# When each one is attached (its builder returns None otherwise):
#   remember               → attached when use_memory is on
#   forget                 → same gate; HITL-gated (a delete has no undo)
#   search_past_conversations → attached when the user opted into search_past_convs
#   present_artifact       → attached whenever there is a conversation to point into
#   start_page, present_page
#                          → same gate; a live page and its card
#   view_image             → same gate; reads from input/ and output/
#   create_skill           → always attached (HITL-gated; writes to the user's pool)
#   render_chart           → attached whenever there is a conversation to draw into
#   ask_user               → attached to an interactive conversation run (never
#                            gated; refuses inside a sub-agent)
#   list_comments, reply_to_comment, add_comment
#                          → attached when the conversation has a canvas document
#                            and the run is not a background task (not gated;
#                            the two writes are bounded to 10 per run instead,
#                            the read is not counted). There is no resolve
#                            tool: the user resolves a thread.
#   review_suggestions     → the same gate, plus the run's conversation files
#                            (it writes the document file as the agent's edit);
#                            not gated, not counted against the comment budget.
#   start_conversation, list_conversations, rename_conversations,
#   pin_conversations, archive_conversations
#                          → attached where the bridge says so
#                            (``manage_conversations``) and the run is not a
#                            background task; all but the list are changes, so
#                            the approval mode decides whether they ask.
#   look_back              → attached whenever there is a conversation, to a
#                            background task too (its own thread's history); a read.
#   user_guide             → always, where the image has the guide; a read.
#   user_setup             → the conversation tools' gate; a read.
#   list_schedules, create_schedule, update_schedule, delete_schedule
#                          → the conversation tools' gate; all but the list ask,
#                            in every mode.
#   notify_user            → attached where the bridge says so (``notify_user``:
#                            a chat or a scheduled run) and the run is not a
#                            background task; never asks (the bridge allows 3
#                            for each answer, and only the user's own phone rings).
#   build_workflow and the seven beside it (``harness.tools.workflow_builder``)
#                          → attached where the bridge says so (``build_workflows``:
#                            a chat with the user) and the run is not a background
#                            task; ``workflow_finish`` asks in every mode, and so does
#                            ``workflow_test_step`` for a step that changes something outside.

register_native_tool(
    NativeToolDef(
        name="remember",
        description="Save a durable fact to this (user, agent)'s long-term memory.",
        auto_attach=True,
        builder=lambda ctx: (
            build_remember_tool(
                user_id=ctx.user_id,
                agent_slug=ctx.agent_slug,
                conversation_id=ctx.conversation_id,
                run_id=ctx.run_id,
                thread_id=ctx.thread_id,
                trust_level=ctx.trust_level,
            )
            if ctx.use_memory
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name="forget",
        description="Delete one memory from this (user, agent)'s long-term memory.",
        auto_attach=True,
        builder=lambda ctx: (
            build_forget_tool(user_id=ctx.user_id, agent_slug=ctx.agent_slug)
            if ctx.use_memory
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name="search_past_conversations",
        description="Semantically search the user's earlier conversations (opt-in).",
        auto_attach=True,
        builder=lambda ctx: (
            build_memory_search_tool(
                user_id=ctx.user_id,
                conversation_id=ctx.conversation_id,
            )
            if ctx.search_past_convs
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name="render_chart",
        description="Draw a chart inline in the reply from data the agent supplies.",
        auto_attach=True,
        # Not HITL-gated: it draws, it does not write. Nothing leaves the run —
        # the payload is projected to the plotted fields and rendered in the
        # timeline, so there is no side effect for a human to approve.
        builder=lambda ctx: (
            build_render_chart_tool(
                agent_slug=ctx.agent_slug,
                conversation_id=ctx.conversation_id,
            )
            if ctx.conversation_id
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name="view_image",
        description="Look at an image from the conversation's input/ or output/ folder.",
        auto_attach=True,
        builder=lambda ctx: build_view_image_tool(files=ctx.files) if ctx.files else None,
    )
)

register_native_tool(
    NativeToolDef(
        name="present_artifact",
        description="Hand a finished output/ file to the user as a document card in the reply.",
        auto_attach=True,
        builder=lambda ctx: build_present_artifact_tool(files=ctx.files) if ctx.files else None,
    )
)

# A live page (``harness.tools.live_pages``). Not HITL-gated, like
# ``present_artifact``: they show what the agent already wrote.
register_native_tool(
    NativeToolDef(
        name=START_PAGE_TOOL_NAME,
        description="Start a live page: a small web page that opens beside the chat, to look at or use.",
        auto_attach=True,
        builder=lambda ctx: build_start_page_tool(files=ctx.files) if ctx.files else None,
    )
)

register_native_tool(
    NativeToolDef(
        name=PRESENT_PAGE_TOOL_NAME,
        description="Check a live page and show it to the user as a card in the reply.",
        auto_attach=True,
        builder=lambda ctx: build_present_page_tool(files=ctx.files) if ctx.files else None,
    )
)

register_native_tool(
    NativeToolDef(
        name="create_skill",
        description="Author a reusable skill into the user's pool and enable it for this agent.",
        auto_attach=True,
        # HITL by default: this writes a new folder into the user's own
        # workspace, and the platform's stance on agent-initiated writes is
        # fail-closed. Relaxing this later is one flag; discovering it should
        # not have been open is not recoverable.
        builder=lambda ctx: build_create_skill_tool(
            user_id=ctx.user_id,
            agent_slug=ctx.agent_slug,
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name="ask_user",
        description="Ask the user 1-3 clarifying questions with suggested answers, pausing until they reply.",
        auto_attach=True,
        # The call is itself the human-in-the-loop pause, so it is never gated
        # (see `BuiltinTool.gateable`). It needs someone to answer: a
        # conversation, and a run the user is actually watching.
        builder=lambda ctx: (
            build_ask_user_tool() if ctx.conversation_id and ctx.interactive and not ctx.async_task_id else None
        ),
    )
)


# The canvas comment tools (plan 44 v2). Not HITL-gated: a comment is not a
# document edit and nothing leaves the conversation; the per-run write budget
# bounds the writes instead. The `comments_available` gate guarantees the
# budget and the conversation are there. The read comes first: it is what the
# agent reaches for before answering a thread it cannot see in the note.
register_native_tool(
    NativeToolDef(
        name=LIST_TOOL_NAME,
        description="Read the comment threads (open, resolved or all) on the conversation's canvas documents.",
        auto_attach=True,
        # Read-only, so not counted against the write budget; it shares the
        # writes' gate so the three always come and go together.
        builder=lambda ctx: (
            build_list_comments_tool(files=ctx.files)
            if ctx.comments_available and ctx.files is not None
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name=REPLY_TOOL_NAME,
        description="Reply in a comment thread on one of the conversation's canvas documents.",
        auto_attach=True,
        builder=lambda ctx: (
            build_reply_to_comment_tool(files=ctx.files, budget=ctx.comment_writes)
            if ctx.comments_available and ctx.files is not None and ctx.comment_writes is not None
            else None
        ),
    )
)

register_native_tool(
    NativeToolDef(
        name=ADD_TOOL_NAME,
        description="Leave a comment (an assumption or a question) on a passage of a canvas document.",
        auto_attach=True,
        builder=lambda ctx: (
            build_add_comment_tool(files=ctx.files, budget=ctx.comment_writes)
            if ctx.comments_available and ctx.files is not None and ctx.comment_writes is not None
            else None
        ),
    )
)

# The user's pending suggestions (plan 44, Phase 4.6): accepted or rejected only
# when the user asks — the prompt and the canvas note state that rule. Same gate
# as the comment tools, so the canvas tools always come and go together; it also
# needs the run's conversation files, through which an accept is written exactly
# like the agent's own `edit_file` (so the run-end capture records it as the
# agent's version). Not HITL-gated: the user asked for it, and it touches only
# their own suggestions. Not counted against the comment-write budget.
register_native_tool(
    NativeToolDef(
        name=REVIEW_TOOL_NAME,
        description="Accept or reject the user's pending suggestions on a canvas document, when they ask.",
        auto_attach=True,
        builder=lambda ctx: (
            build_review_suggestions_tool(files=ctx.files)
            if ctx.comments_available and ctx.files is not None
            else None
        ),
    )
)

# The user's conversations (plan 57): start one, and list, rename, pin and
# archive them. One gate for the five.
for _name, _description, _build in (
    (START_TOOL_NAME, "Start a conversation nested under this one, at work on its own.", build_start_conversation_tool),
    (LIST_CONVERSATIONS_TOOL_NAME, "List the user's conversations: titles and dates, never what was said.",
     build_list_conversations_tool),
    (RENAME_TOOL_NAME, "Give some of the user's conversations new titles.", build_rename_conversations_tool),
    (PIN_TOOL_NAME, "Pin or unpin some of the user's conversations.", build_pin_conversations_tool),
    (ARCHIVE_TOOL_NAME, "Archive some of the user's conversations, or bring them back.",
     build_archive_conversations_tool),
):
    register_native_tool(
        NativeToolDef(
            name=_name,
            description=_description,
            auto_attach=True,
            builder=lambda ctx, build=_build: build(ctx.conversation_caller) if ctx.conversation_caller else None,
        )
    )

# What a compaction folded away of the run's own conversation.
register_native_tool(
    NativeToolDef(
        name=LOOK_BACK_TOOL_NAME,
        description="Search and read the earlier part of this conversation, after it was compacted. Read only.",
        auto_attach=True,
        builder=lambda ctx: (
            build_look_back_tool(files=ctx.files, is_subagent=ctx.async_task_id is not None) if ctx.files else None
        ),
    )
)

# The app's user guide: the same pages for every agent.
register_native_tool(
    NativeToolDef(
        name=USER_GUIDE_TOOL_NAME,
        description="Read a page of the app's user guide. Read only.",
        auto_attach=True,
        builder=lambda ctx: build_user_guide_tool(),
    )
)

# What the user has set up in the app. The conversation tools' gate and caller:
# only the agent the user talks to, where the bridge says so.
register_native_tool(
    NativeToolDef(
        name=USER_SETUP_TOOL_NAME,
        description="See the user's connectors, schedules, workflows, agents and providers. Read only.",
        auto_attach=True,
        builder=lambda ctx: build_user_setup_tool(ctx.conversation_caller) if ctx.conversation_caller else None,
    )
)

# The user's schedules, through the same gate and caller.
for _name, _description, _build in (
    (LIST_SCHEDULES_TOOL_NAME, "See the user's schedules and when each runs next. Read only.", build_list_schedules_tool),
    (CREATE_SCHEDULE_TOOL_NAME, "Make an agent do something by itself, at a time or again and again. Asks in every mode.",
     build_create_schedule_tool),
    (UPDATE_SCHEDULE_TOOL_NAME, "Change, pause or resume one of the user's schedules. Asks in every mode.",
     build_update_schedule_tool),
    (DELETE_SCHEDULE_TOOL_NAME, "Delete some of the user's schedules. Asks in every mode.", build_delete_schedule_tool),
):
    register_native_tool(
        NativeToolDef(
            name=_name,
            description=_description,
            auto_attach=True,
            builder=lambda ctx, build=_build: build(ctx.conversation_caller) if ctx.conversation_caller else None,
        )
    )

# A notification on the user's own phone. Not HITL-gated: it reaches nobody else,
# the bridge limits it, and in a scheduled run nobody is there to approve it.
register_native_tool(
    NativeToolDef(
        name=NOTIFY_USER_TOOL_NAME,
        description="Send the user a short notification on their phone, while the agent works.",
        auto_attach=True,
        builder=lambda ctx: build_notify_user_tool(ctx.notify_caller) if ctx.notify_caller else None,
    )
)


# --- Public API -------------------------------------------------------------
def is_known_native_tool(name: str) -> bool:
    """Whether ``name`` is a registered native tool (used to validate specs)."""
    return name in NATIVE_TOOLS


def resolve_native_tool(name: str, ctx: NativeToolContext) -> Optional[Any]:
    """Build a native tool selected by an agent (``{native: name}``).

    Returns the bound tool, or ``None`` when unknown or gated off this run."""
    defn = NATIVE_TOOLS.get(name)
    return defn.builder(ctx) if defn is not None else None


def build_auto_attach_tools(ctx: NativeToolContext) -> list[Any]:
    """The always-on builtins every deep agent gets, in registration order,
    each subject to its own gate. ``DeepAgent._builtin_tools`` delegates here."""
    tools: list[Any] = []
    for defn in NATIVE_TOOLS.values():
        if not defn.auto_attach:
            continue
        tool = defn.builder(ctx)
        if tool is not None:
            tools.append(tool)
    return tools


__all__ = [
    "NATIVE_TOOLS",
    "NativeToolContext",
    "NativeToolDef",
    "build_auto_attach_tools",
    "is_known_native_tool",
    "register_native_tool",
    "resolve_native_tool",
]
