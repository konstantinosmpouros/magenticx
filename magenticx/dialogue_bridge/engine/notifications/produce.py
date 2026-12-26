"""Noting that a person should be told, in the transaction that made it true.

Each fact writes one ``notifications`` row, sent at once or, for a chat, a few
seconds later (``engine.notifications.sender``). Nothing is written for a person who would not
be told anyway: no phone, its switch off, an account waiting for its deletion.

Telling is an extra: a failure here is logged and never stops what it tells of.
The caller commits.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

from sqlalchemy import exists, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import (
    ConversationTable,
    MessageTable,
    NotificationTable,
    PushDeviceTable,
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

Kind = Literal["needs_you", "answer", "automation"]
TargetKind = Literal["run", "task", "workflow"]

#: How long a chat's notification waits first: answered or seen meanwhile, it is not sent.
#: A schedule's or a workflow's goes at once: nobody sits in front of those.
DELAY = timedelta(seconds=10)


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def _wanted(
    db: AsyncSession, user_id: str, *, kind: Kind, conversation_id: str | None, schedule_id: str | None
) -> bool:
    """Whether this person has a phone, wants to be told of this, and it is no "Try it" trial of theirs.

    What waits for them has one switch, wherever it waits; what ended has the
    one of where it ran.
    """
    if kind == "needs_you":
        switch = UserPreferencesTable.notify_questions
    elif kind == "automation":
        switch = UserPreferencesTable.notify_workflows
    elif schedule_id:
        switch = UserPreferencesTable.notify_schedules
    else:
        switch = UserPreferencesTable.notify_answers
    trial = exists().where(ConversationTable.id == conversation_id, ConversationTable.is_trial.is_(True))
    muted = exists().where(UserPreferencesTable.user_id == user_id, switch.is_(False))
    quiet = exists().where(ScheduledTaskTable.id == schedule_id, ScheduledTaskTable.notify.is_(False))
    return bool(
        await db.scalar(
            select(UserTable.id).where(
                UserTable.id == user_id,
                exists().where(PushDeviceTable.user_id == user_id),
                ~muted,
                ~trial,
                ~quiet,
                ~open_deletion_exists_for(UserTable.id),
            )
        )
    )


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
) -> None:
    """Queue one notification. The same ``dedup_key`` is told once, ever."""
    if not settings.push.enabled:
        return
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    try:
        # A savepoint: a failure here must not spoil the caller's own transaction.
        async with db.begin_nested():
            if not await _wanted(
                db, user_id, kind=kind, conversation_id=conversation_id, schedule_id=schedule_id
            ):
                return
            now = _now()
            at_once = schedule_id is not None or target_kind == "workflow"
            await db.execute(
                insert(NotificationTable)
                .values(
                    id=gen_uuid(), user_id=user_id, kind=kind, failed=failed, target_kind=target_kind,
                    target_id=target_id, conversation_id=conversation_id, dedup_key=dedup_key,
                    status="pending", attempts=0, send_after=now if at_once else now + DELAY, created_at=now,
                )
                .on_conflict_do_nothing(index_elements=["dedup_key"])
            )
    except SQLAlchemyError:
        logger.error("notification_queue_failed", "Could not queue a notification", kind=kind,
                     target_id=target_id, exc_info=True)


async def seen(db: AsyncSession, user_id: str, conversation_id: str) -> None:
    """Take back what was not sent yet of a chat its person is reading: an answer, a question, an approval.

    The screen says so itself, web or app. An open live stream proves nothing:
    the web follows every answer of the account, also in chats nobody has in
    front. A schedule's chat is not quieted: it is told in any case.
    The caller commits.
    """
    scheduled = exists().where(
        MessageTable.id == NotificationTable.target_id, MessageTable.scheduled_task_id.is_not(None)
    )
    await db.execute(
        update(NotificationTable)
        .where(
            NotificationTable.user_id == user_id,
            NotificationTable.conversation_id == conversation_id,
            NotificationTable.status == "pending",
            ~scheduled,
        )
        .values(status="dropped", error_code="SEEN")
        .execution_options(synchronize_session=False)
    )


async def no_longer_waiting(db: AsyncSession, target_kind: TargetKind, target_id: str) -> None:
    """Take back a "waiting for you" that was not sent yet: it was answered, or it ended."""
    if not settings.push.enabled:
        return
    try:
        async with db.begin_nested():
            await db.execute(
                update(NotificationTable)
                .where(
                    NotificationTable.target_kind == target_kind,
                    NotificationTable.target_id == target_id,
                    NotificationTable.kind == "needs_you",
                    NotificationTable.status == "pending",
                )
                .values(status="dropped", error_code="ANSWERED")
            )
    except SQLAlchemyError:
        logger.error("notification_drop_failed", "Could not take back a notification", target_id=target_id,
                     exc_info=True)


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
