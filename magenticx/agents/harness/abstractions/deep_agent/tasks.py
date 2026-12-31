"""How a deep agent's run starts background tasks (plan 41).

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. Every sub-agent is
a background task; this module answers whether a run may start any (it needs a
user, a conversation and a branch thread to bind them to), which definition
version its task tree is pinned to, what its children inherit, the signed
launch token they are started with, and the task tools (``AsyncTaskMiddleware``)
that start them. The task node's own graph is built with the main agent's, in
:mod:`harness.abstractions.deep_agent.build`.
"""
import hashlib
from collections.abc import Mapping, Sequence
from typing import Any

from core.logging import get_logger
from harness.async_tasks.client import AsyncTaskMiddleware
from harness.async_tasks.specs import async_subagent_specs
from harness.async_tasks.talk import TaskTalkMiddleware, talk_middleware
from harness.async_tasks.token import InheritedContext, mint_launch_token, verify_launch_token
from harness.prompt_engineering.local_time import parse_locale, parse_time_zone

logger = get_logger(__name__)


class TaskTreeMixin:
    """The task identity of a run and the tools that launch its children.

    Mixed into ``DeepAgent``; reads the run's ``context``, ``run_config``,
    ``name``, ``version``, ``effort``, ``interactive``, ``model_overrides`` and
    ``async_task_node`` from the agent.
    """

    def definition_fingerprint(self) -> str:
        """The definition version a task tree is pinned to (the ``graph_id``'s).

        Code agents change only with a deploy, so their class and ``version``
        name them. Declarative agents hash their definition instead
        (``YamlDeepAgent``). Hex only, so it can never contain the ``@`` or
        ``:`` of a graph id.
        """
        raw = f"{type(self).__module__}.{type(self).__qualname__}:{self.version}"
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


    def _branch_thread_id(self) -> str:
        """The orchestrator's branch thread: the run context's, else the run's thread."""
        ctx = self.context or {}
        value = ctx.get("branch_thread_id") or self.run_config.get("configurable", {}).get("thread_id") or ""
        return str(value)


    def _has_task_identity(self) -> bool:
        """Whether this run can start background tasks at all.

        A task is bound to a user, a conversation and the branch thread it was
        started from (the launch token signs all three), so a run without them
        — a build outside any conversation thread — gets no task tools and no
        sub-agents, rather than tasks bound to nothing. Logged, since every
        chat, task and compaction run has them.
        """
        ctx = self.context or {}
        if ctx.get("workflow_run_id"):
            # A workflow's agent step (plan 50 R9): its "conversation" only
            # names the workflow run, so a task would have no chat to report
            # back to. The step runs the agent without sub-agents.
            logger.info("async_tasks_workflow_step", "An agent run inside a workflow; built without sub-agents",
                        agent_slug=self.name)
            return False
        if ctx.get("user_id") and ctx.get("conversation_id") and self._branch_thread_id():
            return True
        logger.warning(
            "async_tasks_no_identity",
            "The run has no user, conversation or branch thread to bind tasks to; built without sub-agents",
            agent_slug=self.name,
        )
        return False


    def _inherited_context(self) -> InheritedContext:
        """What this run's children inherit (see ``InheritedContext``)."""
        if self.async_task_node is not None:
            return self.async_task_node.inherited
        ctx = self.context or {}
        tool_config = ctx.get("tool_config")
        owner = ctx.get("agent_owner_id")
        command = ctx.get("command")
        use_memory = ctx.get("use_memory")
        return InheritedContext(
            interactive=self.interactive,
            use_memory=use_memory if isinstance(use_memory, bool) else None,
            search_past_convs=bool(ctx.get("search_past_convs")),
            tool_config=dict(tool_config) if isinstance(tool_config, Mapping) else None,
            agent_owner_id=owner if isinstance(owner, str) and owner else None,
            command=command if isinstance(command, str) and command else None,
            effort=self.effort,
            model_overrides=dict(self.model_overrides) or None,
            # A child reads the clock in the same zone as its launcher.
            time_zone=parse_time_zone(ctx.get("time_zone")),
            locale=parse_locale(ctx.get("locale")),
            chat_allows=ctx.get("chat_allowed_tools") is not None,
        )


    def _launch_token(self) -> str:
        """The task-launch token this build's children are started with.

        Minted per build (agents are built per request and per task run), and
        bound to this run's identity and its place in the tree; the router
        reads the caller from it, never from the request body.
        """
        node = self.async_task_node
        if node is not None:
            return mint_launch_token(
                user_id=node.user_id,
                conversation_id=node.conversation_id,
                root_run_id=node.root_run_id,
                branch_thread_id=node.branch_thread_id,
                caller_task_id=node.task_id,
                caller_depth=node.depth,
                caller_path=list(node.path),
                agent_slug=node.agent_slug,
                definition_version=node.definition_version,
                context=node.inherited,
            )
        ctx = self.context or {}
        branch = self._branch_thread_id()
        return mint_launch_token(
            user_id=str(ctx["user_id"]),
            conversation_id=str(ctx["conversation_id"]),
            root_run_id=str(ctx.get("run_id") or branch),
            branch_thread_id=branch,
            caller_task_id=None,
            caller_depth=0,
            caller_path=[],
            agent_slug=self.name,
            definition_version=self.definition_fingerprint(),
            context=self._inherited_context(),
        )


    def _talk_middleware(self, launch_token: str, *, has_children: bool) -> TaskTalkMiddleware:
        """Messages between this run and the agents one step from it
        (plan 56), as the caller its launch token names."""
        return talk_middleware(verify_launch_token(launch_token), has_children=has_children)


    def _task_middleware(
        self,
        children: Sequence[Mapping[str, Any]],
        *,
        parent_path: Sequence[str],
        launch_token: str,
    ) -> AsyncTaskMiddleware:
        """The start, stop and list tools over ``children``, served by this process's ``/ap``."""
        node = self.async_task_node
        return AsyncTaskMiddleware(async_subagents=async_subagent_specs(
            children,
            agent_slug=node.agent_slug if node is not None else self.name,
            definition_version=node.definition_version if node is not None else self.definition_fingerprint(),
            parent_path=parent_path,
            launch_token=launch_token,
        ))
