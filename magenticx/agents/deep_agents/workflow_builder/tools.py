"""The Workflow builder's build session and the only tools it gets.

Its tools are the nine ``harness.tools.workflow_builder`` tools plus
``ask_user``: no sub-agents, filesystem, ``execute``, web tools or memory. They
resolve only for a run that carries a build session, so no other agent can get
them by name.
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from harness.memory import get_memory_pool, has_memory_pool
from harness.tools.ask_user import ASK_USER_TOOL_NAME
from harness.tools.registry import NativeToolContext, resolve_native_tool
from harness.tools.workflow_builder import (
    WORKFLOW_BUILDER_TOOL_NAMES,
    WorkflowBuildSession,
    build_session_for,
)
from harness.workflows.store import WorkflowStore


def builder_session(context: Mapping[str, Any]) -> WorkflowBuildSession | None:
    """The run's build session (owner, conversation, run), backed by the workflow store when it is up."""
    store = WorkflowStore(get_memory_pool()) if has_memory_pool() else None
    return build_session_for(context, store)


def builder_tools(
    session: WorkflowBuildSession,
    *,
    context: Mapping[str, Any],
    agent_slug: str,
    interactive: bool,
    async_task_id: str | None,
) -> list[Any]:
    """The builder's tools for this run: its nine own tools and ``ask_user`` (when the run can ask)."""
    native = NativeToolContext(
        user_id=str(context.get("user_id") or ""),
        agent_slug=agent_slug,
        conversation_id=context.get("conversation_id"),
        use_memory=False,
        run_id=context.get("run_id"),
        thread_id=context.get("thread_id"),
        interactive=interactive,
        async_task_id=async_task_id,
        workflow_build=session,
    )
    tools = [resolve_native_tool(name, native) for name in WORKFLOW_BUILDER_TOOL_NAMES]
    tools.append(resolve_native_tool(ASK_USER_TOOL_NAME, native))
    return [tool for tool in tools if tool is not None]


__all__ = ["builder_session", "builder_tools"]
