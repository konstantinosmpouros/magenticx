"""A deep agent's tools and the approval gates in front of them.

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. Decides which
built-in tools a run gets on top of its selected ones (and the canvas probe
that gates the comment tools), keeps the live MCP tools off the names the
platform owns, and wires the approval modes (plan 39 A) and the per-call gates
every build — main agent or background task — puts in front of them.
"""
from collections.abc import Mapping, Sequence
from functools import cached_property
from typing import Any, Optional

from core.logging import get_logger
from harness.conversation_files import DocumentVersionStore
from harness.memory import has_memory_pool
from harness.middlewares import ConfigurableSummarizationMiddleware
from harness.middlewares.tools_on_demand import ToolsOnDemandMiddleware
from harness.tools.approval_policy import ApprovalModeMiddleware, build_policy
from harness.tools.ask_user import ASK_USER_TOOL_NAME
from harness.tools.builtins import BUILTIN_BY_NAME
from harness.tools.canvas_comments import CommentWriteBudget
from harness.tools.gates import resolve_interrupt_on, strip_reserved_names, trust_level
from harness.tools.look_back import build_look_back_tool
from harness.tools.on_demand.catalogue import ToolCatalogue
from harness.tools.registry import NativeToolContext, build_auto_attach_tools
from harness.tools.workflow_builder import tool as _workflow_tools  # noqa: F401 - registers the group Automations
from harness.tools.workflow_builder.reviews import workflow_reviewers
from harness.tools.workflow_builder.session import WorkflowBuilds, workflow_builds_for

logger = get_logger(__name__)


def without_ask_user(tools: Sequence[Any] | None) -> list[Any]:
    """``tools`` minus ``ask_user``: only the main agent may pause the run on a
    question, at any depth (the tool also refuses a sub-agent's call)."""
    return [t for t in (tools or []) if getattr(t, "name", None) != ASK_USER_TOOL_NAME]


def unique_by_name(tools: Sequence[Any]) -> list[Any]:
    """``tools`` with each name once, the first kept. A YAML spec may list a
    native tool that is also always-on (``{native: render_chart}``), and the
    model API rejects two tools with one name."""
    seen: set[str] = set()
    unique: list[Any] = []
    for tool in tools:
        name = getattr(tool, "name", None)
        if name is not None and name in seen:
            continue
        if name is not None:
            seen.add(name)
        unique.append(tool)
    return unique


class ToolsMixin:
    """The built-in tools of a run, the live-tool filter and the approval wiring.

    Mixed into ``DeepAgent``; reads the run's ``context``, ``name``,
    ``use_memory``, ``tools``, ``tool_config`` and ``conversation_files`` from
    the agent.
    """

    # The canvas comment tools (plan 44 v2): whether this run's conversation
    # has a canvas document — probed in ensure_built(), since the registry's
    # builders are synchronous — and the run's comment-write budget, created
    # per instance on first use (``comment_writes``), so one per run.
    has_canvas_documents: bool = False
    _comment_writes: Optional[CommentWriteBudget] = None

    # Every tool of the run's open connectors, the ones this agent does not have
    # included: a workflow's step may use any of the user's.
    _live_tools: Sequence[Any] = ()

    def _builtin_tools(self) -> list[Any]:
        """Built-in tools every deep agent gets regardless of the client's MCP
        tool selection. Bound to this run's user/agent/conversation (read from
        ``self.context``), which is safe because each request builds its own
        agent instance + compiled graph — nothing is shared across users. All
        are skipped when there is no user context (e.g. registry warmup).

        Two independent preference gates:

        * ``remember`` (write to this (user, agent)'s persistent memory) is
          attached whenever ``self.use_memory`` is on — the same flag that
          mounts the ``/memories/`` tree it writes to. No point letting an agent
          save into a memory that isn't mounted.
        * ``search_past_conversations`` (cross-conversation semantic recall via
          the bridge's pgvector index) is **opt-in** via ``search_past_convs``.
        * ``present_artifact`` (designate a finished output/ file as a
          user-facing deliverable) is attached whenever there's a
          ``conversation_id`` — it has no preference gate but needs a
          conversation whose output/ mount it can point into.
        * ``start_page`` / ``present_page`` (a live page: a folder of files shown
          as one page beside the chat) have the same gate.
        * ``ask_user`` (clarifying questions, a HITL pause) additionally needs
          an interactive run — ``interactive`` in the context, false for a
          scheduled task's run, where nobody would ever answer.
        * ``list_comments`` / ``reply_to_comment`` / ``add_comment`` (plan 44 v2) need a
          conversation that has a canvas document (``has_canvas_documents``,
          probed in ``ensure_built``) and a run that is not a background
          task; the two writes share ``comment_writes`` (the read is not
          counted). The agent never resolves a
          thread — the user does.
        * ``review_suggestions`` (plan 44, Phase 4.6) has the same gate plus
          the run's conversation files: it accepts (writes the document file
          as the agent's edit) or rejects the user's pending suggestion set,
          only when the user asks. Not counted against ``comment_writes``.
        * the conversation tools (plan 57: start one, list, rename, pin,
          archive) need ``manage_conversations`` in the context, which the
          bridge sends only for a chat where the agent may act on them.
        * ``notify_user`` (a notification on the user's phone) needs
          ``notify_user`` in the context, which the bridge sends for a chat
          and for a schedule's run.
        * the workflow tools need a run that may build (``workflow_builds``).
        """
        ctx = self.context or {}
        user_id = ctx.get("user_id")
        if not user_id:
            return []
        # Delegate to the native-tool registry so the always-on builtins live in
        # one place (harness/tools/registry.py). Gating is unchanged: the builder
        # for each auto-attach tool returns None when its gate is off
        # (remember→use_memory, search_past_conversations→search_past_convs,
        # present_artifact / view_image→the conversation's files present).
        return build_auto_attach_tools(
            NativeToolContext(
                user_id=user_id,
                agent_slug=self.name,
                conversation_id=ctx.get("conversation_id"),
                use_memory=self.use_memory,
                search_past_convs=bool(ctx.get("search_past_convs")),
                run_id=ctx.get("run_id"),
                thread_id=ctx.get("thread_id"),
                trust_level=trust_level(self.tools),
                files=self.conversation_files if ctx.get("conversation_id") else None,
                interactive=self.interactive,
                async_task_id=self.async_task_id,
                has_canvas_documents=self.has_canvas_documents,
                comment_writes=self.comment_writes,
                manage_conversations=ctx.get("manage_conversations") is True,
                notify_user=ctx.get("notify_user") is True,
                workflow_builds=self.workflow_builds,
            )
        )


    def look_back_tools(self) -> list[Any]:
        """``look_back`` alone, for an agent or sub-agent with a tool list of its own.

        Each may be the one that reads a compacted thread, and the summary on
        top of it leads there. Empty outside a user's conversation.
        """
        ctx = self.context or {}
        if not (ctx.get("user_id") and ctx.get("conversation_id")):
            return []
        return [build_look_back_tool(files=self.conversation_files, is_subagent=self.async_task_id is not None)]

    @property
    def comment_writes(self) -> CommentWriteBudget:
        """This run's comment-write budget, shared by every context the agent builds tools from."""
        if self._comment_writes is None:
            self._comment_writes = CommentWriteBudget()
        return self._comment_writes


    @cached_property
    def workflow_builds(self) -> WorkflowBuilds | None:
        """This answer's workflow builds, or None where the run may not build: shared by
        the tools, the middleware that ends them and what their approvals show."""
        return workflow_builds_for(
            self.context or {}, interactive=self.interactive, async_task_id=self.async_task_id,
            live_tools=lambda: self._live_tools,
        )


    async def _probe_canvas_documents(self) -> bool:
        """Whether this run's conversation has at least one canvas document (plan 44 v2).

        The comment tools and their prompt section exist only then — the same
        version rows the per-turn canvas note reads. Not for a background
        task (the orchestrator answers the user's comments) nor without a
        user and a conversation. **Fail-open to "no"**: a database error
        means a run without the comment tools, never a failed build.
        """
        ctx = self.context or {}
        user_id, conversation_id = ctx.get("user_id"), ctx.get("conversation_id")
        if not user_id or not conversation_id or self.async_task_id is not None or not has_memory_pool():
            return False
        try:
            # The run's branch's documents, like everything else it reads.
            paths = await self.conversation_files.store.sibling(DocumentVersionStore).document_paths(
                str(user_id), str(conversation_id), limit=1)
        except Exception:  # like the turn's canvas note: a tool set is never worth a failed build
            logger.warning("canvas_documents_probe_failed",
                           "Could not tell whether the conversation has canvas documents; no comment tools",
                           agent_slug=self.name, exc_info=True)
            return False
        return bool(paths)


    # ---------------------------------------------------------------------
    # Tool management
    # ---------------------------------------------------------------------
    def attach_tools(self, live_tools: Sequence[Any]) -> None:
        """Attach this agent's share of the live MCP tools, and keep the whole list for the workflows it builds."""
        self._live_tools = list(live_tools)
        super().attach_tools(self._live_tools)

    def _apply_live_tools(self, tools: Sequence[Any]) -> None:
        """Attach live MCP tools, minus any whose name a prebuilt tool owns."""
        super()._apply_live_tools(strip_reserved_names(tools, agent_slug=self.name))


    # ---------------------------------------------------------------------
    # Approval modes (plan 39 A)
    # ---------------------------------------------------------------------
    def _approval_wiring(
        self,
        tools: Sequence[Any],
        own_gates: Mapping[str, Any] | None,
        stack: list[Any],
        *,
        legacy: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        """The ``interrupt_on`` for one build, and the mode middleware added to ``stack``.

        Every tool the build can have (its tools and the prebuilt roster) gets a
        per-call rule (:meth:`ApprovalPolicy.should_ask`); the mode it reads is
        pinned into the state by :class:`ApprovalModeMiddleware`. ``legacy`` is
        what the build gated before modes — the decision when no mode reached
        the run; resolved here for the main agent when not given.
        """
        if legacy is None:
            legacy = resolve_interrupt_on(
                tools, own_gates=own_gates, approvals=self.tool_config.approvals, agent_slug=self.name,
            )
        policy = build_policy(
            tools,
            builtin_names=list(BUILTIN_BY_NAME),
            author_gates=own_gates,
            legacy_gated=legacy,
            context=self.context,
            approvals=self.tool_config.approvals,
            reviewers=workflow_reviewers(self.workflow_builds) if self.workflow_builds else None,
        )
        stack.append(ApprovalModeMiddleware(policy, conversation_id=self.context.get("conversation_id")))
        # Every name the legacy map gates too, so a run without a mode stops for
        # exactly what it did before (a gate on a name outside the roster and
        # the tool list still reaches the middleware).
        names = [*BUILTIN_BY_NAME, *(getattr(tool, "name", "") for tool in tools), *legacy]
        return policy.interrupt_on([name for name in names if name])

    @staticmethod
    def _put_on_demand(stack: Sequence[Any], tools: Sequence[Any]) -> list[Any]:
        """``stack`` with the model's tool list fixed (plan 59): the last step of a build.

        Outside the summarizer, which measures the tools the model is really
        sent, and inside what reads the reply's calls by their real names: the
        citation links and the approvals.
        """
        inner = [m for m in stack if not isinstance(m, ApprovalModeMiddleware)]
        index = next((i for i, m in enumerate(inner) if isinstance(m, ConfigurableSummarizationMiddleware)), len(inner))
        approvals = [m for m in stack if isinstance(m, ApprovalModeMiddleware)]
        return [*inner[:index], *approvals, ToolsOnDemandMiddleware(ToolCatalogue(tools)), *inner[index:]]

    # ---------------------------------------------------------------------
    # Sub-agent gates
    # ---------------------------------------------------------------------
    def _subagent_gates(
        self,
        tools: Sequence[Any],
        spec_gates: Mapping[str, Any] | None,
        own_gates: Mapping[str, Any] | None,
    ) -> dict[str, Any]:
        """A task node's approval gates: the run's layers, with its own spec's
        gates on top of the agent's — then the user's choices and the locked
        gates, exactly as for the main agent, so no spec can clear a gate the
        platform mandates."""
        return resolve_interrupt_on(
            tools,
            own_gates={**(own_gates or {}), **(spec_gates or {})},
            approvals=self.tool_config.approvals,
            agent_slug=self.name,
        )
