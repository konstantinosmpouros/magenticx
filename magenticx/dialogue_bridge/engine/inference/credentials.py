"""Credentials for background work: a live task's or workflow run's MCP access bundle (plan 46 §4.6).

Async sub-agent tasks (plan 41) and workflow runs (plan 38) outlive the
request that started them, so their runner in the agents service asks for
the owner's bundle over the internal hop (``POST /v1/internal/credentials``,
internal caller + mTLS). The bridge answers only when it knows that task or
run as **live** and **owned by that user**; anything else is the same 404, so
the route cannot be used to learn whether an id exists.

* A task is live while its mirror row (``conversation_tasks``) is not
  settled. The mirror is written from the ``tasks:status`` Redis stream, so it
  can lag the task by a moment, both when it starts and when a message makes a
  finished one go on (plan 56). An unknown or settled task of that user is
  looked up again for up to ``MCP_CREDENTIALS_TASK_WAIT_SECONDS`` before the 404.
* A workflow run is live while ``workflow_runs.status`` is ``queued``,
  ``running`` or ``waiting``.

The answer is ``{"mcp_access", "providers", "endpoints", "options"}`` and is
never written anywhere: not to the task row, not to a log. ``mcp_access`` is
``null`` when MCP is off here. ``providers`` (plan 47 §3.7) holds the keys of
the owner's **active** providers that the run's models need: for a task, the
providers of every model slot of its root run's agent tree (the user's
overrides applied); for a workflow run, those of the LLM nodes of its
pinned version, or of its snapshot when it is a test. A provider that is not
active is simply left out — the task's own model call then fails the way a run's would. Never another user's key: the
task or run must be live and the caller's own before anything is opened.
``endpoints`` holds the owner's custom servers among those providers (plan 47
§3.12): base URL, ``egress: true`` and the facts of their offered models — the
same shape as the ``X-Provider-Endpoints`` header, read from the owner's rows;
``options`` the non-secret provider settings (Anthropic's workspace id), the
shape of ``X-Provider-Options``.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import TASK_SETTLED_STATUSES, ConversationTaskTable, MessageTable, WorkflowRunTable
from core.logging import get_logger, hash_identifier
from core.settings import settings
from engine.account.providers import delivery as provider_delivery
from engine.agents import model_availability
from engine.agents.catalog import get_agent_by_id
from engine.agents.mcp_access import build_bundle
from engine.automation.workflows import get_run_spec

logger = get_logger(__name__)

#: A workflow run's statuses while it can still call a tool.
WORKFLOW_LIVE_STATUSES = ("queued", "running", "waiting")
_TASK_POLL_SECONDS = 0.25


def _refused() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                         detail={"code": "not_found", "message": "No live run of that user has that id."})


async def _task_state(db: AsyncSession, user_id: str, task_id: str) -> str | None:
    """``live``, ``gone`` (someone else's), or None while the mirror has no row yet, or still has it settled."""
    row = (await db.execute(
        select(ConversationTaskTable.user_id, ConversationTaskTable.status)
        .where(ConversationTaskTable.task_id == task_id)
    )).first()
    if row is None:
        return None
    if row.user_id != user_id:
        return "gone"
    return "live" if row.status not in TASK_SETTLED_STATUSES else None


async def _task_is_live(db: AsyncSession, user_id: str, task_id: str) -> bool:
    deadline = time.monotonic() + settings.mcp.credentials_task_wait_seconds
    while True:
        state = await _task_state(db, user_id, task_id)
        if state is not None:
            return state == "live"
        if time.monotonic() >= deadline:
            return False
        await asyncio.sleep(_TASK_POLL_SECONDS)
        # Read the mirror afresh, not from this session's identity map.
        await db.rollback()


async def _workflow_run_is_live(db: AsyncSession, user_id: str, run_id: str) -> bool:
    row = (await db.execute(
        select(WorkflowRunTable.user_id, WorkflowRunTable.status).where(WorkflowRunTable.id == run_id)
    )).first()
    return row is not None and row.user_id == user_id and row.status in WORKFLOW_LIVE_STATUSES


async def _task_providers(db: AsyncSession, user_id: str, task_id: str) -> list[str]:
    """The providers a task's tree may call: every slot of its root run's agent, or its own model's."""
    row = (await db.execute(
        select(ConversationTaskTable.root_run_id, ConversationTaskTable.model)
        .where(ConversationTaskTable.task_id == task_id)
    )).first()
    if row is None:
        return []
    agent_id = (
        await db.scalar(select(MessageTable.agent_id).where(MessageTable.id == row.root_run_id))
        if row.root_run_id else None
    )
    agent = await get_agent_by_id(agent_id) if agent_id else None
    if agent is None or not getattr(agent, "slug", None):
        return model_availability.specs_providers([row.model])
    try:
        slots, overrides = await model_availability.slots_with_overrides(db, user_id, agent)
    except HTTPException:
        return model_availability.specs_providers([row.model])
    specs = model_availability.effective_specs(slots, overrides).values()
    return model_availability.specs_providers([*specs, row.model])


async def _workflow_providers(db: AsyncSession, user_id: str, run_id: str) -> list[str]:
    """The providers of the LLM nodes of the workflow a run runs: its pinned version, or its test snapshot."""
    row = (await db.execute(
        select(WorkflowRunTable.workflow_id, WorkflowRunTable.version_no, WorkflowRunTable.test_snapshot_id)
        .where(WorkflowRunTable.id == run_id)
    )).first()
    if row is None:
        return []
    try:
        spec = await get_run_spec(user_id, row.workflow_id, row.version_no, row.test_snapshot_id)
    except HTTPException:
        # Unknown needs → no keys (fail closed): the LLM node answers 428.
        return []
    return model_availability.specs_providers(model_availability.workflow_specs(spec))


async def background_credentials(
    db: AsyncSession, *, user_id: str, task_id: str | None, workflow_run_id: str | None
) -> dict[str, Any]:
    """``{"mcp_access", "providers", "endpoints", "options"}`` for a live background run of ``user_id``; 404 otherwise."""
    if task_id is not None:
        live = await _task_is_live(db, user_id, task_id)
        kind, run_ref = "task", task_id
    else:
        live = await _workflow_run_is_live(db, user_id, workflow_run_id or "")
        kind, run_ref = "workflow_run", workflow_run_id or ""
    if not live:
        logger.info("mcp_credentials_refused", "Refused background MCP credentials", kind=kind,
                    run_ref=hash_identifier(run_ref), user_ref=hash_identifier(user_id))
        raise _refused()
    bundle = await build_bundle(db, user_id, run_id=run_ref)
    needed = (
        await _task_providers(db, user_id, task_id) if task_id is not None
        else await _workflow_providers(db, user_id, run_ref)
    )
    keys = (await provider_delivery.all_active_credentials(user_id, run_id=run_ref, needed=needed) if needed
            else provider_delivery.ProviderKeys())
    logger.info("mcp_credentials_issued", "Issued background credentials", kind=kind,
                run_ref=hash_identifier(run_ref), servers=len(bundle.servers) if bundle else 0,
                providers=sorted(keys))
    return {"mcp_access": bundle.wire() if bundle is not None else None, "providers": dict(keys),
            "endpoints": keys.endpoints, "options": keys.options}


__all__ = ["WORKFLOW_LIVE_STATUSES", "background_credentials"]
