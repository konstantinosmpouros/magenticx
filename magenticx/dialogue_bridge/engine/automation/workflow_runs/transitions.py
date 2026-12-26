"""A workflow run's status writes: compare-and-set, then announce.

Every status write is a compare-and-set on the status the writer expects, so a
cancel or the watchdog — possibly on another replica — stops a leg at its next
write. A live run that ends ``succeeded`` or ``failed`` starts the workflows
waiting on it (plan 50 R9).
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import update

# Module object, not names: workflow_triggers starts runs through this package,
# so a ``from`` import in either direction would be circular.
import engine.automation.workflow_triggers as workflow_triggers
from core.database import SessionLocal, WorkflowRunTable
from core.logging import get_logger
from engine.automation.workflow_runs.state import (
    TAIL_END_STATUSES,
    TERMINAL_STATUSES,
    _now,
    _status_frame,
    workflow_event_log,
)
from engine.notifications.produce import notify_workflow_run

logger = get_logger(__name__)


async def _set_status(
    run_id: str,
    *,
    expected: tuple[str, ...],
    new_status: str,
    error: str | None = None,
) -> WorkflowRunTable | None:
    """Move a run to ``new_status`` only if it is in ``expected``; returns the
    updated row, or ``None`` when someone else already moved it."""
    now = _now()
    values: dict[str, Any] = {"status": new_status, "updated_at": now}
    if new_status in TERMINAL_STATUSES:
        values["finished_at"] = now
        values["error"] = error
    async with SessionLocal() as db:
        result = await db.execute(
            update(WorkflowRunTable)
            .where(WorkflowRunTable.id == run_id, WorkflowRunTable.status.in_(expected))
            .values(**values)
        )
        if not result.rowcount:
            await db.rollback()
            return None
        run = await db.get(WorkflowRunTable, run_id, populate_existing=True)
        await notify_workflow_run(db, run)
        await db.commit()
        return run


async def _announce(run: WorkflowRunTable) -> None:
    """Tell live viewers about a status change; expire the stream when the leg
    has closed. Best effort: the database is the record, Redis only fan-out."""
    try:
        await workflow_event_log.append(run.id, _status_frame(run))
        if run.status in TAIL_END_STATUSES:
            await workflow_event_log.mark_terminal(run.id)
    except Exception:
        logger.warning("workflow_run_publish_failed", "Could not publish a workflow run status",
                       run_id=run.id, exc_info=True)


async def _transition(
    run_id: str, *, expected: tuple[str, ...], new_status: str, error: str | None = None
) -> WorkflowRunTable | None:
    run = await _set_status(run_id, expected=expected, new_status=new_status, error=error)
    if run is not None:
        await _announce(run)
        logger.info("workflow_run_status", "Workflow run changed status",
                    run_id=run_id, status=new_status, workflow_id=run.workflow_id)
        if run.mode == "live" and new_status in workflow_triggers.FIRING_STATUSES:
            workflow_triggers.schedule_dependents(run.id)
    return run

