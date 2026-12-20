"""Reads and housekeeping of ``workflow_runs`` and ``workflow_run_events``, scoped to the owner.

The run list (keyset-paged), each workflow's ``lastRun``, a run's detail, the
caps a start checks, the threads and snapshots a test run needs, and pruning.
"""
from __future__ import annotations

import base64
import binascii
import json
from datetime import datetime

from fastapi import HTTPException, status
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from core.database import WorkflowRunEventTable, WorkflowRunTable
from core.settings import settings
from engine.automation.workflow_runs.state import (
    ACTIVE_STATUSES,
    DETAIL_EVENT_PAGE,
    LIVE_STATUSES,
    TERMINAL_STATUSES,
    run_out,
)
from schema import (
    WorkflowLastRunOut,
    WorkflowOut,
    WorkflowRunDetail,
    WorkflowRunEventOut,
    WorkflowRunMode,
    WorkflowRunPage,
)


async def get_run_for_user(db: AsyncSession, user_id: str, run_id: str) -> WorkflowRunTable | None:
    """A run of this user's, or ``None`` — someone else's run is a 404 to the router."""
    return (
        await db.execute(
            select(WorkflowRunTable).where(WorkflowRunTable.id == run_id, WorkflowRunTable.user_id == user_id)
        )
    ).scalar_one_or_none()


def _encode_cursor(run: WorkflowRunTable) -> str:
    raw = json.dumps([run.created_at.isoformat(), run.id]).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str) -> tuple[datetime, str]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        created, run_id = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        return datetime.fromisoformat(created), str(run_id)
    except (ValueError, TypeError, binascii.Error, UnicodeError) as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid cursor.") from exc


async def list_runs(
    db: AsyncSession, user_id: str, workflow_id: str, cursor: str | None, mode: WorkflowRunMode | None = None
) -> WorkflowRunPage:
    """One workflow's runs, newest first, keyset-paged on ``(created_at, id)``;
    ``mode`` keeps only live or only test runs (``None``: both).

    A keyset rather than an offset: a page never shifts when new runs start
    while the user scrolls.
    """
    size = settings.workflows.runs_page_size
    query = select(WorkflowRunTable).where(
        WorkflowRunTable.user_id == user_id, WorkflowRunTable.workflow_id == workflow_id
    )
    if mode is not None:
        query = query.where(WorkflowRunTable.mode == mode)
    if cursor:
        created, after_id = _decode_cursor(cursor)
        query = query.where(
            or_(
                WorkflowRunTable.created_at < created,
                and_(WorkflowRunTable.created_at == created, WorkflowRunTable.id < after_id),
            )
        )
    rows = list(
        (
            await db.execute(
                query.order_by(WorkflowRunTable.created_at.desc(), WorkflowRunTable.id.desc()).limit(size + 1)
            )
        ).scalars()
    )
    more = len(rows) > size
    rows = rows[:size]
    return WorkflowRunPage(
        items=[run_out(r) for r in rows],
        nextCursor=_encode_cursor(rows[-1]) if more and rows else None,
    )


def latest_runs_query(user_id: str, workflow_ids: list[str]) -> Select:
    """The newest **live** run of each of these workflows, any trigger — one
    statement. Test runs (plan 50 R7) are the builder's and never count.

    A window function, not ``DISTINCT ON``: it means the same on Postgres and
    on the suite's SQLite. "Newest" is the run list's order, ``(created_at,
    id)`` descending (``started_at`` is written equal to ``created_at`` and
    never moves), so ``ix_workflow_runs_user_workflow_created`` serves both the
    filter and the partition order, and the row agrees with the first item of
    the workflow's run list. Only the columns the row needs are read — never
    ``inputs``. Each workflow holds at most ``WORKFLOW_MAX_RUNS_PER_WORKFLOW``
    runs (pruned at start), so the scan is bounded by the ids asked for.
    """
    newest_first = func.row_number().over(
        partition_by=WorkflowRunTable.workflow_id,
        order_by=(WorkflowRunTable.created_at.desc(), WorkflowRunTable.id.desc()),
    )
    ranked = (
        select(
            WorkflowRunTable.id,
            WorkflowRunTable.workflow_id,
            WorkflowRunTable.status,
            WorkflowRunTable.started_at,
            WorkflowRunTable.finished_at,
            WorkflowRunTable.trigger_kind,
            newest_first.label("rank"),
        )
        .where(
            WorkflowRunTable.user_id == user_id,
            WorkflowRunTable.workflow_id.in_(workflow_ids),
            WorkflowRunTable.mode == "live",
        )
        .subquery("ranked_runs")
    )
    return select(ranked).where(ranked.c.rank == 1)


async def attach_last_runs(db: AsyncSession, user_id: str, workflows: list[WorkflowOut]) -> list[WorkflowOut]:
    """Set each workflow's ``lastRun`` — its newest live run of any trigger,
    ``None`` when it has never run live — with one query for the whole list
    (no N+1)."""
    if not workflows:
        return []
    rows = (await db.execute(latest_runs_query(user_id, [w.id for w in workflows]))).mappings().all()
    found = {row["workflow_id"]: WorkflowLastRunOut.model_validate(dict(row)) for row in rows}
    return [w.model_copy(update={"lastRun": found.get(w.id)}) for w in workflows]


async def _events_after(db: AsyncSession, run_id: str, after_seq: int, limit: int) -> list[WorkflowRunEventTable]:
    return list(
        (
            await db.execute(
                select(WorkflowRunEventTable)
                .where(WorkflowRunEventTable.run_id == run_id, WorkflowRunEventTable.seq > after_seq)
                .order_by(WorkflowRunEventTable.seq)
                .limit(limit)
            )
        ).scalars()
    )


async def get_run_detail(db: AsyncSession, run: WorkflowRunTable, after_seq: int = 0) -> WorkflowRunDetail:
    """The run, its inputs and its events after ``after_seq`` (one bounded page)."""
    events = await _events_after(db, run.id, after_seq, DETAIL_EVENT_PAGE + 1)
    return WorkflowRunDetail(
        run=run_out(run),
        inputs=run.inputs or {},
        events=[WorkflowRunEventOut.model_validate(e) for e in events[:DETAIL_EVENT_PAGE]],
        hasMoreEvents=len(events) > DETAIL_EVENT_PAGE,
    )

async def _count_active(db: AsyncSession, user_id: str) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(WorkflowRunTable)
            .where(WorkflowRunTable.user_id == user_id, WorkflowRunTable.status.in_(ACTIVE_STATUSES))
        )
    ).scalar_one()


async def _check_active_cap(db: AsyncSession, user_id: str) -> None:
    if await _count_active(db, user_id) >= settings.workflows.max_active_runs_per_user:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many workflow runs in progress. Wait for one to finish.",
        )


#: Most finished runs whose outputs may feed a test run entered at a step.
MAX_UPSTREAM_RUNS = 20
#: Most snapshot ids sent as "still referenced" (the agents service's bound).
MAX_KEEP_SNAPSHOTS = 2000


async def _has_run_in_flight(db: AsyncSession, user_id: str, workflow_id: str, mode: WorkflowRunMode) -> bool:
    """Whether the workflow holds a queued / running / waiting run of this mode."""
    return (
        await db.execute(
            select(WorkflowRunTable.id).where(
                WorkflowRunTable.user_id == user_id,
                WorkflowRunTable.workflow_id == workflow_id,
                WorkflowRunTable.mode == mode,
                WorkflowRunTable.status.in_(LIVE_STATUSES),
            ).limit(1)
        )
    ).first() is not None

async def _upstream_thread_ids(db: AsyncSession, user_id: str, workflow_id: str) -> list[str]:
    """The threads of the workflow's newest finished runs (any mode), newest
    first: where a run entered at a step finds its upstream steps' outputs."""
    rows = await db.execute(
        select(WorkflowRunTable.thread_id)
        .where(
            WorkflowRunTable.user_id == user_id,
            WorkflowRunTable.workflow_id == workflow_id,
            WorkflowRunTable.status.in_(TERMINAL_STATUSES),
        )
        .order_by(WorkflowRunTable.created_at.desc(), WorkflowRunTable.id.desc())
        .limit(MAX_UPSTREAM_RUNS)
    )
    return list(rows.scalars())


async def _kept_snapshot_ids(db: AsyncSession, user_id: str, workflow_id: str) -> list[str]:
    """The test snapshots the workflow's remaining runs still reference — what
    the agents service must not prune. Runs are capped per workflow and mode,
    so this is bounded too."""
    rows = await db.execute(
        select(WorkflowRunTable.test_snapshot_id)
        .where(
            WorkflowRunTable.user_id == user_id,
            WorkflowRunTable.workflow_id == workflow_id,
            WorkflowRunTable.test_snapshot_id.is_not(None),
        )
        .distinct()
        .limit(MAX_KEEP_SNAPSHOTS)
    )
    return [str(value) for value in rows.scalars()]

async def _delete_runs(db: AsyncSession, run_ids: list[str]) -> int:
    """Delete runs and their events — events first, explicitly, rather than
    relying on the database enforcing ``ON DELETE CASCADE``."""
    if not run_ids:
        return 0
    await db.execute(delete(WorkflowRunEventTable).where(WorkflowRunEventTable.run_id.in_(run_ids)))
    result = await db.execute(delete(WorkflowRunTable).where(WorkflowRunTable.id.in_(run_ids)))
    return result.rowcount or 0


async def _prune_old_runs(db: AsyncSession, user_id: str, workflow_id: str, mode: WorkflowRunMode) -> None:
    """Keep the newest ``WORKFLOW_MAX_RUNS_PER_WORKFLOW`` runs of this mode (the
    one in flight counts); a run in flight is never pruned. Per mode, so a
    burst of test runs never pushes live history out (and the reverse)."""
    beyond = (
        await db.execute(
            select(WorkflowRunTable.id, WorkflowRunTable.status)
            .where(
                WorkflowRunTable.user_id == user_id,
                WorkflowRunTable.workflow_id == workflow_id,
                WorkflowRunTable.mode == mode,
            )
            .order_by(WorkflowRunTable.created_at.desc(), WorkflowRunTable.id.desc())
            .offset(settings.workflows.max_runs_per_workflow)
        )
    ).all()
    old = [run_id for run_id, run_status in beyond if run_status not in LIVE_STATUSES]
    if old:
        await _delete_runs(db, old)
        await db.commit()

