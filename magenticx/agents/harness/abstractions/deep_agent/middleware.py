"""The middleware stack of a deep agent: its default and every platform guarantee.

Part of :class:`harness.abstractions.deep_agent.agent.DeepAgent`. A concrete agent
chooses its stack (``default_middleware``); this module then guarantees, for
the main agent and every background task's node alike, what no stack may lack:
tool errors that degrade to results, calls that arrived cut refused, measured tool and model calls, waited-out
rate limits, live ``execute`` output, cited sources, bounded tool images, the
user's reasoning effort — and the 0.6.x planning + filesystem base deepagents
0.7 no longer adds by itself.
"""
from collections.abc import Sequence
from typing import Any, Optional

from deepagents.middleware.filesystem import FilesystemMiddleware
from langchain.agents.middleware import TodoListMiddleware

from core.settings import settings
from harness.filesystem import filesystem_middleware
from harness.memory import has_memory_pool
from harness.middlewares import (
    ConfigurableSummarizationMiddleware,
    ExecuteStreamMiddleware,
    RetryOnRateLimitMiddleware,
    SourcesMiddleware,
    StaleThinkingMiddleware,
    ToolErrorMiddleware,
    ToolImagesMiddleware,
    ToolMetricsMiddleware,
    UsageMetricsMiddleware,
    WholeCallsMiddleware,
    build_summarization_middleware,
)
from harness.middlewares.context_breakdown import PromptLayout
from harness.middlewares.live_pages import LivePagesMiddleware
from harness.middlewares.workflow_builds import WorkflowBuildsMiddleware
from harness.models import EffortMiddleware
from utils.mcp_tools import get_tool_cache_key


def ensure_planning_and_filesystem(stack: Sequence[Any] | None, backend: Any, permissions: list[Any]) -> list[Any]:
    """``stack`` with the 0.6.x base guaranteed: ``write_todos`` and our filesystem.

    deepagents 0.7 no longer adds ``TodoListMiddleware`` to a deep agent, and
    its own filesystem middleware differs from 0.6.x (see
    :mod:`harness.filesystem.middleware`). Both are put back here (never
    duplicated) for the stacks deepagents assembles — the main agent's and each
    background task's node — where a middleware with a stock name replaces
    deepagents' own in place and a new one lands after its base. The write-deny
    rules ride this middleware, never ``create_deep_agent(permissions=)``.
    """
    items = list(stack or [])
    if not any(isinstance(m, TodoListMiddleware) for m in items):
        items.insert(0, TodoListMiddleware())
    if not any(isinstance(m, FilesystemMiddleware) for m in items):
        items.insert(1, filesystem_middleware(backend, permissions))
    return items


class MiddlewareStackMixin:
    """The stack a deep agent runs, and the guarantees laid over any stack.

    Mixed into ``DeepAgent``; reads the run's ``context``, ``effort``,
    ``conversation_files``, ``workflow_builds`` and ``is_web_search_tool`` from the agent.
    """

    # Middleware exposed on the instance so a subclass composes its stack via self
    # (no imports). build_summarization_middleware is the configured factory.
    tool_error_middleware = ToolErrorMiddleware
    build_summarization_middleware = staticmethod(build_summarization_middleware)


    def default_middleware(self, model: Any, backend: Any) -> list[Any]:
        """The middleware stack a deep agent gets unless it overrides this.

        Override to add/drop/reconfigure middleware. ``ToolErrorMiddleware``,
        ``ToolMetricsMiddleware``, ``RetryOnRateLimitMiddleware``,
        ``UsageMetricsMiddleware``, ``SourcesMiddleware`` and
        ``ToolImagesMiddleware`` (plus ``EffortMiddleware`` when the user
        picked an effort) are force-guaranteed by ``build_deep_agent``
        regardless, so it's safe to omit them here. The summarizer replaces
        deepagents' stock one with env-tuned thresholds and offloads to
        ``backend`` (the shared per-conversation disk).
        """
        return [
            self.tool_error_middleware(),
            self.build_summarization_middleware(model, backend),
        ]


    @staticmethod
    def _ensure_tool_error_middleware(stack: Optional[Sequence[Any]]) -> list[Any]:
        """Return ``stack`` with ``ToolErrorMiddleware`` guaranteed (prepended if
        missing, never duplicated). Applied by ``build_deep_agent`` to the agent
        and every task node so a tool error degrades to a ToolMessage instead of
        aborting — whatever middleware a concrete agent sets.
        """
        items = list(stack or [])
        if not any(isinstance(m, ToolErrorMiddleware) for m in items):
            items.insert(0, ToolErrorMiddleware())
        return items


    @staticmethod
    def _ensure_whole_calls_middleware(stack: Sequence[Any]) -> list[Any]:
        """Return ``stack`` with ``WholeCallsMiddleware`` guaranteed (never duplicated),
        so a call whose arguments were cut never runs with what arrived of them.

        Placed directly after ``ToolErrorMiddleware``: outside everything that
        counts, asks or acts on a call, inside what measures it as an error.
        """
        items = list(stack)
        if not any(isinstance(m, WholeCallsMiddleware) for m in items):
            index = next((i for i, m in enumerate(items) if isinstance(m, ToolErrorMiddleware)), -1)
            items.insert(index + 1, WholeCallsMiddleware())
        return items


    @staticmethod
    def _ensure_tool_metrics_middleware(stack: Sequence[Any] | None) -> list[Any]:
        """Return ``stack`` with ``ToolMetricsMiddleware`` guaranteed (never
        duplicated), so every tool call — main agent and every sub-agent — is
        reported as ``TOOL_USAGE``.

        Placed directly before ``ToolErrorMiddleware`` (first means outermost),
        so a tool that raised reaches it as the converted error ToolMessage and
        is counted as an error; first in the stack when there is none.
        """
        items = list(stack or [])
        if any(isinstance(m, ToolMetricsMiddleware) for m in items):
            return items
        index = next((i for i, m in enumerate(items) if isinstance(m, ToolErrorMiddleware)), 0)
        items.insert(index, ToolMetricsMiddleware())
        return items


    def _run_middleware(self, stack: Sequence[Any] | None) -> list[Any]:
        """The platform guarantees, plus what belongs to this run: its sources
        and the user's reasoning effort, when they picked one. Used for the main
        agent and every task node, so the whole tree marks the
        pages it searched and thinks as hard as asked; a model that takes no
        effort is left untouched (``harness.models.effort``). Last, the repeat that
        keeps a chat alive when its tools or instructions changed under it
        (``StaleThinkingMiddleware``)."""
        items = self._ensure_tool_images_middleware(
            self._ensure_sources_middleware(self._ensure_platform_middleware(stack))
        )
        effort = self.effort
        if effort is not None and not any(isinstance(m, EffortMiddleware) for m in items):
            items.append(EffortMiddleware(effort))
        # Innermost: a call refused for its stale thinking is repeated with the effort it already has.
        if not any(isinstance(m, StaleThinkingMiddleware) for m in items):
            items.append(StaleThinkingMiddleware())
        return items


    def _ensure_sources_middleware(self, stack: Sequence[Any] | None) -> list[Any]:
        """Return ``stack`` with ``SourcesMiddleware`` guaranteed (never duplicated),
        bound to this run's user and conversation so a task's sources are kept
        where the orchestrator's citations resolve (plan 42), and to this run's
        web search tools (``is_web_search_tool``): no other tool is cited.

        Placed directly before ``ToolErrorMiddleware`` (first means outermost):
        a tool that raised reaches it as an error result and is left alone, and
        ``ToolMetricsMiddleware`` outside it measures the result the model reads.
        """
        items = list(stack or [])
        if any(isinstance(m, SourcesMiddleware) for m in items):
            return items
        ctx = self.context or {}
        index = next((i for i, m in enumerate(items) if isinstance(m, ToolErrorMiddleware)), 0)
        items.insert(index, SourcesMiddleware(
            user_id=ctx.get("user_id") or None, conversation_id=ctx.get("conversation_id") or None,
            is_web_search_tool=self.is_web_search_tool,
        ))
        return items


    def _ensure_tool_images_middleware(self, stack: Sequence[Any] | None) -> list[Any]:
        """Return ``stack`` with ``ToolImagesMiddleware`` guaranteed (never duplicated):
        a tool result shows the model at most ``TOOL_RESULT_INLINE_IMAGES``
        images, the rest saved to this run's conversation files for
        ``view_image``.

        Placed directly before ``ToolErrorMiddleware`` (inside
        ``SourcesMiddleware``), so it bounds the tool's own result. The files
        are resolved only when a result has images to save, and only for a run
        in a conversation.
        """
        items = list(stack or [])
        if any(isinstance(m, ToolImagesMiddleware) for m in items):
            return items
        ctx = self.context or {}
        has_files = bool(ctx.get("user_id") and ctx.get("conversation_id"))
        index = next((i for i, m in enumerate(items) if isinstance(m, ToolErrorMiddleware)), 0)
        items.insert(index, ToolImagesMiddleware(files=lambda: self.conversation_files if has_files else None))
        return items


    def live_pages_middleware(self) -> LivePagesMiddleware:
        """The main agent's guarantee that a changed live page is shown again.

        In every main agent's stack, so the state it keeps exists in every chat's
        graph; outside a conversation it has no files and does nothing."""
        ctx = self.context or {}
        has_files = bool(ctx.get("user_id") and ctx.get("conversation_id"))
        return LivePagesMiddleware(
            files=lambda: self.conversation_files if has_files and has_memory_pool() else None)


    def workflow_builds_middleware(self) -> WorkflowBuildsMiddleware:
        """The main agent's limits on the workflows it builds, and their end with its answer.

        In every main agent's stack, like the live pages': the state it keeps
        exists in every chat's graph, and where the run may not build it does nothing."""
        return WorkflowBuildsMiddleware(self.workflow_builds)


    @classmethod
    def _ensure_platform_middleware(cls, stack: Sequence[Any] | None) -> list[Any]:
        """Every guarantee a deep agent's or sub-agent's stack gets, in order:
        tool errors degrade to results, a call that arrived cut is refused,
        tool calls are measured, rate limits are waited out, an ``execute`` call's output streams live, model calls
        are measured."""
        stack = cls._ensure_whole_calls_middleware(cls._ensure_tool_error_middleware(stack))
        stack = cls._ensure_tool_metrics_middleware(stack)
        stack = cls._ensure_rate_limit_middleware(stack)
        stack = cls._ensure_execute_stream_middleware(stack)
        return cls._ensure_usage_metrics_middleware(stack)


    @staticmethod
    def _ensure_rate_limit_middleware(stack: Optional[Sequence[Any]]) -> list[Any]:
        """Return ``stack`` with ``RetryOnRateLimitMiddleware`` guaranteed (first,
        never duplicated), so a provider rate limit pauses the main agent or a
        sub-agent instead of failing the run.

        First means outermost: ``UsageMetricsMiddleware`` (appended last) sits
        inside it and times only the attempt that answered, never the wait.
        """
        items = list(stack or [])
        if not any(isinstance(m, RetryOnRateLimitMiddleware) for m in items):
            items.insert(0, RetryOnRateLimitMiddleware())
        return items


    @staticmethod
    def _ensure_execute_stream_middleware(stack: Sequence[Any]) -> list[Any]:
        """Return ``stack`` with ``ExecuteStreamMiddleware`` guaranteed (appended,
        never duplicated), so an ``execute`` call — main agent and every
        background task — shows its output while it runs. Its place does not
        matter: it only binds the call's stream target around the handler.
        """
        items = list(stack)
        if not any(isinstance(m, ExecuteStreamMiddleware) for m in items):
            items.append(ExecuteStreamMiddleware())
        return items


    @staticmethod
    def _ensure_usage_metrics_middleware(stack: Optional[Sequence[Any]]) -> list[Any]:
        """Return ``stack`` with ``UsageMetricsMiddleware`` guaranteed (appended if
        missing, never duplicated), so every model call — main agent and every
        sub-agent — reports its model, latency and context occupancy.

        Its "compacts at" marker is set only when the stack really carries our
        summarizer (the main agent and every background task's node do; a
        custom stack may run none), so the UI never shows a threshold that is
        not there.
        """
        items = list(stack or [])
        if any(isinstance(m, UsageMetricsMiddleware) for m in items):
            return items
        has_summarizer = any(isinstance(m, ConfigurableSummarizationMiddleware) for m in items)
        items.append(
            UsageMetricsMiddleware(
                compaction_fraction=settings.summarization.trigger_fraction if has_summarizer else None
            )
        )
        return items


    @staticmethod
    def bind_prompt_layout(
        stack: Sequence[Any], instructions: str | None, personalization: str = "", tools: Sequence[Any] = ()
    ) -> None:
        """Tell the stack's usage middleware which texts in the system prompt are
        the agent's own instructions and the user's personalization, and which
        tools come from the user's MCP servers (keyed ``server/tool``), so the
        context breakdown can tell them from the platform's."""
        mcp = frozenset(
            tool.name for tool in tools or () if "/" in get_tool_cache_key(tool) and isinstance(getattr(tool, "name", None), str)
        )
        layout = PromptLayout(instructions=instructions or "", personalization=personalization or "", mcp_tools=mcp)
        for middleware in stack:
            if isinstance(middleware, UsageMetricsMiddleware):
                middleware.prompt_layout = layout
