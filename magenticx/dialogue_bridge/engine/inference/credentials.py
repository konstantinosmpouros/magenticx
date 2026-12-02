"""Credentials for background work: a live task's or workflow run's MCP access bundle (plan 46 §4.6).

Async sub-agent tasks (plan 41) and workflow runs (plan 38) outlive the
request that started them, so their runner in the agents service asks for
the owner's bundle over the internal hop (``POST /v1/internal/credentials``,
internal caller + mTLS). The bridge answers only when it knows that task or
run as **live** and **owned by that user**; anything else is the same 404, so
the route cannot be used to learn whether an id exists.

* A task is live while its mirror row (``conversation_tasks``) is not
  settled. The mirror is written from the ``tasks:status`` Redis stream, so it
  can lag the task's first request by a moment: an unknown task id is looked
  up again for up to ``MCP_CREDENTIALS_TASK_WAIT_SECONDS`` before the 404.
* A workflow run is live while ``workflow_runs.status`` is ``queued``,
  ``running`` or ``waiting``.

The answer is ``{"mcp_access": {...}}`` (``null`` when MCP is off here) and is
never written anywhere: not to the task row, not to a log.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import TASK_SETTLED_STATUSES, ConversationTaskTable, WorkflowRunTable
from core.logging import get_logger, hash_identifier
from core.settings import settings
from engine.agents.mcp_access import build_bundle

logger = get_logger(__name__)

#: A workflow run's statuses while it can still call a tool.
WORKFLOW_LIVE_STATUSES = ("queued", "running", "waiting")
_TASK_POLL_SECONDS = 0.25


def _refused() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                         detail={"code": "not_found", "message": "No live run of that user has that id."})


async def _task_state(db: AsyncSession, user_id: str, task_id: str) -> str | None:
    """``live``, ``gone`` (settled or someone else's), or None while the mirror has no row yet."""
    row = (await db.execute(
        select(ConversationTaskTable.user_id, ConversationTaskTable.status)
        .where(ConversationTaskTable.task_id == task_id)
    )).first()
    if row is None:
        return None
    return "live" if row.user_id == user_id and row.status not in TASK_SETTLED_STATUSES else "gone"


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


async def background_credentials(
    db: AsyncSession, *, user_id: str, task_id: str | None, workflow_run_id: str | None
) -> dict[str, Any]:
    """``{"mcp_access": …}`` for a live background run of ``user_id``; 404 otherwise."""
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
    logger.info("mcp_credentials_issued", "Issued background MCP credentials", kind=kind,
                run_ref=hash_identifier(run_ref), servers=len(bundle.servers) if bundle else 0)
    return {"mcp_access": bundle.wire() if bundle is not None else None}


__all__ = ["WORKFLOW_LIVE_STATUSES", "background_credentials"]
