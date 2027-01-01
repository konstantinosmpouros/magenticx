"""Noting that a person should be told, in the transaction that made it true.

Each fact writes one ``notifications`` row, sent a few seconds later or, when it has
no page to be read on, at once (``engine.notifications.sender``). Nothing is written for a person who would not
be told anyway: no phone, its switch off, an account waiting for its deletion.

A question is also taken back: one not sent yet is dropped, one that stands on
the phones gets a ``withdraw`` row, which takes it off them.

Telling is an extra: a failure here is logged and never stops what it tells of.
The caller commits.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from sqlalchemy import ColumnElement, and_, exists, or_, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import (
    ConversationTable,
    MessageTable,
    NotificationTable,
    PushDeviceTable,
    ScheduledTaskRunTable,
    ScheduledTaskTable,
    UserPreferencesTable,
    UserTable,
    WorkflowRunTable,
    gen_uuid,
)
from core.logging import get_logger
from core.settings import settings
from engine.account.status import open_deletion_exists_for

logger = get_logger(__name__)

Kind = Literal["needs_you", "answer", "automation", "from_agent"]
TargetKind = Literal["run", "task", "workflow", "schedule"]
#: Why nothing was queued: no phone to tell, a switch of theirs is off, a chat or an
#: account that is never told of, or the database failed.
NotTold = Literal["no_phone", "off", "never", "failed"]

#: How long a notification waits first: answered or seen meanwhile, it is not sent. Not one of a
#: schedule that could not start, which goes at once: it has no page that its person could have in front.
DELAY = timedelta(seconds=10)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def _queue(db: AsyncSession, **values: Any) -> None:
    """Write one row to be sent, unless its ``dedup_key`` was there before."""
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    await db.execute(
        insert(NotificationTable)
        .values(id=gen_uuid(), status="pending", attempts=0, **values)
        .on_conflict_do_nothing(index_elements=["dedup_key"])
    )


async def _why_not(
    db: AsyncSession, user_id: str, *, kind: Kind, conversation_id: str | None, schedule_id: str | None
) -> NotTold | None:
    """Why this person is not told of this, or ``None`` when they are.

    They need a phone and the switch on, and it is no "Try it" trial of theirs.
    What waits for them has one switch, wherever it waits; so has what an agent
    tells them itself; what ended has the one of where it ran.
    """
    if kind == "needs_you":
        switch = UserPreferencesTable.notify_questions
    elif kind == "from_agent":
        switch = UserPreferencesTable.notify_agents
    elif kind == "automation":
        switch = UserPreferencesTable.notify_workflows
    elif schedule_id:
        switch = UserPreferencesTable.notify_schedules
    else:
        switch = UserPreferencesTable.notify_answers
    trial = exists().where(ConversationTable.id == conversation_id, ConversationTable.is_trial.is_(True))
    muted = exists().where(UserPreferencesTable.user_id == user_id, switch.is_(False))
    quiet = exists().where(ScheduledTaskTable.id == schedule_id, ScheduledTaskTable.notify.is_(False))
    found = (
        await db.execute(
            select(
                exists().where(PushDeviceTable.user_id == user_id),
                or_(muted, quiet),
                or_(trial, open_deletion_exists_for(UserTable.id)),
            ).where(UserTable.id == user_id)
        )
    ).first()
    has_phone, switched_off, never = found or (False, False, True)
    if never:
        return "never"
    if not has_phone:
        return "no_phone"
    return "off" if switched_off else None


async def notify(
    db: AsyncSession,
    *,
    user_id: str,
    kind: Kind,
    target_kind: TargetKind,
    target_id: str,
    dedup_key: str,
    conversation_id: str | None = None,
    schedule_id: str | None = None,
    failed: bool = False,
    message: str | None = None,
) -> NotTold | None:
    """Queue one notification, or say why not. The same ``dedup_key`` is told once, ever.

    ``message`` is the agent's own text (``from_agent``); every other kind has a fixed sentence.
    """
    if not settings.push.enabled:
        return "no_phone"
    try:
        # A savepoint: a failure here must not spoil the caller's own transaction.
        async with db.begin_nested():
            refused = await _why_not(
                db, user_id, kind=kind, conversation_id=conversation_id, schedule_id=schedule_id
            )
            if refused:
                return refused
            now = _now()
            await _queue(
                db, user_id=user_id, kind=kind, failed=failed, target_kind=target_kind, target_id=target_id,
                conversation_id=conversation_id, dedup_key=dedup_key,
                send_after=now if target_kind == "schedule" else now + DELAY, created_at=now, message=message,
            )
    except SQLAlchemyError:
        # Without the statement's values: the agent's text would be among them.
        logger.error("notification_queue_failed", "Could not queue a notification", kind=kind,
                     target_id=target_id, exc_info=message is None)
        return "failed"
    return None


async def seen(db: AsyncSession, user_id: str, conversation_id: str) -> None:
    """Take back what was not sent yet of a chat its person is reading: an answer, a question, an
    approval, a word from its agent. With a chat a schedule made, of every chat of that schedule:
    its person is told when they are in none of them.

    The screen says so itself, web or app. An open live stream proves nothing:
    the web follows every answer of the account, also in chats nobody has in
    front. The caller commits.
    """
    # NULL for a chat no schedule made, which equals none.
    schedule = select(ConversationTable.scheduled_task_id).where(ConversationTable.id == conversation_id)
    of_its_schedule = select(ConversationTable.id).where(
        ConversationTable.user_id == user_id, ConversationTable.scheduled_task_id == schedule.scalar_subquery()
    )
    await _drop_seen(db, user_id, or_(
        NotificationTable.conversation_id == conversation_id,
        NotificationTable.conversation_id.in_(of_its_schedule),
    ))


async def seen_workflow(db: AsyncSession, user_id: str, workflow_id: str) -> None:
    """The same for a workflow whose page is in front: what was not sent yet of any of its runs.

    The page shows one run and how the others stand. The caller commits.
    """
    runs = select(WorkflowRunTable.id).where(
        WorkflowRunTable.user_id == user_id, WorkflowRunTable.workflow_id == workflow_id
    )
    await _drop_seen(db, user_id, and_(
        NotificationTable.target_kind == "workflow", NotificationTable.target_id.in_(runs)
    ))


async def _drop_seen(db: AsyncSession, user_id: str, about: ColumnElement[bool]) -> None:
    await db.execute(
        update(NotificationTable)
        .where(
            NotificationTable.user_id == user_id,
            about,
            NotificationTable.status == "pending",
            # Seeing the page does not take an answered question off the other phones.
            NotificationTable.kind != "withdraw",
        )
        .values(status="dropped", error_code="SEEN", message=None)
        .execution_options(synchronize_session=False)
    )


async def no_longer_waiting(db: AsyncSession, target_kind: TargetKind, *target_ids: str) -> None:
    """Take back a "waiting for you": it was answered, or what asked it ended or was deleted."""
    await _take_back(db, NotificationTable.target_kind == target_kind, NotificationTable.target_id.in_(target_ids))


async def conversation_deleted(db: AsyncSession, conversation_id: str) -> None:
    """The same for all that waits in a conversation that is being deleted."""
    await _take_back(db, NotificationTable.conversation_id == conversation_id)


async def _take_back(db: AsyncSession, *which: ColumnElement[bool]) -> None:
    """Drop these questions when they were not sent yet; take those off the phones that were."""
    if not settings.push.enabled:
        return
    try:
        async with db.begin_nested():
            await db.execute(
                update(NotificationTable)
                .where(*which, NotificationTable.kind == "needs_you", NotificationTable.status == "pending")
                .values(status="dropped", error_code="ANSWERED")
                .execution_options(synchronize_session=False)
            )
            await withdraw(db, *which)
    except SQLAlchemyError:
        logger.error("notification_drop_failed", "Could not take back a notification", exc_info=True)


async def withdraw(db: AsyncSession, *which: ColumnElement[bool]) -> None:
    """Queue taking these questions off the phones they stand on, each once, ever.

    Whatever the switches say by now: it stands there. Only a question that was sent, and only
    from the phones that got it and can take it off (``shown``). Each has a tag of its own, so
    however late this reaches a phone, it cannot take off a newer one.
    """
    sent = await db.execute(
        select(NotificationTable.id, NotificationTable.user_id, NotificationTable.target_kind,
               NotificationTable.target_id, NotificationTable.conversation_id, NotificationTable.shown)
        .where(*which, NotificationTable.kind == "needs_you", NotificationTable.status == "sent",
               NotificationTable.shown.is_not(None))
    )
    now = _now()
    for row in sent.all():
        await _queue(
            db, user_id=row.user_id, kind="withdraw", target_kind=row.target_kind, target_id=row.target_id,
            conversation_id=row.conversation_id, dedup_key=f"withdraw:{row.id}", send_after=now, created_at=now,
            shown=row.shown, failed=False,
        )


async def notify_run_ended(db: AsyncSession, run: MessageTable, conversation: ConversationTable | None) -> None:
    """An answer ended, a chat's or a schedule's. A cancelled one was the person's own doing."""
    await no_longer_waiting(db, "run", run.id)
    if conversation is None or run.streaming_status == "cancelled":
        return
    await _notify_answer(db, run.id, user_id=conversation.user_id, conversation_id=conversation.id,
                         schedule_id=run.scheduled_task_id, failed=run.streaming_status == "failed")


async def _notify_answer(
    db: AsyncSession, run_id: str, *, user_id: str, conversation_id: str, schedule_id: str | None, failed: bool
) -> None:
    await notify(
        db,
        user_id=user_id,
        kind="answer",
        target_kind="run",
        target_id=run_id,
        conversation_id=conversation_id,
        schedule_id=schedule_id,
        dedup_key=f"run:{run_id}:done",
        failed=failed,
    )


async def notify_run_given_up(db: AsyncSession, task: ScheduledTaskTable) -> None:
    """A schedule's last run went on for too long and is being stopped: to its owner that is a failure."""
    run_id = task.last_run_message_id
    conversation_id = await db.scalar(select(MessageTable.conversation_id).where(MessageTable.id == run_id))
    if conversation_id is not None:
        await _notify_answer(db, run_id, user_id=task.user_id, conversation_id=conversation_id,
                             schedule_id=task.id, failed=True)


async def notify_schedule_not_started(db: AsyncSession, run: ScheduledTaskRunTable) -> None:
    """A schedule's time came and no answer could begin: there is no chat that would say so."""
    await notify(
        db,
        user_id=run.user_id,
        kind="answer",
        target_kind="schedule",
        target_id=run.task_id,
        schedule_id=run.task_id,
        dedup_key=f"schedule:{run.id}:not_started",
        failed=True,
    )


async def notify_workflow_run(db: AsyncSession, run: WorkflowRunTable) -> None:
    """A workflow's run moved on: it waits for an approval, or it ended.

    ``run.notify`` is the workflow's own switch, as it was when the run started.
    A test run is watched by whoever started it, and a cancelled one was their
    own doing.
    """
    waits, failed = run.status == "waiting", run.status == "failed"
    if not waits:
        await no_longer_waiting(db, "workflow", run.id)
    if run.mode != "live" or not run.notify or not (waits or failed or run.status == "succeeded"):
        return
    await notify(
        db,
        user_id=run.user_id,
        kind="needs_you" if waits else "automation",
        target_kind="workflow",
        target_id=run.id,
        # A run may wait more than once: each time has its own moment.
        dedup_key=f"workflow:{run.id}:{run.updated_at.isoformat() if waits else 'done'}",
        failed=failed,
    )


async def notify_run_waiting(db: AsyncSession, run_id: str, *, pause: int) -> None:
    """A run stopped on an approval or a question, for the ``pause``-th time."""
    if not settings.push.enabled:
        return
    found = (
        await db.execute(
            select(ConversationTable.user_id, ConversationTable.id, MessageTable.scheduled_task_id)
            .join(MessageTable, MessageTable.conversation_id == ConversationTable.id)
            .where(MessageTable.id == run_id)
        )
    ).first()
    if found is None:
        return
    user_id, conversation_id, schedule_id = found
    await notify(
        db,
        user_id=user_id,
        kind="needs_you",
        target_kind="run",
        target_id=run_id,
        conversation_id=conversation_id,
        schedule_id=schedule_id,
        dedup_key=f"run:{run_id}:waits:{pause}",
    )
