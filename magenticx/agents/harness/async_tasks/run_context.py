"""What a task run is given: its context, its owner's provider keys and MCP tools.

All of it is rebuilt or fetched for each run, never read from a request: the
context from the task's row, the keys and the MCP access bundle from the
bridge for the task's owner (held in memory for the run only — never on the
task row, in its context or in Redis).
"""
from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable, Mapping
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from typing import Any

from harness.async_tasks.token import InheritedContext
from harness.models.credentials import ProviderCredentials
from utils.mcp_access import fetch_background_mcp_access, fetch_background_provider_credentials
from utils.mcp_sessions import McpRunTools, open_mcp_sessions


def task_context(task: Mapping[str, Any], run_id: str) -> dict[str, Any]:
    """A task run's context, rebuilt from its row — never from a request.

    ``branch_thread_id`` is the root's branch: the shared scratch store and
    everything else keyed by branch see the orchestrator's branch, not the
    task's own thread. ``branch_message_id`` is the root's answer message,
    so the task sees the uploads of the orchestrator's branch. ``async_task_id``
    marks the run as a task's (no ``ask_user``).
    """
    inherited = InheritedContext.model_validate(task.get("context") or {})
    context: dict[str, Any] = {
        "user_id": task["user_id"],
        "conversation_id": task["conversation_id"],
        "run_id": run_id,
        "thread_id": task["task_id"],
        "branch_thread_id": task["branch_thread_id"],
        "branch_message_id": task["root_run_id"],
        "async_task_id": task["task_id"],
        "interactive": inherited.interactive,
        "search_past_convs": inherited.search_past_convs,
    }
    if inherited.use_memory is not None:
        context["use_memory"] = inherited.use_memory
    if inherited.tool_config is not None:
        context["tool_config"] = inherited.tool_config
    if inherited.agent_owner_id:
        context["agent_owner_id"] = inherited.agent_owner_id
    if inherited.command:
        context["command"] = inherited.command
    if inherited.effort:
        context["effort"] = inherited.effort
    if inherited.model_overrides:
        context["model_overrides"] = inherited.model_overrides
    if inherited.time_zone:
        context["time_zone"] = inherited.time_zone
    if inherited.locale:
        context["locale"] = inherited.locale
    if inherited.chat_allows:
        # Empty: what is allowed is read live, and a tool the person took back
        # since the launch must not come back with an old list.
        context["chat_allowed_tools"] = []
    return context


McpToolsFactory = Callable[[Mapping[str, Any]], AbstractAsyncContextManager[McpRunTools]]
ProviderCredentialsFactory = Callable[[Mapping[str, Any]], Awaitable[ProviderCredentials]]


async def task_provider_credentials(task: Mapping[str, Any]) -> ProviderCredentials:
    """A task run's provider keys: its owner's, fetched from the bridge for this run (plan 47 §3.7).

    Held in memory for the run only — bound to the run's own asyncio task,
    never on the task row, in its context or in Redis.
    """
    return await fetch_background_provider_credentials(user_id=str(task["user_id"]), task_id=str(task["task_id"]))


@asynccontextmanager
async def task_mcp_tools(task: Mapping[str, Any]) -> AsyncIterator[McpRunTools]:
    """A task run's MCP tools: its owner's servers, opened for this run only.

    A task outlives the request that started it, so its MCP access bundle is
    fetched from the bridge (``POST /v1/internal/credentials`` with the task
    id; refused unless the task is live and the user's) and held in memory for
    the run — never on the task row, in its context or in Redis. No bundle (the
    bridge refused, or is unreachable) means no MCP tools.
    """
    bundle = await fetch_background_mcp_access(user_id=str(task["user_id"]), task_id=str(task["task_id"]))
    async with open_mcp_sessions(bundle, owner=str(task["user_id"])) as tools:
        yield tools
