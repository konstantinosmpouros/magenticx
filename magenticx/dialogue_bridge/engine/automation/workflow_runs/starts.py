"""Starting, resuming, cancelling and deleting workflow runs.

A start checks the workflow upstream first (ownership, live version or a test
snapshot), then its providers and the caps, and inserts the run ``queued``;
the caller launches the leg. The unique partial index keeps one run in flight
per workflow and mode.
"""
from __future__ import annotations

from typing import Any
from uuid import uuid4

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import WorkflowRunTable
from core.logging import get_logger
from engine.account.providers import access as provider_access
from engine.agents import model_availability
from engine.automation.workflow_agents import resolve_agent_steps

# Module object, not names: the manager imports workflow_triggers, which starts
# runs through this module, so a ``from`` import here would be circular.
from engine.automation.workflow_runs import manager as run_manager

# Module object: transitions imports workflow_triggers, which imports this
# package's modules back (see transitions).
from engine.automation.workflow_runs import transitions as run_transitions
from engine.automation.workflow_runs.leg_request import (
    _first_leg_test_fields,
    _run_request_body,
    _test_run_conflict,
)
from engine.automation.workflow_runs.queries import (
    _check_active_cap,
    _delete_runs,
    _has_run_in_flight,
    _kept_snapshot_ids,
    _prune_old_runs,
    get_run_for_user,
)
from engine.automation.workflow_runs.state import LIVE_STATUSES, TERMINAL_STATUSES, _now
from engine.automation.workflows import (
    check_run_request,
    create_test_snapshot,
    get_workflow,
)
from engine.notifications.produce import no_longer_waiting
from schema import (
    WorkflowOut,
    WorkflowTriggerKind,
)

logger = get_logger(__name__)


_LIVE_RUN_DETAIL = "This workflow already has a run in progress."
#: 409 body of a test run asked while another test run of the workflow is in flight.
TEST_RUN_IN_PROGRESS_DETAIL = {
    "code": "test_run_in_progress",
    "message": "A test run of this workflow is still going. Wait for it to finish or cancel it.",
}

#: 409 body of a run asked of a workflow that was never published.
NOT_LIVE_DETAIL = {"code": "not_live", "message": "This workflow isn't published yet. Publish it to run it."}


async def start_workflow_run(
    db: AsyncSession,
    user_id: str,
    workflow_id: str,
    inputs: dict[str, Any],
    *,
    trigger_kind: WorkflowTriggerKind = "manual",
    workflow: WorkflowOut | None = None,
    triggered_by_run_id: str | None = None,
) -> WorkflowRunTable:
    """Create a ``queued`` run of one of the user's workflows; the caller launches it.

    The upstream read comes first — before this session touches the database —
    so no connection is held while waiting on the agents service. It proves the
    workflow is the user's (404 otherwise) and pins the **live** version the
    run will execute (plan 50: never the draft; 409 ``not_live`` before the
    first Publish), so the stored ``version_no`` is exactly what ran. A caller that
    has just read the workflow itself (the scheduler) passes it as
    ``workflow`` instead of reading it twice.

    ``trigger_kind`` is ``manual`` ("Run now"), ``schedule`` (a scheduler
    fire, which passes no ``inputs``: the engine fills the spec's defaults) or
    ``workflow`` (another workflow's run ``triggered_by_run_id`` finished; the
    unique ``(workflow_id, triggered_by_run_id)`` index answers a second fire
    of the same source run with 409); the engine is told, and its trigger node
    reports it.
    """
    if workflow is None:
        workflow = await get_workflow(user_id, workflow_id)
    if workflow.liveVersionNo is None:
        # Plan 50: a draft never runs; the UI offers a test run instead (R7).
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=NOT_LIVE_DETAIL)

    # Plan 47: every LLM node's and agent step's provider must be active —
    # refused before the run row exists (409 provider_inactive /
    # provider_key_invalid, 428).
    await _require_spec_providers(db, user_id, workflow.spec)

    await _check_active_cap(db, user_id)
    if await _has_run_in_flight(db, user_id, workflow_id, "live"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_LIVE_RUN_DETAIL)

    now = _now()
    run = WorkflowRunTable(
        id=str(uuid4()),
        user_id=user_id,
        workflow_id=workflow_id,
        workflow_name=workflow.name,
        version_no=workflow.liveVersionNo,
        trigger_kind=trigger_kind,
        triggered_by_run_id=triggered_by_run_id,
        notify=workflow.notify.mode != "never",
        status="queued",
        inputs=inputs,
        thread_id=str(uuid4()),
        event_count=0,
        started_at=now,
        created_at=now,
        updated_at=now,
    )
    db.add(run)
    try:
        await db.commit()
    except IntegrityError as exc:
        # A racing start won the unique partial index.
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=_LIVE_RUN_DETAIL) from exc
    await db.refresh(run)

    try:
        await _prune_old_runs(db, user_id, workflow_id, "live")
    except SQLAlchemyError:
        # Housekeeping only: the next start prunes again.
        await db.rollback()
        logger.warning("workflow_run_prune_failed", "Could not prune old workflow runs",
                       workflow_id=workflow_id, exc_info=True)
    logger.info("workflow_run_created", "Workflow run created", run_id=run.id, workflow_id=workflow_id,
                version_no=run.version_no, trigger_kind=trigger_kind)
    return run


async def _require_spec_providers(db: AsyncSession, user_id: str, spec: dict[str, Any] | None) -> bool:
    """Refuse (409 / 428) unless every provider the spec's LLM nodes and agent
    steps need is active; ``True`` when something was checked."""
    agents = await resolve_agent_steps(db, user_id, spec)
    needed = model_availability.specs_providers([*model_availability.workflow_specs(spec), *agents.specs])
    if not needed:
        return False
    try:
        await provider_access.require_active(db, user_id, needed)
    except provider_access.ProviderAccessError as exc:
        raise exc.to_http() from exc
    return True

async def start_workflow_test_run(
    db: AsyncSession,
    user_id: str,
    workflow_id: str,
    inputs: dict[str, Any],
    *,
    start_at: str | None = None,
    stop_at: str | None = None,
    fork_from_run_id: str | None = None,
    spec: dict[str, Any] | None = None,
    first_leg: dict[str, Any] | None = None,
) -> WorkflowRunTable:
    """Create a ``queued`` **test** run of the current draft; the caller launches it.

    An agent tests the workflow as it has built it so far: its ``spec`` instead
    of the stored draft, and its own ``first_leg`` (what feeds the step) instead of
    the workflow's newest runs. The launch must be given the same ``first_leg``.

    1. Database reads first (the run "Run from here" forks — the user's, of
       this workflow, finished — the caps, the snapshots still referenced),
       then the connection goes back to the pool before any upstream call.
    2. The agents service snapshots the draft (404 not the user's; 422
       ``draft_invalid``), the snapshot's LLM providers are checked (plan 47),
       and the engine dry-runs the exact request (409 ``missing_upstream`` /
       ``upstream_changed`` / ``step_not_reached`` …, forwarded with their
       ``nodeIds``) — so a refusal is this request's answer, never a failed run.
    3. The row is inserted (``mode='test'``, ``version_no`` null, trigger
       ``manual``); the unique index keeps one test run in flight per
       workflow (409 ``test_run_in_progress``). Old test runs are pruned.
    """
    source: WorkflowRunTable | None = None
    if fork_from_run_id is not None:
        source = await get_run_for_user(db, user_id, fork_from_run_id)
        if source is None or source.workflow_id != workflow_id:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workflow run not found.")
        if source.status not in TERMINAL_STATUSES:
            raise _test_run_conflict(
                "run_not_finished", "That run hasn't finished yet. Wait for it, then run from a step."
            )
    await _check_active_cap(db, user_id)
    if await _has_run_in_flight(db, user_id, workflow_id, "test"):
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=TEST_RUN_IN_PROGRESS_DETAIL)
    keep_ids = await _kept_snapshot_ids(db, user_id, workflow_id)

    now = _now()
    run = WorkflowRunTable(
        id=str(uuid4()),
        user_id=user_id,
        workflow_id=workflow_id,
        trigger_kind="manual",
        mode="test",
        start_at=start_at,
        stop_at=stop_at,
        forked_from_run_id=source.id if source is not None else None,
        status="queued",
        inputs=inputs,
        thread_id=str(uuid4()),
        event_count=0,
        started_at=now,
        created_at=now,
        updated_at=now,
    )
    if first_leg is None:
        first_leg = await _first_leg_test_fields(db, run, source)
    # Give the connection back: nothing is held while the agents service works.
    await db.commit()

    snapshot = await create_test_snapshot(user_id, workflow_id, keep_ids, spec=spec)
    run.test_snapshot_id = snapshot.id
    run.workflow_name = str(snapshot.spec.get("name") or "Untitled workflow")[:200]
    if await _require_spec_providers(db, user_id, snapshot.spec):
        await db.commit()
    await check_run_request({**_run_request_body(run, None), **first_leg})

    await _check_active_cap(db, user_id)
    db.add(run)
    try:
        await db.commit()
    except IntegrityError as exc:
        # A racing test run won the unique partial index.
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=TEST_RUN_IN_PROGRESS_DETAIL) from exc
    await db.refresh(run)

    try:
        await _prune_old_runs(db, user_id, workflow_id, "test")
    except SQLAlchemyError:
        # Housekeeping only: the next start prunes again.
        await db.rollback()
        logger.warning("workflow_run_prune_failed", "Could not prune old workflow runs",
                       workflow_id=workflow_id, exc_info=True)
    logger.info("workflow_test_run_created", "Workflow test run created", run_id=run.id, workflow_id=workflow_id,
                snapshot_id=run.test_snapshot_id, start_at=start_at, stop_at=stop_at,
                forked=source is not None)
    return run

async def resume_workflow_run(
    db: AsyncSession, run: WorkflowRunTable, decision: str, comment: str | None
) -> WorkflowRunTable:
    """Answer the approval a ``waiting`` run is paused on; the caller launches the leg.

    Compare-and-set ``waiting`` → ``running``: a second answer (or an answer
    racing the TTL expiry or a cancel) finds the run no longer waiting → 409.
    """
    await _check_active_cap(db, run.user_id)
    result = await db.execute(
        update(WorkflowRunTable)
        .where(WorkflowRunTable.id == run.id, WorkflowRunTable.status == "waiting")
        .values(status="running", updated_at=_now())
    )
    if not result.rowcount:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="This run is not waiting for an approval.")
    await no_longer_waiting(db, "workflow", run.id)
    await db.commit()
    await db.refresh(run)
    logger.info("workflow_run_resumed", "Workflow run resumed", run_id=run.id, decision=decision,
                has_comment=comment is not None)
    return run


async def cancel_workflow_run(run: WorkflowRunTable) -> WorkflowRunTable:
    """Cancel a live run. The status is written first (compare-and-set), so a
    leg on any replica stops at its next write; a leg on this process is also
    woken at once. A run already finished is returned as it is."""
    updated = await run_transitions._transition(run.id, expected=LIVE_STATUSES, new_status="cancelled",
                                error="Cancelled by the user.")
    run_manager.workflow_run_manager.request_cancel(run.id)
    return updated or run


async def delete_runs_for_workflow(db: AsyncSession, user_id: str, workflow_id: str) -> int:
    """A deleted workflow's history goes with it: cancel what is live, delete the rest."""
    ids = list(
        (
            await db.execute(
                select(WorkflowRunTable.id).where(
                    WorkflowRunTable.user_id == user_id, WorkflowRunTable.workflow_id == workflow_id
                )
            )
        ).scalars()
    )
    for run_id in ids:
        run_manager.workflow_run_manager.request_cancel(run_id)
    # One that waits for an approval has no leg that would end it.
    await no_longer_waiting(db, "workflow", *ids)
    removed = await _delete_runs(db, ids)
    await db.commit()
    return removed

