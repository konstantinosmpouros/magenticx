"""The scheduler's firing ledger (``schedule_fires``): one row per slot that came due.

Scheduled tasks and workflow schedules share it (``kind``). It turns the
scheduler's "claim, advance, commit, then fire" into a durable record with an
idempotency key, so a slot is fired at most once and a slot that was claimed
but never fired is noticed and fired again:

* **Claim** (:func:`insert_claimed_fire`): the scheduler inserts the row inside
  the transaction that locks the schedule (``FOR UPDATE SKIP LOCKED``) and
  advances its ``next_run_at`` — both commit, or neither does.
  ``UNIQUE (kind, schedule_id, scheduled_for)`` with ``ON CONFLICT DO NOTHING``
  means a slot that already has a row is never claimed again.
* **Fire** (:func:`execute_claim`): the row moves ``claimed → started`` by a
  compare-and-set on ``(status, attempts)`` before any side effect, so exactly
  one fire starts per row even when the sweeper of another container has
  re-issued it; the fire's outcome then closes it ``done`` or ``failed``.
* **Sweep** (:func:`sweep_stale_fires`): a claim still not started after
  ``SCHEDULER_FIRE_CLAIM_TIMEOUT_SECONDS`` (a drain cut short, a crash between
  claim and fire) is re-issued with ``attempts + 1`` and fired again, up to
  ``SCHEDULER_FIRE_MAX_ATTEMPTS``, then ``abandoned``. A fire that started but
  never finished is closed ``failed`` and never re-fired — it may already have
  had its effect.
* **Retention** (:func:`prune_old_fires`): finished rows are deleted after
  ``SCHEDULER_FIRE_RETENTION_DAYS`` (``done``) or
  ``SCHEDULER_FIRE_FAILURE_RETENTION_DAYS`` (``failed`` / ``abandoned``).

The module knows the two schedule tables only to count overdue schedules for
the scheduler's heartbeat (:func:`overdue_schedules`); firing itself stays in
``engine.automation.scheduled_tasks`` and ``engine.automation.workflow_schedules``.
Nothing here logs or stores user content — ids, counts and fixed messages only.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ScheduledTaskTable, ScheduleFireTable, SessionLocal, WorkflowScheduleTable
from core.logging import get_logger
from core.settings import settings
from engine.account.status import open_deletion_exists_for

logger = get_logger(__name__)

KIND_TASK = "task"
KIND_WORKFLOW = "workflow"

CLAIMED = "claimed"
STARTED = "started"
DONE = "done"
FAILED = "failed"
ABANDONED = "abandoned"

#: ``schedule_fires.error`` is a short, fixed explanation; longer is cut.
_ERROR_MAX_CHARS = 300
#: Rows one prune pass deletes per status group, so a backlog is worked off
#: across ticks instead of in one long transaction.
_PRUNE_BATCH = 1000

_ERROR_FIRE_EXCEPTION = "The scheduled run could not be started."
_ERROR_ABANDONED = "The fire never started; it was given up after its last attempt."
_ERROR_INTERRUPTED = "The fire was interrupted before it finished starting."
_ERROR_FROZEN = "The account is awaiting deletion; the fire was not started."


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def short_error(message: str | None) -> str | None:
    """Bound a fire's error message to what the ledger keeps."""
    if not message:
        return None
    return message if len(message) <= _ERROR_MAX_CHARS else message[: _ERROR_MAX_CHARS - 1] + "…"


@dataclass(frozen=True)
class FireClaim:
    """One fire handed to this process: the ledger row and the attempt it owns."""

    fire_id: str
    kind: str
    schedule_id: str
    attempt: int


@dataclass(frozen=True)
class FireOutcome:
    """How a fire ended, as the ledger records it (``done`` | ``failed``)."""

    status: str
    run_id: str | None = None
    error: str | None = None

    @classmethod
    def done(cls, run_id: str | None = None, note: str | None = None) -> FireOutcome:
        """The slot was handled: a run started (``run_id``), or it was skipped by policy (``note``)."""
        return cls(DONE, run_id, short_error(note))

    @classmethod
    def failed(cls, error: str) -> FireOutcome:
        """The fire could not start a run."""
        return cls(FAILED, None, short_error(error))


@dataclass
class FireCounts:
    """One tick's fire counts, as the ``scheduler_heartbeat`` event reports them."""

    claimed: int = 0
    fired: int = 0
    failed: int = 0
    recovered: int = 0

    def add(self, other: FireCounts) -> None:
        self.claimed += other.claimed
        self.fired += other.fired
        self.failed += other.failed
        self.recovered += other.recovered

    def record(self, outcome: FireOutcome | None) -> None:
        """Count one fire's outcome; ``None`` (not this process's to fire) counts nothing."""
        if outcome is None:
            return
        if outcome.status == DONE:
            self.fired += 1
        else:
            self.failed += 1


@dataclass
class Sweep:
    """What one sweep did: claims to fire again, claims given up, fires closed as failed.

    ``abandoned`` holds ``(kind, schedule_id, attempts)`` per row given up.
    """

    reclaimed: list[FireClaim] = field(default_factory=list)
    abandoned: list[tuple[str, str, int]] = field(default_factory=list)
    failed: int = 0


# ---------------------------------------------------------------------------
# Claim, start, finish
# ---------------------------------------------------------------------------
async def insert_claimed_fire(
    db: AsyncSession, *, kind: str, schedule_id: str, user_id: str, scheduled_for: datetime, now: datetime
) -> FireClaim | None:
    """Record a claimed slot inside the caller's claim transaction (no commit).

    ``ON CONFLICT DO NOTHING`` on the slot key: ``None`` means the slot already
    has a row — it was fired (or is being fired) — and must not fire again.
    """
    insert = postgres_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    statement = (
        insert(ScheduleFireTable)
        .values(
            kind=kind,
            schedule_id=schedule_id,
            user_id=user_id,
            scheduled_for=scheduled_for,
            status=CLAIMED,
            attempts=1,
            claimed_at=now,
        )
        .on_conflict_do_nothing(index_elements=["kind", "schedule_id", "scheduled_for"])
        .returning(ScheduleFireTable.id)
    )
    fire_id = (await db.execute(statement)).scalar_one_or_none()
    if fire_id is None:
        return None
    return FireClaim(fire_id=fire_id, kind=kind, schedule_id=schedule_id, attempt=1)


async def delete_schedule_fires(db: AsyncSession, kind: str, schedule_id: str) -> None:
    """Drop a deleted schedule's fire history (no commit — the caller's delete commits it).

    A claim still waiting goes with it, so its fire finds no row and never starts.
    """
    await db.execute(
        delete(ScheduleFireTable).where(ScheduleFireTable.kind == kind, ScheduleFireTable.schedule_id == schedule_id)
    )


async def mark_started(claim: FireClaim) -> bool:
    """Take the fire: ``claimed → started`` if this attempt still owns the row.

    False when the row is gone (its schedule was deleted), already started, or
    re-issued to another attempt by a sweeper — the caller must not fire.
    """
    async with SessionLocal() as db:
        result = await db.execute(
            update(ScheduleFireTable)
            .where(
                ScheduleFireTable.id == claim.fire_id,
                ScheduleFireTable.status == CLAIMED,
                ScheduleFireTable.attempts == claim.attempt,
            )
            .values(status=STARTED, started_at=_now())
        )
        await db.commit()
    return result.rowcount == 1


async def mark_finished(fire_id: str, outcome: FireOutcome) -> None:
    """Close a started fire with its outcome (a row that is gone is left alone)."""
    async with SessionLocal() as db:
        await db.execute(
            update(ScheduleFireTable)
            .where(ScheduleFireTable.id == fire_id, ScheduleFireTable.status == STARTED)
            .values(status=outcome.status, finished_at=_now(), run_id=outcome.run_id, error=outcome.error)
        )
        await db.commit()


async def execute_claim(claim: FireClaim, fire: Callable[[str], Awaitable[FireOutcome]]) -> FireOutcome | None:
    """Run one claimed fire through the ledger: start it, fire it, close it.

    Returns the outcome, or ``None`` when the claim is no longer this
    attempt's (see :func:`mark_started`). An exception from ``fire`` closes the
    row ``failed`` and is re-raised for the caller's own logging.
    """
    if not await mark_started(claim):
        return None
    try:
        outcome = await fire(claim.schedule_id)
    except Exception:
        try:
            await mark_finished(claim.fire_id, FireOutcome.failed(_ERROR_FIRE_EXCEPTION))
        except SQLAlchemyError:
            logger.error("schedule_fire_finish_failed", "Could not close a failed fire in the ledger",
                         kind=claim.kind, schedule_id=claim.schedule_id, exc_info=True)
        raise
    await mark_finished(claim.fire_id, outcome)
    return outcome


async def fail_fires_of_runs(db: AsyncSession, kind: str, run_ids: list[str], error: str) -> int:
    """Turn the fires that started these runs to ``failed`` (no commit).

    The watchdog's hook: a task run it cancels was a ``done`` fire until now.
    """
    if not run_ids:
        return 0
    result = await db.execute(
        update(ScheduleFireTable)
        .where(ScheduleFireTable.kind == kind, ScheduleFireTable.run_id.in_(run_ids), ScheduleFireTable.status == DONE)
        .values(status=FAILED, finished_at=_now(), error=short_error(error))
    )
    return result.rowcount or 0


# ---------------------------------------------------------------------------
# Sweeper and retention
# ---------------------------------------------------------------------------
async def sweep_stale_fires(limit: int) -> Sweep:
    """Re-issue claims that never started; give up the ones out of attempts.

    One transaction. Stale claims are locked ``FOR UPDATE SKIP LOCKED``, so
    two containers sweeping at once never re-issue the same row; each
    re-issued claim gets ``attempts + 1`` and a fresh ``claimed_at``, which is
    what makes the first attempt's late start lose its compare-and-set. A
    frozen account's stale claims (a deletion is pending) are closed
    ``failed`` rather than fired late, and a fire stuck in ``started`` past
    the run watchdog is closed ``failed`` — never re-fired, as it may already
    have had its effect. Logs only after the commit.
    """
    now = _now()
    cfg = settings.scheduler
    stale_before = now - timedelta(seconds=cfg.fire_claim_timeout_seconds)
    sweep = Sweep()
    async with SessionLocal() as db:
        frozen = await db.execute(
            update(ScheduleFireTable)
            .where(
                ScheduleFireTable.status == CLAIMED,
                ScheduleFireTable.claimed_at < stale_before,
                open_deletion_exists_for(ScheduleFireTable.user_id),
            )
            .values(status=FAILED, finished_at=now, error=_ERROR_FROZEN)
        )
        rows = list(
            (
                await db.execute(
                    select(ScheduleFireTable)
                    .where(
                        ScheduleFireTable.status == CLAIMED,
                        ScheduleFireTable.claimed_at < stale_before,
                    )
                    .order_by(ScheduleFireTable.claimed_at.asc())
                    .limit(limit)
                    .with_for_update(skip_locked=True)
                )
            ).scalars()
        )
        for row in rows:
            if row.attempts >= cfg.fire_max_attempts:
                row.status = ABANDONED
                row.finished_at = now
                row.error = _ERROR_ABANDONED
                sweep.abandoned.append((row.kind, row.schedule_id, row.attempts))
                continue
            row.attempts += 1
            row.claimed_at = now
            sweep.reclaimed.append(
                FireClaim(fire_id=row.id, kind=row.kind, schedule_id=row.schedule_id, attempt=row.attempts)
            )
        interrupted = await db.execute(
            update(ScheduleFireTable)
            .where(
                ScheduleFireTable.status == STARTED,
                ScheduleFireTable.started_at < now - timedelta(seconds=cfg.run_timeout_seconds),
            )
            .values(status=FAILED, finished_at=now, error=_ERROR_INTERRUPTED)
        )
        await db.commit()
    sweep.failed = (frozen.rowcount or 0) + (interrupted.rowcount or 0)
    for claim in sweep.reclaimed:
        logger.warning("schedule_fire_recovered", "Re-firing a claimed schedule slot that never started",
                       kind=claim.kind, schedule_id=claim.schedule_id, attempt=claim.attempt)
    for kind, schedule_id, attempts in sweep.abandoned:
        logger.error("schedule_fire_abandoned", "Gave up a claimed schedule slot that never started",
                     kind=kind, schedule_id=schedule_id, attempts=attempts)
    if interrupted.rowcount:
        logger.warning("schedule_fire_interrupted", "Closed fires that started but never finished",
                       count=interrupted.rowcount)
    return sweep


async def prune_old_fires() -> int:
    """Delete finished fires past their retention; returns how many went.

    Bounded per pass (``_PRUNE_BATCH`` per status group), on the
    ``(status, claimed_at)`` index the sweeper also uses.
    """
    now = _now()
    cfg = settings.scheduler
    removed = 0
    async with SessionLocal() as db:
        for statuses, days in (((DONE,), cfg.fire_retention_days),
                               ((FAILED, ABANDONED), cfg.fire_failure_retention_days)):
            batch = (
                select(ScheduleFireTable.id)
                .where(ScheduleFireTable.status.in_(statuses), ScheduleFireTable.claimed_at < now - timedelta(days=days))
                .limit(_PRUNE_BATCH)
            )
            result = await db.execute(delete(ScheduleFireTable).where(ScheduleFireTable.id.in_(batch.scalar_subquery())))
            removed += result.rowcount or 0
        await db.commit()
    return removed


# ---------------------------------------------------------------------------
# Heartbeat
# ---------------------------------------------------------------------------
async def overdue_schedules(db: AsyncSession, now: datetime, overdue_before: datetime) -> tuple[int, int]:
    """Active schedules (tasks + workflows) due before ``overdue_before``.

    Returns ``(count, oldest_overdue_seconds)`` — the seconds are measured from
    ``now`` to the oldest such ``next_run_at``, 0 when there is none. A frozen
    account's schedules are left out: the scheduler skips them on purpose.
    """
    count = 0
    oldest: datetime | None = None
    for table in (ScheduledTaskTable, WorkflowScheduleTable):
        found, earliest = (
            await db.execute(
                select(func.count(), func.min(table.next_run_at)).where(
                    table.status == "active",
                    table.next_run_at.is_not(None),
                    table.next_run_at < overdue_before,
                    ~open_deletion_exists_for(table.user_id),
                )
            )
        ).one()
        count += found or 0
        if earliest is not None and (oldest is None or earliest < oldest):
            oldest = earliest
    oldest_seconds = max(int((now - oldest).total_seconds()), 0) if oldest is not None else 0
    return count, oldest_seconds


__all__ = [
    "ABANDONED",
    "CLAIMED",
    "DONE",
    "FAILED",
    "KIND_TASK",
    "KIND_WORKFLOW",
    "STARTED",
    "FireClaim",
    "FireCounts",
    "FireOutcome",
    "Sweep",
    "delete_schedule_fires",
    "execute_claim",
    "fail_fires_of_runs",
    "insert_claimed_fire",
    "mark_finished",
    "mark_started",
    "overdue_schedules",
    "prune_old_fires",
    "short_error",
    "sweep_stale_fires",
]
