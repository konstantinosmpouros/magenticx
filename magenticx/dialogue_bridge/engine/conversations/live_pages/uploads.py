"""The user's uploads a page's manifest names, read from their attachment.

The page points to the upload itself; nothing was copied when it was made. An
upload is found by its attachment id. A forked conversation has copies of its
own of the attachments, under new ids, while the page version it took along
still names the old ones: there the upload is the one with the same name and
the same content. Either way it must belong to the user and be the very bytes
the page was made with.
"""
from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AttachmentTable, ConversationTable, MessageTable
from core.settings import settings
from engine.conversations.attachments import read_blob_part
from schema import PageManifestInput


async def find_upload(db: AsyncSession, user_id: str, conversation_id: str, entry: PageManifestInput) -> str | None:
    """The blob of the upload ``entry`` names, or None when it is gone."""
    owned = (
        select(AttachmentTable.blob_id)
        .join(MessageTable, MessageTable.id == AttachmentTable.message_id)
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(ConversationTable.user_id == user_id, AttachmentTable.origin == "upload",
               AttachmentTable.content_sha256 == entry.sha256, AttachmentTable.blob_id.is_not(None))
        .limit(1)
    )
    blob_id = await db.scalar(owned.where(AttachmentTable.id == entry.attachment_id))
    if blob_id is None:
        blob_id = await db.scalar(owned.where(
            MessageTable.conversation_id == conversation_id, AttachmentTable.workspace_name == entry.name))
    return blob_id


async def read_upload(db: AsyncSession, blob_id: str, start: int, end: int) -> AsyncIterator[bytes]:
    """The bytes ``start``..``end`` (both included) of an upload, a chunk at a time.

    The connection goes back to the pool between chunks, so a slow reader never
    holds one.
    """
    position = start
    while position <= end:
        chunk = await read_blob_part(db, blob_id, position, min(settings.attachments.stream_chunk_bytes,
                                                                end - position + 1))
        await db.rollback()
        if not chunk:
            break
        yield chunk
        position += len(chunk)


__all__ = ["find_upload", "read_upload"]
