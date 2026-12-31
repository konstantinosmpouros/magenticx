"""Tells every screen of a person that a conversation's row in their list changed.

Written down wherever a row changes: an answer begins, waits or ends, and a
rename, pin, archive, read mark or delete made on any device. The frame carries
the row as it now is, so a screen puts it in its list without asking again
(``engine.inference.channel``: the person's stream).

An extra, like every live frame: a failure is logged there and the change that
caused it stands. A private or trial conversation is in no list, so it is never
told. A conversation a schedule made, or one nested under it, changes that
schedule's row too, so it is told with it.
"""
from __future__ import annotations

from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession, async_object_session
from sqlalchemy.orm import selectinload

# A module object: the run manager imports this module, and that one asks the manager
# which runs wait, so a ``from`` import would be circular.
import engine.automation.scheduled_task_views as schedule_views
from core.database import ConversationTable, MessageTable
from core.logging import get_logger
from engine.inference.channel import publish_row
from engine.inference.runs.finish import register_run_finished_hook
from schema import ConversationSummary

logger = get_logger(__name__)


async def tell_screens(conversation: ConversationTable) -> ConversationSummary:
    """Tell the owner's screens of this row, and return it as the routes answer it."""
    row = ConversationSummary.model_validate(conversation)
    await publish_row(conversation.user_id, row)
    db = async_object_session(conversation)
    if db is not None:
        await schedule_views.tell_schedule_of(db, conversation)
    return row


async def tell_screens_of_run(
    run_id: str, session_factory: Callable[[], AsyncSession], *, waiting: bool = False
) -> None:
    """Tell them of the conversation a run belongs to: it ended, waits for the person, or goes on."""
    try:
        async with session_factory() as db:
            conversation = await db.scalar(
                select(ConversationTable)
                .join(MessageTable, MessageTable.conversation_id == ConversationTable.id)
                .where(MessageTable.id == run_id)
                .options(selectinload(ConversationTable.agent))
            )
            if conversation is not None:
                await publish_row(
                    conversation.user_id, ConversationSummary.model_validate(conversation), waiting=waiting
                )
                await schedule_views.tell_schedule_of(db, conversation)
    except (SQLAlchemyError, OSError):
        logger.warning("live_row_failed", "Could not tell the screens of a conversation", run_id=run_id, exc_info=True)


register_run_finished_hook(tell_screens_of_run)


__all__ = ["tell_screens", "tell_screens_of_run"]
