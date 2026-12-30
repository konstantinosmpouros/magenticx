"""Scheduled Tasks: CRUD, next-fire computation, the single-fire claim, the
headless fire path, and the in-process scheduler loop.

A scheduled task fires by reusing the normal inference pipeline
(``start_inference_flow`` + ``inference_run_manager.launch``), so a fire produces
an ordinary AI ``MessageTable`` row tagged with ``scheduled_task_id``. Nothing
here re-implements streaming, persistence, or the durable checkpointer — the run
completes and persists server-side whether or not a client is connected.

Single-fire safety: the bridge runs one replica, but ``order: start-first``
overlaps two containers for ~30s on every deploy, so a naive timer double-fires.
Due tasks are claimed with ``SELECT ... FOR UPDATE SKIP LOCKED`` and their
``next_run_at`` advanced + committed *before* firing, so two overlapping ticks
can never claim the same row and the row lock is never held across the agent call.
The same transaction writes each slot's row in the firing ledger
(``engine.automation.schedule_fires``), whose unique slot key makes a fire
idempotent and whose sweeper re-fires a claim that never started.

Shutdown drains: :meth:`Scheduler.stop` stops claiming, lets the fires already
claimed finish (bounded by ``SCHEDULER_DRAIN_TIMEOUT_SECONDS``) and only then
exits; anything left is still ``claimed`` in the ledger, for the next
container's sweeper. Each tick ends with a ``scheduler_heartbeat`` event
(overdue schedules and the tick's fire counts) that the alert rules read.
"""
from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta

# Optional at import (module top, mirroring schema.automation.scheduled_tasks): the
# next-fire computation degrades gracefully when croniter/tzdata are absent on
# a bare host — prod/containers always carry both.
try:
    from zoneinfo import ZoneInfo
except ImportError:
    ZoneInfo = None
try:
    from croniter import croniter
except ImportError:
    croniter = None

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

# A module object, not names: engine.automation.workflow_schedules uses this module's
# next-fire computation, so a ``from`` import either way would be circular.
import engine.automation.workflow_schedules as workflow_schedules
from core.database import (
    ConversationTable,
    MessageTable,
    ScheduledTaskTable,
    SessionLocal,
    UserTable,
)
from core.logging import get_logger
from core.settings import settings
from schema import (
    InferenceRunOut,
    InferenceStartPayload,
    MessageIn,
    ScheduledTaskCreate,
    ScheduledTaskOut,
    ScheduledTaskUpdate,
)
from engine.account.providers.access import block_code
from engine.account.status import open_deletion_exists_for
from engine.agents.catalog import get_agent_by_id, get_usable_agent
from engine.automation.schedule_fires import (
    KIND_TASK,
    KIND_WORKFLOW,
    FireClaim,
    FireCounts,
    FireOutcome,
    delete_schedule_fires,
    execute_claim,
    fail_fires_of_runs,
    insert_claimed_fire,
    overdue_schedules,
    prune_old_fires,
    sweep_stale_fires,
)
from engine.inference.channel import publish_run_started
from engine.inference.runs.state import ACTIVE_RUN_STATUSES
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from engine.notifications.produce import notify_run_given_up

logger = get_logger(__name__)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


# -------------------------------------------------------------------------------
# Next-fire computation
# -------------------------------------------------------------------------------
def _next_cron(expr: str, tz: str | None, after: datetime) -> datetime | None:
    """Next cron fire strictly after ``after`` (naive UTC in, naive UTC out).

    croniter is computed in the task's IANA timezone so a "08:00" rule means
    08:00 *local*, then the result is converted back to naive UTC for storage.
    croniter/zoneinfo are optional at module import (guarded at the top) so this
    module loads even where they aren't installed.
    """
    if croniter is None:
        logger.error("croniter_missing", "croniter is not installed; cannot compute cron next-fire")
        return None
    zone = UTC
    if tz and ZoneInfo is not None:
        try:
            zone = ZoneInfo(tz)
        except Exception:
            zone = UTC
    base = after.replace(tzinfo=UTC).astimezone(zone)
    nxt = croniter(expr, base).get_next(datetime)
    return nxt.astimezone(UTC).replace(tzinfo=None)


def compute_next_run_at(
    kind: str, spec: dict, tz: str | None, *, after: datetime
) -> datetime | None:
    """The next fire strictly after ``after``, or None when the schedule is spent.

    Recurring kinds advance from ``after`` (the actual fire time), so a long
    downtime produces exactly one catch-up fire then resyncs — missed ticks are
    skipped, never backfilled.
    """
    if kind == "one_off":
        raw = (spec or {}).get("run_at")
        if not raw:
            return None
        try:
            run_at = datetime.fromisoformat(raw)
        except (TypeError, ValueError):
            return None
        if run_at.tzinfo is not None:
            run_at = run_at.astimezone(UTC).replace(tzinfo=None)
        return run_at if run_at > after else None
    if kind == "interval":
        seconds = int((spec or {}).get("interval_seconds") or 0)
        return after + timedelta(seconds=seconds) if seconds > 0 else None
    if kind == "cron":
        expr = (spec or {}).get("cron_expr")
        return _next_cron(expr, tz, after) if expr else None
    return None


def _schedule_spec_from_payload(payload: ScheduledTaskCreate | ScheduledTaskUpdate) -> dict:
    if payload.scheduleKind == "one_off":
        return {"run_at": payload.runAt.isoformat()}
    if payload.scheduleKind == "interval":
        return {"interval_seconds": payload.intervalSeconds}
    return {"cron_expr": payload.cronExpr}


# -------------------------------------------------------------------------------
# CRUD
# -------------------------------------------------------------------------------
async def create_scheduled_task(
    db: AsyncSession, user: UserTable, create: ScheduledTaskCreate
) -> ScheduledTaskTable:
    existing = await db.scalar(
        select(func.count())
        .select_from(ScheduledTaskTable)
        .where(
            ScheduledTaskTable.user_id == user.id,
            ScheduledTaskTable.status.in_(["active", "paused"]),
        )
    )
    if existing is not None and existing >= settings.scheduler.max_tasks_per_user:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"You can have at most {settings.scheduler.max_tasks_per_user} scheduled tasks. Delete one first.",
        )

    # Checked now, not at the first fire: a task on someone else's agent would
    # otherwise be accepted and fail at run time.
    agent = await get_usable_agent(db, user.id, create.agentId)

    spec = _schedule_spec_from_payload(create)
    next_run = compute_next_run_at(create.scheduleKind, spec, create.timezone, after=_now())

    task = ScheduledTaskTable(
        user_id=user.id,
        agent_id=agent.id,
        agent_name=agent.name,
        agent_slug=agent.slug,
        target_mode=create.targetMode,
        approval_mode=create.approvalMode,
        notify=create.notify,
        title=create.title,
        prompt=create.prompt,
        schedule_kind=create.scheduleKind,
        schedule_spec=spec,
        timezone=create.timezone,
        status="active",
        next_run_at=next_run,
        max_runs=create.maxRuns,
        expires_at=create.expiresAt,
    )
    db.add(task)
    await db.commit()
    await db.refresh(task)
    return task


async def list_scheduled_tasks_for_user(db: AsyncSession, user_id: str) -> list[ScheduledTaskTable]:
    result = await db.execute(
        select(ScheduledTaskTable)
        .where(ScheduledTaskTable.user_id == user_id)
        .order_by(ScheduledTaskTable.created_at.desc())
    )
    return list(result.scalars().all())


async def get_scheduled_task(db: AsyncSession, user_id: str, task_id: str) -> ScheduledTaskTable | None:
    result = await db.execute(
        select(ScheduledTaskTable).where(
            ScheduledTaskTable.id == task_id,
            ScheduledTaskTable.user_id == user_id,
        )
    )
    return result.scalar_one_or_none()


async def update_scheduled_task(
    db: AsyncSession, task: ScheduledTaskTable, update: ScheduledTaskUpdate
) -> ScheduledTaskTable:
    if update.title is not None:
        task.title = update.title
    if update.prompt is not None:
        task.prompt = update.prompt
    if update.agentId is not None:
        agent = await get_usable_agent(db, task.user_id, update.agentId)
        task.agent_id = agent.id
        task.agent_name = agent.name
        task.agent_slug = agent.slug
    if update.approvalMode is not None:
        task.approval_mode = update.approvalMode
    if update.notify is not None:
        task.notify = update.notify
    if update.targetMode is not None:
        task.target_mode = update.targetMode
        # Switching back to 'fresh' drops the bound pointer so each fire mints its own conversation.
        if update.targetMode == "fresh":
            task.conversation_id = None
    if update.maxRuns is not None:
        task.max_runs = update.maxRuns
    if update.expiresAt is not None:
        task.expires_at = update.expiresAt
    # Cadence change: re-derive the schedule + next fire (and revive a spent task).
    if update.scheduleKind is not None:
        task.schedule_kind = update.scheduleKind
        task.schedule_spec = _schedule_spec_from_payload(update)
        task.timezone = update.timezone if update.scheduleKind == "cron" else None
        task.next_run_at = compute_next_run_at(
            task.schedule_kind, task.schedule_spec, task.timezone, after=_now()
        )
        if task.next_run_at is None:
            task.status = "completed"
        elif task.status in ("completed", "failed"):
            task.status = "active"
            task.last_error = None
    # Status (pause/resume) is applied last so an explicit choice wins over the
    # cadence-edit reactivation above.
    if update.status is not None:
        if update.status == "paused" and task.status == "active":
            task.status = "paused"
        elif update.status == "active" and task.status in ("paused", "failed"):
            task.status = "active"
            task.last_error = None
            if task.next_run_at is None or task.next_run_at <= _now():
                task.next_run_at = compute_next_run_at(
                    task.schedule_kind, task.schedule_spec or {}, task.timezone, after=_now()
                )
                if task.next_run_at is None:
                    # A one-off whose moment has passed can't be resumed.
                    task.status = "completed"
    await db.commit()
    await db.refresh(task)
    return task


async def delete_scheduled_task(db: AsyncSession, task: ScheduledTaskTable) -> None:
    """Delete a task and its fire history in one commit; a claim still waiting
    loses its ledger row, so it never starts."""
    await delete_schedule_fires(db, KIND_TASK, task.id)
    await db.delete(task)
    await db.commit()


# -------------------------------------------------------------------------------
# Serialization (live status derived from the latest fire's message)
# -------------------------------------------------------------------------------
async def hydrate_live_status(
    db: AsyncSession, tasks: list[ScheduledTaskTable]
) -> dict[str, tuple[str | None, str | None]]:
    """Map task id -> (live run status, result conversation id) by looking up each
    task's ``last_run_message_id``. One batched query; the message's
    ``streaming_status`` is the authoritative current state of the latest fire."""
    message_ids = [t.last_run_message_id for t in tasks if t.last_run_message_id]
    if not message_ids:
        return {}
    rows = await db.execute(
        select(MessageTable.id, MessageTable.streaming_status, MessageTable.conversation_id).where(
            MessageTable.id.in_(message_ids)
        )
    )
    by_message = {row.id: (row.streaming_status, row.conversation_id) for row in rows.all()}
    resolved: dict[str, tuple[str | None, str | None]] = {}
    for task in tasks:
        if task.last_run_message_id and task.last_run_message_id in by_message:
            resolved[task.id] = by_message[task.last_run_message_id]
    return resolved


def build_scheduled_task_out(
    task: ScheduledTaskTable, live: tuple[str | None, str | None] | None = None
) -> ScheduledTaskOut:
    out = ScheduledTaskOut.model_validate(task)
    if live is not None:
        out.liveStatus, out.lastRunConversationId = live
    return out


# -------------------------------------------------------------------------------
# Claim + fire
# -------------------------------------------------------------------------------
async def claim_due_tasks(db: AsyncSession, limit: int) -> list[FireClaim]:
    """Atomically claim up to ``limit`` due active tasks, advance their schedule,
    and commit before returning their fire claims. ``FOR UPDATE SKIP LOCKED``
    means a concurrent tick (deploy overlap) can never claim the same row.

    Each claimed slot (the ``next_run_at`` that was due) gets its firing-ledger
    row in this same transaction, so a claim and its record commit together or
    not at all. A slot that already has a row is advanced but not fired again.
    """
    now = _now()
    result = await db.execute(
        select(ScheduledTaskTable)
        .where(
            ScheduledTaskTable.status == "active",
            ScheduledTaskTable.next_run_at.is_not(None),
            ScheduledTaskTable.next_run_at <= now,
            # A pending account deletion freezes the account (plan 32): its tasks
            # are skipped, not modified, so cancelling resumes them as they were.
            ~open_deletion_exists_for(ScheduledTaskTable.user_id),
        )
        .order_by(ScheduledTaskTable.next_run_at.asc())
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    tasks = list(result.scalars().all())
    claims: list[FireClaim] = []
    for task in tasks:
        claim = await insert_claimed_fire(
            db, kind=KIND_TASK, schedule_id=task.id, user_id=task.user_id,
            scheduled_for=task.next_run_at, now=now,
        )
        if claim is None:
            logger.warning("schedule_fire_duplicate_slot", "A due slot already had a fire; not firing it again",
                           kind=KIND_TASK, schedule_id=task.id)
        else:
            task.last_run_at = now
            task.run_count = (task.run_count or 0) + 1
            claims.append(claim)
        nxt = compute_next_run_at(task.schedule_kind, task.schedule_spec or {}, task.timezone, after=now)
        reached_max = task.max_runs is not None and task.run_count >= task.max_runs
        past_expiry = nxt is not None and task.expires_at is not None and nxt > task.expires_at
        if nxt is None or reached_max or past_expiry:
            task.next_run_at = None
            task.status = "completed"
        else:
            task.next_run_at = nxt
    await db.commit()
    return claims


async def _load_owned_conversation(
    db: AsyncSession, user_id: str, conversation_id: str
) -> ConversationTable | None:
    result = await db.execute(
        select(ConversationTable)
        .options(selectinload(ConversationTable.messages))
        .where(
            ConversationTable.id == conversation_id,
            ConversationTable.user_id == user_id,
            # A builder "Try it" chat (plan 40) is never a task's target.
            ConversationTable.is_trial.is_(False),
        )
    )
    return result.scalar_one_or_none()


async def fire_scheduled_task(task_id: str) -> FireOutcome:
    """Fire one already-claimed task: build the start payload, run it through the
    normal inference pipeline tagged with the task id, then launch it detached.

    Returns the fire's outcome for the ledger: ``done`` with the run's message
    id, ``done`` with a note when the slot was skipped by policy (a previous
    run still going, a busy conversation, the run cap), else ``failed``.
    """
    async with SessionLocal() as db:
        task = await db.get(ScheduledTaskTable, task_id)
        if task is None:
            return FireOutcome.failed("The scheduled task no longer exists.")

        # Skip if a prior fire of this task is still streaming (no overlap).
        active_existing = await db.scalar(
            select(MessageTable.id)
            .where(
                MessageTable.scheduled_task_id == task.id,
                MessageTable.streaming_status.in_(ACTIVE_RUN_STATUSES),
            )
            .limit(1)
        )
        if active_existing is not None:
            task.last_run_status = "skipped"
            task.last_error = "Previous run was still in progress; this fire was skipped."
            await db.commit()
            return FireOutcome.done(note="Skipped: the previous run was still in progress.")

        user = await db.get(UserTable, task.user_id)
        if user is None:
            # The row will cascade-delete with the user.
            return FireOutcome.failed("The task's owner no longer exists.")

        agent = await get_agent_by_id(task.agent_id) if task.agent_id else None
        if agent is None:
            task.status = "failed"
            task.last_run_status = "failed"
            task.last_error = "The task's agent is no longer available."
            await db.commit()
            return FireOutcome.failed("The task's agent is no longer available.")

        message = MessageIn(sender="user", content=task.prompt)

        if task.target_mode == "bound" and task.conversation_id:
            conv = await _load_owned_conversation(db, user.id, task.conversation_id)
            if conv is None:
                task.status = "paused"
                task.conversation_id = None
                task.last_run_status = "failed"
                task.last_error = "The bound conversation was deleted; the task was paused."
                await db.commit()
                return FireOutcome.failed("The bound conversation was deleted; the task was paused.")
            leaf = conv.messages[-1] if conv.messages else None
            if leaf is None:
                task.status = "paused"
                task.last_run_status = "failed"
                task.last_error = "The bound conversation has no messages to continue from."
                await db.commit()
                return FireOutcome.failed("The bound conversation has no messages to continue from.")
            payload = InferenceStartPayload(
                mode="send",
                agentId=agent.id,
                conversationId=conv.id,
                parentMessageId=leaf.id,
                message=message,
            )
        else:
            payload = InferenceStartPayload(
                mode="new",
                agentId=agent.id,
                title=task.title,
                message=message,
            )

        # Capture before start_inference_flow: it calls db.expire_all(), leaving
        # `task` expired — reading its ORM attrs afterward would trigger lazy IO
        # on the async session (MissingGreenlet). We reload the row below instead.
        target_mode = task.target_mode
        has_bound_conversation = bool(task.conversation_id)
        try:
            response = await start_inference_flow(
                db=db, user=user, payload=payload, scheduled_task_id=task.id
            )
        except (HTTPException, IntegrityError) as exc:
            await db.rollback()
            code = getattr(exc, "status_code", None)
            raw_detail = getattr(exc, "detail", "The run could not be started.")
            # Plan 47: a provider the agent needs is off, broken or missing.
            # That is a failed fire, recorded with its code in the history —
            # not a skip like a busy conversation (409) or a rate limit (429).
            provider_code = block_code(exc)
            if provider_code is not None:
                detail = f"{provider_code}: {raw_detail.get('message') or 'A model provider is not active.'}"
            elif isinstance(raw_detail, dict):
                detail = str(raw_detail.get("message") or raw_detail.get("code") or "The run could not be started.")
            else:
                detail = str(raw_detail)
            skipped = code in (409, 429) and provider_code is None
            task = await db.get(ScheduledTaskTable, task_id)
            if task is not None:
                task.last_run_status = "skipped" if skipped else "failed"
                task.last_error = detail
                await db.commit()
            if provider_code is not None:
                logger.info("provider_fire_blocked", "A scheduled fire was blocked: a provider is not active",
                            task_id=task_id, code=provider_code)
            if skipped:
                return FireOutcome.done(note=f"Skipped: {detail}")
            return FireOutcome.failed(detail)

        run: InferenceRunOut = response.run
        task = await db.get(ScheduledTaskTable, task_id)
        if task is None:
            # Deleted mid-fire: the run exists, but nothing here tracks it.
            return FireOutcome.failed("The scheduled task was deleted while it fired.")
        if target_mode == "bound" and not has_bound_conversation:
            task.conversation_id = response.run.conversationId
        task.last_run_message_id = run.id
        task.last_run_status = "running"
        task.last_error = None
        await db.commit()

    inference_run_manager.launch(run.id)
    # Nobody's client started it: an open conversation attaches through
    # its channel (plan 41 §14.4).
    await publish_run_started(response)
    return FireOutcome.done(run_id=run.id)


async def fire_task_claim(claim: FireClaim) -> FireOutcome | None:
    """Fire one task claim through the ledger; a failing fire never stops the others.

    ``None`` when the claim is no longer this attempt's (see
    ``schedule_fires.mark_started``).
    """
    try:
        return await execute_claim(claim, fire_scheduled_task)
    except Exception:
        logger.error("scheduled_fire_failed", "Scheduled task fire failed", exc_info=True, task_id=claim.schedule_id)
        try:
            await _mark_fire_error(claim.schedule_id, "The scheduled run could not be started.")
        except Exception:
            logger.error("scheduled_fire_mark_failed", "Could not record fire failure", exc_info=True,
                         task_id=claim.schedule_id)
        return FireOutcome.failed("The scheduled run could not be started.")


async def run_due_scheduled_tasks() -> FireCounts:
    """One tick's worth of tasks: claim the due ones, then fire each claim.

    Every claim is fired, even when a stop arrives meanwhile — that is the
    drain; the caller simply does not start another claim.
    """
    async with SessionLocal() as db:
        claims = await claim_due_tasks(db, settings.scheduler.claim_batch_size)
    counts = FireCounts(claimed=len(claims))
    if claims:
        logger.info("scheduler_claimed", "Claimed due scheduled tasks", count=len(claims))
    for claim in claims:
        counts.record(await fire_task_claim(claim))
    return counts


_WATCHDOG_ERROR = "The run exceeded the scheduled-task time limit (it may have hit an approval gate)."


async def reap_timed_out_fires() -> int:
    """Cancel scheduled runs that have streamed past the watchdog timeout. This is
    the guard against a headless run hanging forever on a HITL approval gate — the
    resume signal only ever comes from a live client, which a schedule has none of.

    Their fires turn ``failed`` in the ledger, in the same commit; returns how
    many fires that was.
    """
    cutoff = _now() - timedelta(seconds=settings.scheduler.run_timeout_seconds)
    async with SessionLocal() as db:
        result = await db.execute(
            select(ScheduledTaskTable)
            .join(MessageTable, MessageTable.id == ScheduledTaskTable.last_run_message_id)
            .where(
                ScheduledTaskTable.last_run_message_id.is_not(None),
                ScheduledTaskTable.last_run_at < cutoff,
                MessageTable.streaming_status.in_(ACTIVE_RUN_STATUSES),
            )
        )
        tasks = list(result.scalars().all())
        if not tasks:
            return 0
        for task in tasks:
            inference_run_manager.request_cancel(task.last_run_message_id)
            task.last_run_status = "failed"
            task.last_error = _WATCHDOG_ERROR
            await notify_run_given_up(db, task)
        failed = await fail_fires_of_runs(db, KIND_TASK, [t.last_run_message_id for t in tasks], _WATCHDOG_ERROR)
        await db.commit()
    return failed


async def _mark_fire_error(task_id: str, detail: str) -> None:
    async with SessionLocal() as db:
        task = await db.get(ScheduledTaskTable, task_id)
        if task is not None:
            task.last_run_status = "failed"
            task.last_error = detail
            await db.commit()


async def _fire_workflow_claim(claim: FireClaim) -> FireOutcome | None:
    """The workflow side of the sweeper's re-fire (an attribute of the module
    object, resolved at call time: the two modules import each other)."""
    return await workflow_schedules.fire_workflow_claim(claim)


#: How the sweeper re-fires a claim of each kind.
_FIRE_BY_KIND: dict[str, Callable[[FireClaim], Awaitable[FireOutcome | None]]] = {
    KIND_TASK: fire_task_claim,
    KIND_WORKFLOW: _fire_workflow_claim,
}


async def _emit_heartbeat(counts: FireCounts) -> None:
    """The ``scheduler_heartbeat`` event (INFO), once per tick — an alerting contract.

    ``overdue_count`` / ``oldest_overdue_seconds``: active schedules (tasks +
    workflows) whose ``next_run_at`` is more than two poll intervals past,
    counted after this tick's claims — the "loop alive but not firing" signal.
    ``claimed`` / ``fired`` / ``failed`` / ``recovered``: this tick's counts.
    """
    now = _now()
    overdue_before = now - timedelta(seconds=2 * settings.scheduler.poll_interval_seconds)
    async with SessionLocal() as db:
        overdue_count, oldest_overdue_seconds = await overdue_schedules(db, now, overdue_before)
    logger.info(
        "scheduler_heartbeat",
        "Scheduler tick finished",
        overdue_count=overdue_count,
        oldest_overdue_seconds=oldest_overdue_seconds,
        claimed=counts.claimed,
        fired=counts.fired,
        failed=counts.failed,
        recovered=counts.recovered,
    )


# -------------------------------------------------------------------------------
# The scheduler loop (started/stopped by the FastAPI lifespan)
# -------------------------------------------------------------------------------
class Scheduler:
    """The in-process loop that fires scheduled tasks and workflow schedules.

    A tick: watchdog → sweeper (re-fire stale claims) → claim + fire tasks →
    claim + fire workflow schedules → ledger retention → heartbeat. A stop
    sets ``_stopping``: no new sweep, claim or prune starts, the fires already
    claimed run to the end, the heartbeat is still sent, and the loop exits
    instead of sleeping.
    """

    def __init__(self) -> None:
        self._task: asyncio.Task[None] | None = None
        self._stopping = asyncio.Event()

    def start(self) -> None:
        if not settings.scheduler.enabled:
            logger.info("scheduler_disabled", "Scheduler is disabled (SCHEDULER_ENABLED=false)")
            return
        if self._task is not None and not self._task.done():
            return
        self._stopping = asyncio.Event()
        self._task = asyncio.create_task(self._loop())
        logger.info(
            "scheduler_started",
            "Scheduled-tasks loop started",
            poll_interval_seconds=settings.scheduler.poll_interval_seconds,
        )

    async def stop(self) -> None:
        """Drain, then stop: claim nothing new, let the claimed fires finish.

        Waits up to ``SCHEDULER_DRAIN_TIMEOUT_SECONDS`` for the current tick;
        only past that is the loop cancelled. A fire cut off before it started
        is still ``claimed`` in the ledger and is re-fired by the next
        container's sweeper — dropped by this process, never lost.
        """
        if self._task is None:
            return
        self._stopping.set()
        timeout = settings.scheduler.drain_timeout_seconds
        done, _ = await asyncio.wait({self._task}, timeout=timeout)
        if not done:
            logger.warning("scheduler_drain_timeout", "Scheduler drain timed out; cancelling the tick",
                           drain_timeout_seconds=timeout)
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        self._task = None
        logger.info("scheduler_stopped", "Scheduled-tasks loop stopped")

    async def _loop(self) -> None:
        interval = settings.scheduler.poll_interval_seconds
        while not self._stopping.is_set():
            try:
                await self._tick()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.error("scheduler_tick_failed", "Scheduler tick failed", exc_info=True)
            # Sleep between ticks, but wake at once on a stop.
            try:
                async with asyncio.timeout(interval):
                    await self._stopping.wait()
            except TimeoutError:
                pass

    async def _tick(self) -> None:
        counts = FireCounts()
        try:
            counts.failed += await reap_timed_out_fires()
        except Exception:
            logger.error("scheduler_reap_failed", "Timeout reap failed", exc_info=True)

        if not self._stopping.is_set():
            try:
                await self._recover(counts)
            except Exception:
                logger.error("scheduler_sweep_failed", "Firing-ledger sweep failed", exc_info=True)

        if not self._stopping.is_set():
            try:
                counts.add(await run_due_scheduled_tasks())
            except Exception:
                logger.error("scheduler_tick_failed", "Scheduler tick failed", exc_info=True)

        # Workflow schedules (plan 38 §3.9) share this loop, its cadence and its
        # SCHEDULER_ENABLED switch; their own table keeps them off the Schedules list.
        if not self._stopping.is_set():
            try:
                counts.add(await workflow_schedules.run_due_workflow_schedules())
            except Exception:
                logger.error("scheduler_workflow_tick_failed", "Workflow schedules tick failed", exc_info=True)

        if not self._stopping.is_set():
            try:
                pruned = await prune_old_fires()
                if pruned:
                    logger.info("schedule_fires_pruned", "Pruned old firing-ledger rows", count=pruned)
            except Exception:
                logger.error("schedule_fires_prune_failed", "Firing-ledger retention prune failed", exc_info=True)

        try:
            await _emit_heartbeat(counts)
        except Exception:
            logger.error("scheduler_heartbeat_failed", "Could not compute the scheduler heartbeat", exc_info=True)

    async def _recover(self, counts: FireCounts) -> None:
        """The sweeper's part of a tick: re-fire stale claims, then record the ones given up.

        Re-fires first: they are what is late, and the ledger already holds the
        abandonment even if recording it on the schedule row fails.
        """
        sweep = await sweep_stale_fires(settings.scheduler.claim_batch_size)
        counts.failed += sweep.failed
        for claim in sweep.reclaimed:
            counts.recovered += 1
            counts.record(await _FIRE_BY_KIND[claim.kind](claim))
        for kind, schedule_id, _attempts in sweep.abandoned:
            if kind == KIND_TASK:
                await _mark_fire_error(schedule_id, "A scheduled fire never started and was given up.")
            else:
                await workflow_schedules.record_fire_outcome(schedule_id, "failed")


scheduler = Scheduler()
