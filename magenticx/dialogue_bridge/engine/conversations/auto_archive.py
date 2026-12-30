"""Auto-archive: once a day, one statement archives every user's unused chats.

Each user chooses how long a chat may stay with nothing new in it (Settings →
Data controls: never, or 1, 3 or 6 months; 1 until they choose). One job for
all of them, so a user costs nothing here and a restart loses nothing: a pass
only looks at the clock and the rows, and running it twice changes nothing.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, exists, func, or_, select, update
from sqlalchemy.exc import SQLAlchemyError

from core.database import ConversationTable, ScheduledTaskTable, SessionLocal, UserPreferencesTable
from core.logging import get_logger
from schema import AUTO_ARCHIVE_DEFAULT_MONTHS, AUTO_ARCHIVE_MONTHS

logger = get_logger(__name__)

_DAYS_PER_MONTH = 30
_INTERVAL_SECONDS = 24 * 3600
#: A pass that could not reach the database is tried again this soon.
_RETRY_SECONDS = 300


async def archive_unused_chats() -> int:
    """Archive every chat left alone longer than its owner chose; return how many.

    Left where they are: a pinned chat, one with an answer running or messages
    waiting, one a schedule still writes in, and a nested one (it is out of sight
    with its parent, and using it counts as using that). A chat in one of the user's
    groups goes like any other, and comes back to its group. Unarchiving a chat counts as using
    it (the ORM moves ``updated_at``), so it is not archived again the next day.
    """
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    chosen = func.coalesce(
        select(UserPreferencesTable.auto_archive_months)
        .where(UserPreferencesTable.user_id == ConversationTable.user_id)
        .scalar_subquery(),
        AUTO_ARCHIVE_DEFAULT_MONTHS,
    )
    unused = or_(*(
        and_(chosen == months, ConversationTable.updated_at < now - timedelta(days=_DAYS_PER_MONTH * months))
        for months in AUTO_ARCHIVE_MONTHS if months
    ))
    statement = (
        update(ConversationTable)
        .where(
            ConversationTable.is_archived.is_(False),
            ConversationTable.is_private.is_(False),
            ConversationTable.is_trial.is_(False),
            ConversationTable.is_pinned.is_(False),
            ConversationTable.nested_parent_id.is_(None),
            ConversationTable.active_assistant_message_id.is_(None),
            ConversationTable.queued_messages.is_(None),
            ~exists().where(
                ScheduledTaskTable.conversation_id == ConversationTable.id,
                ScheduledTaskTable.status.in_(("active", "paused")),
            ),
            unused,
        )
        # The two dates are kept as they are: archiving is not activity.
        .values(
            is_archived=True,
            archived_at=now,
            updated_at=ConversationTable.updated_at,
            last_message_at=ConversationTable.last_message_at,
        )
        .execution_options(synchronize_session=False)
    )
    async with SessionLocal() as session:
        result = await session.execute(statement)
        await session.commit()
    return result.rowcount or 0


async def run_auto_archive(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan): a pass at boot, then one a day until ``stop_event``."""
    while not stop_event.is_set():
        wait = _INTERVAL_SECONDS
        try:
            archived = await archive_unused_chats()
            logger.info("auto_archive_finished", "Archived the chats left unused", count=archived)
        except SQLAlchemyError as exc:
            logger.warning("auto_archive_failed", "Could not archive unused chats; retrying later",
                           error_type=type(exc).__name__)
            wait = _RETRY_SECONDS
        except Exception:
            # Logged, never raised: a loop that dies would stop archiving silently.
            logger.error("auto_archive_unexpected_error", "Unexpected error in auto-archive", exc_info=True)
            wait = _RETRY_SECONDS
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=wait)
        except asyncio.TimeoutError:
            pass
