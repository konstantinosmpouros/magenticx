"""Pre-render documents' first pages when a run ends, so a PDF, Word or
PowerPoint file's card shows its page at once instead of on first view.

A run-finished hook (``engine.inference.runs.finish``): after the answer's
terminal frame is out, it starts a background task and returns, so the reply,
the composer's queued message and the task wake-ups never wait on it. The task
renders, one file at a time, the documents on the answer (the files the agent
presented) and on the user message it answered (the user's uploads), through
:func:`engine.conversations.thumbnails.warm_page_thumbnail` — the thumbnail
route's own owner check, size bounds, render slots and cache. Office files are
converted in the sandbox box exactly as their first view would have done, so
the warm-up moves that work earlier; it adds none.

Fail-open: anything that does not render is left to the route, which renders
it on view as before. Images, text heads and workbook grids are cheap and are
not pre-rendered.
"""
from __future__ import annotations

import asyncio
from typing import Callable

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AttachmentTable, ConversationTable, MessageTable
from core.logging import get_logger
from engine.conversations.thumbnails import is_image_thumbnailable, page_source, warm_page_thumbnail
from engine.inference.runs.finish import register_run_finished_hook

logger = get_logger(__name__)

#: At most this many documents are pre-rendered per run; the rest render on view.
MAX_WARM_PER_RUN = 12

#: Warm-ups in flight, held so the event loop does not drop them.
_warmups: set[asyncio.Task[None]] = set()


async def _documents_to_warm(db: AsyncSession, run_id: str) -> list[tuple[str, str]]:
    """``(user_id, attachment_id)`` of the documents on the answer and on the
    user message it answered, answer first."""
    run = await db.get(MessageTable, run_id)
    if run is None:
        return []
    message_ids = [run.id] + ([run.parent_message_id] if run.parent_message_id else [])
    rows = (
        await db.execute(
            select(
                ConversationTable.user_id,
                AttachmentTable.id,
                AttachmentTable.message_id,
                AttachmentTable.file_name,
                AttachmentTable.mime_type,
            )
            .join(MessageTable, MessageTable.id == AttachmentTable.message_id)
            .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
            .where(AttachmentTable.message_id.in_(message_ids))
        )
    ).all()
    found = [
        (row.message_id != run.id, str(row.user_id), str(row.id))
        for row in rows
        if not is_image_thumbnailable(row.mime_type or "", row.file_name or "")
        and page_source(row.mime_type or "", row.file_name or "") is not None
    ]
    found.sort(key=lambda item: item[0])  # the answer's files first
    return [(user_id, attachment_id) for _, user_id, attachment_id in found]


async def warm_run_documents(run_id: str, session_factory: Callable[[], AsyncSession]) -> int:
    """Pre-render the first pages of a finished run's documents; how many were rendered."""
    rendered = 0
    try:
        async with session_factory() as db:
            targets = await _documents_to_warm(db, run_id)
            for user_id, attachment_id in targets[:MAX_WARM_PER_RUN]:
                if await warm_page_thumbnail(db, user_id, attachment_id):
                    rendered += 1
    except (SQLAlchemyError, OSError):
        # The database went away mid-way: the rest render on view.
        logger.warning("thumbnail_warmup_failed", "Pre-rendering a run's document pages failed",
                       exc_info=True, run_id=run_id)
        return rendered
    if rendered:
        logger.info("thumbnail_warmup_done", "Pre-rendered a run's document pages", run_id=run_id,
                    rendered=rendered)
    return rendered


async def on_run_finished(run_id: str, session_factory: Callable[[], AsyncSession]) -> None:
    """The run-finished hook: start the warm-up and return at once."""
    task = asyncio.create_task(warm_run_documents(run_id, session_factory))
    _warmups.add(task)
    task.add_done_callback(_warmups.discard)


async def cancel_thumbnail_warmups() -> None:
    """Stop the warm-ups still running (shutdown); their files render on view."""
    tasks = list(_warmups)
    for task in tasks:
        task.cancel()
    if tasks:
        await asyncio.gather(*tasks, return_exceptions=True)


register_run_finished_hook(on_run_finished)


__all__ = ["MAX_WARM_PER_RUN", "cancel_thumbnail_warmups", "on_run_finished", "warm_run_documents"]
