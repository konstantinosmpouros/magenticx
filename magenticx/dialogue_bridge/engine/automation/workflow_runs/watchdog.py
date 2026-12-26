"""The workflow-run watchdog and the startup cleanup.

The watchdog fails a leg that has persisted nothing for
``WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS`` and expires a ``waiting`` run
after ``WORKFLOW_APPROVAL_TTL_HOURS``; at startup, every run whose leg was
streaming when the process died is failed.
"""
from __future__ import annotations

import asyncio
import contextlib
from datetime import timedelta

from sqlalchemy import select

from core.database import SessionLocal, WorkflowRunTable
from core.logging import get_logger
from core.settings import settings

# Module object: transitions imports workflow_triggers, which imports this
# package's modules back (see transitions).
from engine.automation.workflow_runs import transitions as run_transitions
from engine.automation.workflow_runs.manager import workflow_run_manager
from engine.automation.workflow_runs.state import ACTIVE_STATUSES, _now
from engine.notifications.produce import notify_workflow_run

logger = get_logger(__name__)


async def reap_workflow_runs() -> int:
    """Fail stalled legs and expired approvals. Returns how many runs it ended."""
    cfg = settings.workflows
    now = _now()
    stalled_before = now - timedelta(seconds=cfg.stream_idle_timeout_seconds)
    expired_before = now - timedelta(hours=cfg.approval_ttl_hours)
    async with SessionLocal() as db:
        stalled = list(
            (
                await db.execute(
                    select(WorkflowRunTable.id).where(
                        WorkflowRunTable.status.in_(ACTIVE_STATUSES), WorkflowRunTable.updated_at < stalled_before
                    )
                )
            ).scalars()
        )
        expired = list(
            (
                await db.execute(
                    select(WorkflowRunTable.id).where(
                        WorkflowRunTable.status == "waiting", WorkflowRunTable.updated_at < expired_before
                    )
                )
            ).scalars()
        )
    ended = 0
    for run_id in stalled:
        if await run_transitions._transition(run_id, expected=ACTIVE_STATUSES, new_status="failed",
                             error="The workflow stopped responding."):
            workflow_run_manager.request_cancel(run_id)
            ended += 1
    for run_id in expired:
        if await run_transitions._transition(run_id, expected=("waiting",), new_status="failed",
                             error="The approval expired before anyone answered it."):
            ended += 1
    return ended


async def run_workflow_watchdog(stop_event: asyncio.Event) -> None:
    """Background loop (FastAPI lifespan): :func:`reap_workflow_runs` every
    ``WORKFLOW_RUN_WATCHDOG_INTERVAL_SECONDS`` until ``stop_event`` is set."""
    interval = settings.workflows.watchdog_interval_seconds
    while not stop_event.is_set():
        try:
            reaped = await reap_workflow_runs()
            if reaped:
                logger.info("workflow_runs_reaped", "Workflow watchdog ended runs", count=reaped)
        except Exception:
            # A dead watchdog leaves stuck runs holding their slots: log, keep going.
            logger.error("workflow_watchdog_failed", "Workflow watchdog pass failed", exc_info=True)
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(stop_event.wait(), timeout=interval)


async def cleanup_orphaned_workflow_runs() -> None:
    """On startup, fail every run whose leg was streaming when the process died.

    ``waiting`` runs are left alone: the agents stream had already ended and
    the engine's checkpoint holds the state, so they resume after a restart.
    """
    now = _now()
    async with SessionLocal() as db:
        interrupted = await db.scalars(select(WorkflowRunTable).where(WorkflowRunTable.status.in_(ACTIVE_STATUSES)))
        for run in interrupted.all():
            run.status = "failed"
            run.error = "The run was interrupted by a service restart."
            run.finished_at = run.updated_at = now
            await notify_workflow_run(db, run)
        await db.commit()

