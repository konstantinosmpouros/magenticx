"""What the UI sees of a schedule: its row among the chats and its runs, and both live.

A schedule's row leads to the conversation of its newest run that has one, and
says of that conversation what a chat's own row would. A run says how it went
through the answer it made, so nothing here is kept in step with a run: it is
read when it is asked for, a few queries for any number of schedules.

Whatever changes a schedule or the conversation its row leads to tells the
person's other screens (``tell_schedules``), over the stream their list already
follows. An extra, like every live frame: a failure is logged and the change
that caused it stands.
"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence

from sqlalchemy import Row, Select, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

# A module object: the run manager tells of its runs through this module
# (engine.conversations.live_rows), so a ``from`` import would be circular.
import engine.inference.runs.manager as run_manager
from core.database import ConversationTable, MessageTable, ScheduledTaskRunTable, ScheduledTaskTable
from core.logging import get_logger
from engine.inference.channel import publish_scheduled_task
from engine.inference.runs.state import ACTIVE_RUN_STATUSES
from schema import ConversationSummary, ScheduledTaskOut, ScheduledTaskRunOut

logger = get_logger(__name__)


def last_run_result(out: ScheduledTaskOut) -> str | None:
    """How a schedule's last run went. Its row says "running" from the start on: the end is in the answer it wrote."""
    return out.lastRunStatus if out.lastRunStatus in ("failed", "skipped") else out.liveStatus or out.lastRunStatus


async def scheduled_tasks_out(db: AsyncSession, tasks: Sequence[ScheduledTaskTable]) -> list[ScheduledTaskOut]:
    """The schedules as the API gives them, in the order given."""
    task_ids = [task.id for task in tasks]
    if not task_ids:
        return []
    latest = {row.task_id: row for row in await db.execute(_latest_conversations(task_ids))}
    nested = await _nested(db, task_ids)
    return [_task_out(task, latest.get(task.id), nested.get(task.id, [])) for task in tasks]


def task_runs_query(task_id: str) -> Select:
    """A schedule's runs, newest first, each with the answer it made (``task_run_out`` reads a row)."""
    run = ScheduledTaskRunTable
    return (
        select(
            run.id, run.task_id, run.message_id, run.by_hand, run.outcome, run.error, run.created_at,
            MessageTable.conversation_id, MessageTable.streaming_status, MessageTable.error_message,
        )
        .outerjoin(MessageTable, MessageTable.id == run.message_id)
        .where(run.task_id == task_id)
        .order_by(run.created_at.desc(), run.id.desc())
    )


def task_run_out(row: Row) -> ScheduledTaskRunOut:
    """One row of ``task_runs_query`` as the API gives it."""
    if row.outcome != "started":
        status = row.outcome
    elif row.streaming_status in ACTIVE_RUN_STATUSES:
        status = "waiting" if _waits(row.message_id, row.streaming_status) else "running"
    else:
        status = row.streaming_status
    return ScheduledTaskRunOut(
        id=row.id,
        taskId=row.task_id,
        conversationId=row.conversation_id,
        messageId=row.message_id,
        byHand=row.by_hand,
        startedAt=row.created_at,
        status=status,
        error=row.error or row.error_message,
    )


async def tell_schedules(db: AsyncSession, *task_ids: str | None) -> None:
    """Tell their owner's screens how these schedules now are. ``None`` among them is passed over."""
    ids = {task_id for task_id in task_ids if task_id}
    if not ids:
        return
    try:
        tasks = list(await db.scalars(select(ScheduledTaskTable).where(ScheduledTaskTable.id.in_(ids))))
        for task, out in zip(tasks, await scheduled_tasks_out(db, tasks), strict=True):
            await publish_scheduled_task(task.user_id, out)
    except (SQLAlchemyError, OSError):
        logger.warning("live_schedule_failed", "Could not tell the screens of a schedule", task_ids=sorted(ids),
                       exc_info=True)


async def tell_schedule_of(db: AsyncSession, conversation: ConversationTable) -> None:
    """A conversation changed: tell of the schedule whose row shows it, if one does."""
    try:
        task_id = await schedule_of(db, conversation)
    except (SQLAlchemyError, OSError):
        logger.warning("live_schedule_failed", "Could not tell the screens of a schedule",
                       conversation_id=conversation.id, exc_info=True)
        return
    await tell_schedules(db, task_id)


async def schedule_of(db: AsyncSession, conversation: ConversationTable) -> str | None:
    """The schedule whose row shows this conversation: its own, or its parent's for a nested one."""
    if conversation.nested_parent_id is None:
        return conversation.scheduled_task_id
    return await db.scalar(
        select(ConversationTable.scheduled_task_id).where(ConversationTable.id == conversation.nested_parent_id)
    )


def _latest_conversations(task_ids: list[str]) -> Select:
    """Each schedule's newest run that has a conversation, with that conversation.

    A run that could not start has no message and is passed over; a deleted
    conversation took its runs with it.
    """
    newest = aliased(ScheduledTaskRunTable)
    newest_id = (
        select(newest.id)
        .where(newest.task_id == ScheduledTaskTable.id, newest.message_id.is_not(None))
        .order_by(newest.created_at.desc(), newest.id.desc())
        .limit(1)
        .correlate(ScheduledTaskTable)
        .scalar_subquery()
    )
    return (
        select(
            ScheduledTaskTable.id.label("task_id"),
            MessageTable.id.label("message_id"),
            MessageTable.streaming_status,
            ConversationTable.id.label("conversation_id"),
            ConversationTable.is_unread,
            ConversationTable.updated_at,
        )
        .select_from(ScheduledTaskTable)
        .join(ScheduledTaskRunTable, ScheduledTaskRunTable.id == newest_id)
        .join(MessageTable, MessageTable.id == ScheduledTaskRunTable.message_id)
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(ScheduledTaskTable.id.in_(task_ids))
    )


async def _nested(db: AsyncSession, task_ids: list[str]) -> dict[str, list[ConversationSummary]]:
    """The conversations nested under any of each schedule's own, oldest first."""
    parent = aliased(ConversationTable)
    rows = await db.execute(
        select(parent.scheduled_task_id, ConversationTable)
        .join(parent, parent.id == ConversationTable.nested_parent_id)
        .where(parent.scheduled_task_id.in_(task_ids), ConversationTable.is_archived.is_(False))
        .options(selectinload(ConversationTable.agent))
        .order_by(ConversationTable.created_at, ConversationTable.id)
    )
    nested: dict[str, list[ConversationSummary]] = defaultdict(list)
    for task_id, conversation in rows:
        nested[task_id].append(ConversationSummary.model_validate(conversation))
    return nested


def _task_out(task: ScheduledTaskTable, latest: Row | None, nested: list[ConversationSummary]) -> ScheduledTaskOut:
    used = [task.created_at, task.last_run_at]
    about_latest = {}
    if latest is not None:
        used.append(latest.updated_at)
        about_latest = {
            "lastRunMessageId": latest.message_id,
            "lastRunConversationId": latest.conversation_id,
            "liveStatus": latest.streaming_status,
            "isUnread": latest.is_unread,
            "isWaiting": _waits(latest.message_id, latest.streaming_status),
        }
    return ScheduledTaskOut.model_validate(task).model_copy(
        update={**about_latest, "usedAt": max(moment for moment in used if moment), "nested": nested}
    )


def _waits(message_id: str, streaming_status: str | None) -> bool:
    """Whether this run is paused on an approval, which only the run manager knows.

    The status is asked too: a run stopped while it waited still counts as paused there for a moment.
    """
    return (
        streaming_status in ACTIVE_RUN_STATUSES
        and run_manager.inference_run_manager.pending_interrupts(message_id) > 0
    )


__all__ = [
    "schedule_of",
    "last_run_result",
    "scheduled_tasks_out",
    "task_run_out",
    "task_runs_query",
    "tell_schedule_of",
    "tell_schedules",
]
