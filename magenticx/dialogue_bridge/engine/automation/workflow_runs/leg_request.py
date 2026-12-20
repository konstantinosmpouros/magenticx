"""The agents service's ``WorkflowRunRequest`` for one leg of a run.

Every leg sends the run's identity, inputs and trigger; a test run adds its
snapshot and step range, and its first leg the fork it continues or the
upstream runs whose outputs feed the step it enters at.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import WorkflowRunTable
from engine.automation.workflow_runs.queries import _upstream_thread_ids


def _test_run_conflict(code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail={"code": code, "message": message})


def _fork_source_fields(source: WorkflowRunTable) -> dict[str, Any]:
    """The engine's fork fields for "Run from here" off ``source``: its thread
    and the spec it ran (a published version, or a test snapshot)."""
    if source.mode == "test" and source.test_snapshot_id:
        return {"fork_from_thread_id": source.thread_id, "fork_from_snapshot_id": source.test_snapshot_id}
    if source.mode == "live" and source.version_no is not None:
        return {"fork_from_thread_id": source.thread_id, "fork_from_version_no": source.version_no}
    raise _test_run_conflict("run_not_forkable", "That run can't be continued from a step. Run the whole test instead.")

async def _first_leg_test_fields(
    db: AsyncSession, run: WorkflowRunTable, source: WorkflowRunTable | None
) -> dict[str, Any]:
    """What only a test run's **first** leg sends: the fork of ``source``, or —
    entered at a step without a fork — the runs whose outputs feed it."""
    if source is not None:
        return _fork_source_fields(source)
    if run.start_at is not None:
        return {"upstream_thread_ids": await _upstream_thread_ids(db, run.user_id, run.workflow_id)}
    return {}


def _test_leg_fields(run: WorkflowRunTable) -> dict[str, Any]:
    """What every leg of a test run sends (a resume compiles the same graph)."""
    return {"mode": "test", "snapshot_id": run.test_snapshot_id, "start_at": run.start_at, "stop_at": run.stop_at}


def _run_request_body(run: WorkflowRunTable, resume: dict[str, Any] | None) -> dict[str, Any]:
    """The agents service's ``WorkflowRunRequest`` for one leg of ``run``."""
    body: dict[str, Any] = {
        "run_id": run.id,
        "thread_id": run.thread_id,
        "owner_user_id": run.user_id,
        "workflow_id": run.workflow_id,
        "version_no": run.version_no,
        "inputs": run.inputs or {},
        "resume": resume,
        # How and when the run was started; the trigger node reports
        # both (a resume re-runs no trigger, so they are inert there).
        "trigger_kind": run.trigger_kind,
        "fired_at": run.created_at.isoformat(),
    }
    if run.mode == "test":
        body.update(_test_leg_fields(run))
    return body

