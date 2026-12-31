"""The scheduler's firing ledger (``schedule_fires``), its sweeper, the drain and the heartbeat.

Real schema on SQLite. ``FOR UPDATE SKIP LOCKED`` is a no-op there, so the
cross-process locking itself is not what these pin; what they pin is the
ledger's own guarantees, which hold on any backend:

* the unique slot key stops a second claim of the same slot;
* a claim and its ledger row commit together, and a failed claim leaves neither;
* the sweeper re-issues a claim that never started (the first attempt then
  loses its start), and abandons it after the last attempt — with the
  ``schedule_fire_recovered`` / ``schedule_fire_abandoned`` events;
* ``Scheduler.stop()`` drains the claimed fires instead of dropping them, and
  a drain cut short leaves the rest ``claimed`` for the sweeper;
* the ``scheduler_heartbeat`` fields;
* retention, schedule deletion, account purge and export.

Workflow schedules' side of the ledger is pinned in ``test_workflow_schedules.py``.
"""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

import engine.account.deletion as account_deletion
import engine.automation.schedule_fires as schedule_fires
import engine.automation.scheduled_tasks as scheduled_tasks
import engine.automation.workflow_schedules as workflow_schedules
import pytest
from engine.account.data_export import archive as export_archive
from engine.account.data_export import limits as export_limits
from engine.account.data_export import queries as export_queries
from engine.account.data_export import stream as export_stream
from engine.automation.schedule_fires import FireClaim, FireCounts, FireOutcome
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from core.database import (
    AccountDeletionTable,
    ConversationTable,
    MessageTable,
    ScheduledTaskTable,
    ScheduleFireTable,
    UserTable,
    WorkflowScheduleTable,
)
from core.logging.redaction import sanitize_for_logging
from core.settings import settings


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


class _Recorder:
    """Stands in for a module's ``get_logger`` logger: keeps (level, event, fields)."""

    def __init__(self) -> None:
        self.events: list[tuple[str, str, dict[str, Any]]] = []

    def _log(self, level: str, event: str, message: str | None = None, **fields: Any) -> None:
        fields.pop("exc_info", None)
        self.events.append((level, event, fields))

    def debug(self, event, message=None, **fields):
        self._log("DEBUG", event, message, **fields)

    def info(self, event, message=None, **fields):
        self._log("INFO", event, message, **fields)

    def warning(self, event, message=None, **fields):
        self._log("WARNING", event, message, **fields)

    def error(self, event, message=None, **fields):
        self._log("ERROR", event, message, **fields)

    def named(self, event: str) -> list[tuple[str, dict[str, Any]]]:
        return [(level, fields) for level, name, fields in self.events if name == event]


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory):
    for module in (scheduled_tasks, schedule_fires, workflow_schedules):
        monkeypatch.setattr(module, "SessionLocal", session_factory)
    monkeypatch.setattr(settings.scheduler, "enabled", True)


@pytest.fixture
def logs(monkeypatch) -> _Recorder:
    recorder = _Recorder()
    monkeypatch.setattr(scheduled_tasks, "logger", recorder)
    monkeypatch.setattr(schedule_fires, "logger", recorder)
    return recorder


@pytest.fixture
def fired(monkeypatch) -> list[str]:
    """Replace the task fire path with one that only records the task id."""
    calls: list[str] = []

    async def fake_fire(task_id: str) -> FireOutcome:
        calls.append(task_id)
        return FireOutcome.done(run_id=f"run-{task_id}")

    monkeypatch.setattr(scheduled_tasks, "fire_scheduled_task", fake_fire)
    return calls


async def _task(session_factory, user_id: str, *, next_run_at: datetime | None, status: str = "active") -> str:
    async with session_factory() as db:
        task = ScheduledTaskTable(
            user_id=user_id, prompt="do the thing", schedule_kind="interval",
            schedule_spec={"interval_seconds": 3600}, status=status, next_run_at=next_run_at,
        )
        db.add(task)
        await db.commit()
        return task.id


async def _fire_row(session_factory, user_id: str, schedule_id: str, **values: Any) -> str:
    row = ScheduleFireTable(
        kind=values.pop("kind", "task"), schedule_id=schedule_id, user_id=user_id,
        scheduled_for=values.pop("scheduled_for", _now() - timedelta(hours=1)),
        status=values.pop("status", "claimed"), attempts=values.pop("attempts", 1),
        claimed_at=values.pop("claimed_at", _now()), **values,
    )
    async with session_factory() as db:
        db.add(row)
        await db.commit()
        return row.id


async def _fires(session_factory, **where: Any) -> list[ScheduleFireTable]:
    async with session_factory() as db:
        query = select(ScheduleFireTable).order_by(ScheduleFireTable.claimed_at)
        for column, value in where.items():
            query = query.where(getattr(ScheduleFireTable, column) == value)
        return list((await db.execute(query)).scalars())


async def _get(session_factory, model, key):
    async with session_factory() as db:
        return await db.get(model, key)


# ---------------------------------------------------------------------------
# The slot key and the claim transaction
# ---------------------------------------------------------------------------
async def test_the_slot_key_stops_a_second_claim_of_the_same_slot(session_factory, seeded_user):
    slot = datetime(2026, 11, 29, 8, 0)
    async with session_factory() as db:
        first = await schedule_fires.insert_claimed_fire(
            db, kind="task", schedule_id="t1", user_id=seeded_user.id, scheduled_for=slot, now=_now())
        again = await schedule_fires.insert_claimed_fire(
            db, kind="task", schedule_id="t1", user_id=seeded_user.id, scheduled_for=slot, now=_now())
        # Same id, another kind, or another slot are different fires.
        other_kind = await schedule_fires.insert_claimed_fire(
            db, kind="workflow", schedule_id="t1", user_id=seeded_user.id, scheduled_for=slot, now=_now())
        next_slot = await schedule_fires.insert_claimed_fire(
            db, kind="task", schedule_id="t1", user_id=seeded_user.id, scheduled_for=slot + timedelta(hours=1),
            now=_now())
        await db.commit()
    assert first is not None and first.attempt == 1
    assert again is None
    assert other_kind is not None and next_slot is not None
    assert len(await _fires(session_factory, schedule_id="t1")) == 3

    # The constraint itself, not just the ON CONFLICT clause: a plain insert of
    # the same slot is refused by the database.
    with pytest.raises(IntegrityError):
        await _fire_row(session_factory, seeded_user.id, "t1", scheduled_for=slot)


async def test_a_slot_that_already_fired_is_advanced_but_not_fired_again(session_factory, seeded_user, logs):
    slot = _now() - timedelta(minutes=5)
    tid = await _task(session_factory, seeded_user.id, next_run_at=slot)
    await _fire_row(session_factory, seeded_user.id, tid, scheduled_for=slot, status="done")

    async with session_factory() as db:
        claims = await scheduled_tasks.claim_due_tasks(db, 10)

    assert claims == []
    task = await _get(session_factory, ScheduledTaskTable, tid)
    assert task.run_count == 0 and task.next_run_at > _now()
    assert [f for _, f in logs.named("schedule_fire_duplicate_slot")] == [{"kind": "task", "schedule_id": tid}]


async def test_a_claim_writes_its_ledger_row_in_the_same_commit(session_factory, seeded_user):
    slot = _now() - timedelta(minutes=1)
    tid = await _task(session_factory, seeded_user.id, next_run_at=slot)

    async with session_factory() as db:
        claims = await scheduled_tasks.claim_due_tasks(db, 10)

    [claim] = claims
    [row] = await _fires(session_factory)
    assert (claim.fire_id, claim.kind, claim.schedule_id, claim.attempt) == (row.id, "task", tid, 1)
    assert row.status == "claimed" and row.attempts == 1 and row.user_id == seeded_user.id
    assert row.scheduled_for == slot  # the next_run_at that was due, not the advanced one
    task = await _get(session_factory, ScheduledTaskTable, tid)
    assert task.run_count == 1 and task.next_run_at > _now()


async def test_a_failed_claim_leaves_neither_the_advance_nor_the_ledger_row(session_factory, seeded_user, monkeypatch):
    due = _now() - timedelta(minutes=1)
    first = await _task(session_factory, seeded_user.id, next_run_at=due)
    second = await _task(session_factory, seeded_user.id, next_run_at=due + timedelta(seconds=1))
    real_insert = schedule_fires.insert_claimed_fire
    calls = []

    async def insert_then_fail(db, **kwargs):
        calls.append(kwargs["schedule_id"])
        if len(calls) == 2:
            raise RuntimeError("the database went away mid-claim")
        return await real_insert(db, **kwargs)

    monkeypatch.setattr(scheduled_tasks, "insert_claimed_fire", insert_then_fail)
    with pytest.raises(RuntimeError):
        async with session_factory() as db:
            await scheduled_tasks.claim_due_tasks(db, 10)

    # The first task's ledger row was written inside the transaction, and went with it.
    assert calls == [first, second]
    assert await _fires(session_factory) == []
    for tid, expected in ((first, due), (second, due + timedelta(seconds=1))):
        task = await _get(session_factory, ScheduledTaskTable, tid)
        assert task.next_run_at == expected and task.run_count == 0 and task.last_run_at is None


# ---------------------------------------------------------------------------
# Start, finish
# ---------------------------------------------------------------------------
async def test_a_fire_moves_its_row_through_started_to_done(session_factory, seeded_user, fired):
    tid = await _task(session_factory, seeded_user.id, next_run_at=_now() - timedelta(minutes=1))
    counts = await scheduled_tasks.run_due_scheduled_tasks()

    assert fired == [tid]
    assert (counts.claimed, counts.fired, counts.failed, counts.recovered) == (1, 1, 0, 0)
    [row] = await _fires(session_factory)
    assert row.status == "done" and row.run_id == f"run-{tid}" and row.error is None
    assert row.started_at is not None and row.finished_at is not None


async def test_a_fire_that_raises_closes_its_row_failed(session_factory, seeded_user, monkeypatch, logs):
    async def broken_fire(task_id: str) -> FireOutcome:
        raise RuntimeError("agents service exploded")

    monkeypatch.setattr(scheduled_tasks, "fire_scheduled_task", broken_fire)
    tid = await _task(session_factory, seeded_user.id, next_run_at=_now() - timedelta(minutes=1))
    counts = await scheduled_tasks.run_due_scheduled_tasks()

    assert (counts.claimed, counts.fired, counts.failed) == (1, 0, 1)
    [row] = await _fires(session_factory)
    assert row.status == "failed" and row.error == "The scheduled run could not be started."
    # The existing event and the schedule's own record are unchanged.
    assert logs.named("scheduled_fire_failed") == [("ERROR", {"task_id": tid})]
    task = await _get(session_factory, ScheduledTaskTable, tid)
    assert task.last_run_status == "failed"


async def test_deleting_a_task_drops_its_waiting_claim_so_it_never_starts(session_factory, seeded_user, fired):
    tid = await _task(session_factory, seeded_user.id, next_run_at=_now() - timedelta(minutes=1))
    async with session_factory() as db:
        [claim] = await scheduled_tasks.claim_due_tasks(db, 10)
    async with session_factory() as db:
        await scheduled_tasks.delete_scheduled_task(db, await db.get(ScheduledTaskTable, tid))

    assert await scheduled_tasks.fire_task_claim(claim) is None
    assert fired == [] and await _fires(session_factory) == []


async def test_the_watchdog_turns_a_timed_out_runs_fire_failed(session_factory, seeded_user, seeded_agent,
                                                               monkeypatch):
    async with session_factory() as db:
        conv = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id, title="t")
        db.add(conv)
        await db.flush()
        task = ScheduledTaskTable(user_id=seeded_user.id, prompt="p", schedule_kind="interval",
                                  schedule_spec={"interval_seconds": 3600}, status="active",
                                  last_run_at=_now() - timedelta(hours=1))
        db.add(task)
        await db.flush()
        message = MessageTable(conversation_id=conv.id, sender="ai", content="", streaming_status="running",
                               streaming_started_at=_now() - timedelta(hours=1), scheduled_task_id=task.id)
        db.add(message)
        await db.flush()
        task.last_run_message_id = message.id
        await db.commit()
        tid, mid = task.id, message.id
    await _fire_row(session_factory, seeded_user.id, tid, status="done", run_id=mid)
    cancelled = []
    monkeypatch.setattr(scheduled_tasks.inference_run_manager, "request_cancel", cancelled.append)

    assert await scheduled_tasks.reap_timed_out_fires() == 1

    assert cancelled == [mid]
    [row] = await _fires(session_factory)
    assert row.status == "failed" and "time limit" in row.error


# ---------------------------------------------------------------------------
# The sweeper
# ---------------------------------------------------------------------------
async def test_the_sweeper_re_issues_a_stale_claim_then_abandons_it(session_factory, seeded_user, monkeypatch, logs):
    monkeypatch.setattr(settings.scheduler, "fire_max_attempts", 3)
    timeout = settings.scheduler.fire_claim_timeout_seconds
    tid = await _task(session_factory, seeded_user.id, next_run_at=None)
    fire_id = await _fire_row(session_factory, seeded_user.id, tid,
                              claimed_at=_now() - timedelta(seconds=timeout + 5))
    first_attempt = FireClaim(fire_id=fire_id, kind="task", schedule_id=tid, attempt=1)

    async def age_claim() -> None:
        async with session_factory() as db:
            row = await db.get(ScheduleFireTable, fire_id)
            row.claimed_at = _now() - timedelta(seconds=timeout + 5)
            await db.commit()

    # A fresh claim is left alone.
    fresh = await _fire_row(session_factory, seeded_user.id, "other-task", claimed_at=_now())

    sweep = await schedule_fires.sweep_stale_fires(10)
    assert [(c.fire_id, c.attempt) for c in sweep.reclaimed] == [(fire_id, 2)] and sweep.abandoned == []
    # The first attempt's late start now loses its compare-and-set.
    assert await schedule_fires.mark_started(first_attempt) is False

    await age_claim()
    sweep = await schedule_fires.sweep_stale_fires(10)
    assert [(c.fire_id, c.attempt) for c in sweep.reclaimed] == [(fire_id, 3)]

    await age_claim()
    sweep = await schedule_fires.sweep_stale_fires(10)
    assert sweep.reclaimed == [] and sweep.abandoned == [("task", tid, 3)]

    row = await _get(session_factory, ScheduleFireTable, fire_id)
    assert row.status == "abandoned" and row.attempts == 3 and row.finished_at is not None
    assert (await _get(session_factory, ScheduleFireTable, fresh)).status == "claimed"
    assert logs.named("schedule_fire_recovered") == [
        ("WARNING", {"kind": "task", "schedule_id": tid, "attempt": 2}),
        ("WARNING", {"kind": "task", "schedule_id": tid, "attempt": 3}),
    ]
    assert logs.named("schedule_fire_abandoned") == [("ERROR", {"kind": "task", "schedule_id": tid, "attempts": 3})]


async def test_the_scheduler_re_fires_a_recovered_claim_and_records_an_abandoned_one(
    session_factory, seeded_user, monkeypatch, fired
):
    monkeypatch.setattr(settings.scheduler, "fire_max_attempts", 2)
    stale = _now() - timedelta(seconds=settings.scheduler.fire_claim_timeout_seconds + 5)
    recovered_task = await _task(session_factory, seeded_user.id, next_run_at=None)
    given_up_task = await _task(session_factory, seeded_user.id, next_run_at=None)
    recovered = await _fire_row(session_factory, seeded_user.id, recovered_task, claimed_at=stale)
    given_up = await _fire_row(session_factory, seeded_user.id, given_up_task, claimed_at=stale, attempts=2)

    counts = FireCounts()
    await scheduled_tasks.Scheduler()._recover(counts)

    assert fired == [recovered_task]
    assert (counts.recovered, counts.fired, counts.failed) == (1, 1, 0)
    row = await _get(session_factory, ScheduleFireTable, recovered)
    assert row.status == "done" and row.attempts == 2 and row.run_id == f"run-{recovered_task}"
    assert (await _get(session_factory, ScheduleFireTable, given_up)).status == "abandoned"
    task = await _get(session_factory, ScheduledTaskTable, given_up_task)
    assert task.last_run_status == "failed" and "given up" in task.last_error


async def test_the_sweeper_never_re_fires_a_started_fire_or_a_frozen_account(session_factory, seeded_user, logs):
    long_ago = _now() - timedelta(seconds=settings.scheduler.run_timeout_seconds + 60)
    stale = _now() - timedelta(seconds=settings.scheduler.fire_claim_timeout_seconds + 5)
    started = await _fire_row(session_factory, seeded_user.id, "t-started", status="started",
                              claimed_at=long_ago, started_at=long_ago)
    async with session_factory() as db:
        frozen_user = UserTable(username="frozen", oidc_subject="oid-frozen", is_active=True)
        db.add(frozen_user)
        await db.flush()
        db.add(AccountDeletionTable(user_id=frozen_user.id, user_ref="ref", requested_at=_now(),
                                    scheduled_for=_now() + timedelta(days=14)))
        await db.commit()
        frozen_id = frozen_user.id
    frozen = await _fire_row(session_factory, frozen_id, "t-frozen", claimed_at=stale)
    # Someone else's stale claim, beside the frozen one: the freeze is per account.
    normal = await _fire_row(session_factory, seeded_user.id, "t-normal", claimed_at=stale)

    sweep = await schedule_fires.sweep_stale_fires(10)

    assert [(c.fire_id, c.attempt) for c in sweep.reclaimed] == [(normal, 2)]
    assert sweep.abandoned == [] and sweep.failed == 2
    assert (await _get(session_factory, ScheduleFireTable, started)).status == "failed"
    assert (await _get(session_factory, ScheduleFireTable, frozen)).status == "failed"
    assert (await _get(session_factory, ScheduleFireTable, normal)).status == "claimed"
    assert logs.named("schedule_fire_interrupted") == [("WARNING", {"count": 1})]
    assert [f["schedule_id"] for _, f in logs.named("schedule_fire_recovered")] == ["t-normal"]


# ---------------------------------------------------------------------------
# The drain
# ---------------------------------------------------------------------------
async def test_stop_drains_the_claimed_fires_instead_of_dropping_them(session_factory, seeded_user, monkeypatch):
    due = _now() - timedelta(minutes=1)
    tids = [await _task(session_factory, seeded_user.id, next_run_at=due + timedelta(seconds=i)) for i in range(3)]
    first_fire = asyncio.Event()
    fired: list[str] = []
    workflow_ticks: list[bool] = []

    async def slow_fire(task_id: str) -> FireOutcome:
        first_fire.set()
        await asyncio.sleep(0.05)
        fired.append(task_id)
        return FireOutcome.done(run_id=f"run-{task_id}")

    async def workflow_tick() -> FireCounts:
        workflow_ticks.append(True)
        return FireCounts()

    monkeypatch.setattr(scheduled_tasks, "fire_scheduled_task", slow_fire)
    monkeypatch.setattr(workflow_schedules, "run_due_workflow_schedules", workflow_tick)
    loop = scheduled_tasks.Scheduler()
    loop.start()
    await asyncio.wait_for(first_fire.wait(), timeout=5)
    await loop.stop()  # arrives while the first of three claimed fires is running

    assert fired == tids  # all three, in order — none dropped
    assert {row.status for row in await _fires(session_factory)} == {"done"}
    assert loop._task is None
    # Stopping meant no new claim: the workflow claim after the tasks never ran.
    assert workflow_ticks == []


async def test_a_drain_cut_short_leaves_the_rest_claimed_for_the_sweeper(session_factory, seeded_user, monkeypatch):
    monkeypatch.setattr(settings.scheduler, "drain_timeout_seconds", 0.1)
    due = _now() - timedelta(minutes=1)
    for i in range(3):
        await _task(session_factory, seeded_user.id, next_run_at=due + timedelta(seconds=i))
    hanging = asyncio.Event()

    async def hanging_fire(task_id: str) -> FireOutcome:
        hanging.set()
        await asyncio.Event().wait()  # never returns
        raise AssertionError("unreachable")

    monkeypatch.setattr(scheduled_tasks, "fire_scheduled_task", hanging_fire)
    loop = scheduled_tasks.Scheduler()
    loop.start()
    await asyncio.wait_for(hanging.wait(), timeout=5)
    await asyncio.wait_for(loop.stop(), timeout=5)

    statuses = sorted(row.status for row in await _fires(session_factory))
    # The one cut off mid-fire stays 'started' (closed by the sweeper as
    # interrupted, never re-fired); the two never reached are still 'claimed',
    # which the next container's sweeper re-fires.
    assert statuses == ["claimed", "claimed", "started"]
    assert loop._task is None


# ---------------------------------------------------------------------------
# The heartbeat
# ---------------------------------------------------------------------------
async def test_the_heartbeat_counts_overdue_schedules(session_factory, seeded_user, logs):
    now = _now()
    poll = settings.scheduler.poll_interval_seconds
    await _task(session_factory, seeded_user.id, next_run_at=now - timedelta(minutes=10))   # overdue
    await _task(session_factory, seeded_user.id, next_run_at=now - timedelta(seconds=poll))  # due, not overdue
    await _task(session_factory, seeded_user.id, next_run_at=now - timedelta(days=1), status="paused")
    await _task(session_factory, seeded_user.id, next_run_at=None)
    async with session_factory() as db:
        db.add(WorkflowScheduleTable(workflow_id="wf-late", user_id=seeded_user.id, node_id="start",
                                     schedule_kind="interval", schedule_spec={"interval_seconds": 600}, inputs={},
                                     status="active", next_run_at=now - timedelta(hours=1)))
        frozen_user = UserTable(username="frozen", oidc_subject="oid-frozen", is_active=True)
        db.add(frozen_user)
        await db.flush()
        db.add(AccountDeletionTable(user_id=frozen_user.id, user_ref="ref", requested_at=now,
                                    scheduled_for=now + timedelta(days=14)))
        await db.commit()
        frozen_id = frozen_user.id
    await _task(session_factory, frozen_id, next_run_at=now - timedelta(days=2))  # skipped on purpose

    await scheduled_tasks._emit_heartbeat(FireCounts(claimed=3, fired=2, failed=1, recovered=1))

    [(level, fields)] = logs.named("scheduler_heartbeat")
    assert level == "INFO"
    assert fields["overdue_count"] == 2
    assert 3590 <= fields["oldest_overdue_seconds"] <= 3700 and isinstance(fields["oldest_overdue_seconds"], int)
    assert {k: fields[k] for k in ("claimed", "fired", "failed", "recovered")} == {
        "claimed": 3, "fired": 2, "failed": 1, "recovered": 1}
    # The fields survive log redaction as they are — zeros included.
    assert sanitize_for_logging(fields) == fields


async def test_a_tick_reports_its_own_counts_in_the_heartbeat(session_factory, seeded_user, monkeypatch, logs):
    due = _now() - timedelta(minutes=1)
    ok_task = await _task(session_factory, seeded_user.id, next_run_at=due)
    bad_task = await _task(session_factory, seeded_user.id, next_run_at=due + timedelta(seconds=1))
    stale_task = await _task(session_factory, seeded_user.id, next_run_at=None)
    await _fire_row(session_factory, seeded_user.id, stale_task,
                    claimed_at=_now() - timedelta(seconds=settings.scheduler.fire_claim_timeout_seconds + 5))

    async def fire(task_id: str) -> FireOutcome:
        if task_id == bad_task:
            return FireOutcome.failed("The task's agent is no longer available.")
        return FireOutcome.done(run_id=f"run-{task_id}")

    monkeypatch.setattr(scheduled_tasks, "fire_scheduled_task", fire)
    await scheduled_tasks.Scheduler()._tick()

    [(_, fields)] = logs.named("scheduler_heartbeat")
    assert fields == {"overdue_count": 0, "oldest_overdue_seconds": 0,
                      "claimed": 2, "fired": 2, "failed": 1, "recovered": 1}
    statuses = {row.schedule_id: row.status for row in await _fires(session_factory)}
    assert statuses == {ok_task: "done", bad_task: "failed", stale_task: "done"}


# ---------------------------------------------------------------------------
# Retention, purge, export
# ---------------------------------------------------------------------------
async def test_retention_prunes_old_finished_fires_only(session_factory, seeded_user):
    now = _now()
    keep_recent = await _fire_row(session_factory, seeded_user.id, "a", status="done", claimed_at=now - timedelta(days=1))
    old_done = await _fire_row(session_factory, seeded_user.id, "b", status="done", claimed_at=now - timedelta(days=31))
    failed_kept = await _fire_row(session_factory, seeded_user.id, "c", status="failed",
                                  claimed_at=now - timedelta(days=40))
    old_failed = await _fire_row(session_factory, seeded_user.id, "d", status="abandoned",
                                 claimed_at=now - timedelta(days=91))
    old_claim = await _fire_row(session_factory, seeded_user.id, "e", status="claimed",
                                claimed_at=now - timedelta(days=365))

    assert await schedule_fires.prune_old_fires() == 2

    left = {row.id for row in await _fires(session_factory)}
    assert left == {keep_recent, failed_kept, old_claim}
    assert old_done not in left and old_failed not in left


async def test_account_purge_and_export_include_the_ledger(session_factory, seeded_user, monkeypatch):
    async with session_factory() as db:
        other = UserTable(username="other", oidc_subject="oid-other", is_active=True)
        db.add(other)
        await db.commit()
        other_id = other.id
    mine = await _fire_row(session_factory, seeded_user.id, "t-mine", status="failed", error="Skipped: busy")
    await _fire_row(session_factory, other_id, "t-theirs", status="done")

    for export_module in (export_limits, export_queries, export_archive, export_stream):
        monkeypatch.setattr(export_module, "SessionLocal", session_factory)
    rows = [r async for r in export_queries._schedule_fire_rows(seeded_user.id)]
    assert [r["id"] for r in rows] == [mine]
    assert rows[0]["kind"] == "task" and rows[0]["schedule_id"] == "t-mine" and "user_id" not in rows[0]

    monkeypatch.setattr(account_deletion, "SessionLocal", session_factory)
    await account_deletion._step_user(seeded_user.id, "no-such-deletion", {})
    async with session_factory() as db:
        owners = (await db.execute(select(ScheduleFireTable.user_id, func.count()).group_by(ScheduleFireTable.user_id))).all()
    assert owners == [(other_id, 1)]
