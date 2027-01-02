"""Gathers what a conversation PDF needs, in bounded memory, and has it drawn.

The messages of the chosen scope with their runs' events, the bytes of the
pictures they show (one at a time, each made small before the next is read),
the sources they cite, how their workflows and schedules stand now, the
reader's language and time zone, and the diagrams the client drew: no Mermaid
runs here, so the client asks which diagrams the scope holds
(:func:`scope_diagrams`) and sends a PNG of each with the export.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
from collections.abc import Iterable, Iterator
from datetime import UTC
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer, selectinload
from sqlalchemy.orm.attributes import set_committed_value

from core.database import AttachmentTable, ConversationTable, MessageTable, UserTable
from core.logging import get_logger
from engine.account.preferences import load_ui_language
from engine.conversations.attachments import read_blob_part
from engine.conversations.conversations import is_shareable
from engine.conversations.share_pdf.blocks import diagram_id
from engine.conversations.share_pdf.document import Material, render_conversation_pdf
from engine.conversations.share_pdf.markdown import diagrams_in, read_markdown
from engine.conversations.share_pdf.parts import Interjection, TextPart
from engine.conversations.share_pdf.pictures import Picture, load_diagram, load_picture
from engine.conversations.share_pdf.present import load_present
from engine.conversations.share_pdf.scope import PdfExportMode, conversation_turns, select_scoped_messages
from engine.conversations.share_pdf.words import Words
from engine.conversations.sources import fetch_conversation_sources
from engine.conversations.thumbnails import is_image_thumbnailable
from schema import PDF_DIAGRAMS_MAX, PdfDiagram, PdfDiagramImage, normalize_ui_language
from schema.base import known_time_zone
from utils.citations import has_citation_markers

logger = get_logger(__name__)

#: The most pictures one document shows, the largest file each may be, and what they may weigh together.
#: One over a limit keeps its place as a file chip.
_MOST_PICTURES = 80
_PICTURE_BYTES = 20 * 1024 * 1024
_ALL_PICTURES_BYTES = 160 * 1024 * 1024


async def load_scope(
    db: AsyncSession, conversation: ConversationTable, message_id: str, mode: PdfExportMode, branch_path: list[str] | None
) -> list[MessageTable]:
    """The export's messages with their files' rows and their events; empty when the message is not in the conversation.

    Never a file's bytes, and only the scope's events: another branch's can be as large as the document itself.
    """
    await db.execute(
        select(ConversationTable)
        .options(
            selectinload(ConversationTable.agent),
            selectinload(ConversationTable.messages).options(
                defer(MessageTable.raw_events), selectinload(MessageTable.attachments)
            ),
        )
        .where(ConversationTable.id == conversation.id)
        .execution_options(populate_existing=True)
    )
    messages = select_scoped_messages(conversation, message_id, mode, branch_path)
    if messages:
        rows = await db.execute(
            select(MessageTable.id, MessageTable.raw_events).where(MessageTable.id.in_([message.id for message in messages]))
        )
        events = {row.id: row.raw_events for row in rows}
        for message in messages:
            set_committed_value(message, "raw_events", events.get(message.id))
    return messages


def _diagram_sources(messages: list[MessageTable]) -> Iterator[str]:
    for turn in conversation_turns(messages):
        for part in turn.parts:
            if isinstance(part, (TextPart, Interjection)) and "mermaid" in part.text.lower():
                for diagram in diagrams_in(read_markdown(part.text).blocks):
                    yield diagram.text


def scope_diagrams(messages: list[MessageTable]) -> list[PdfDiagram]:
    """The Mermaid diagrams of the scope in reading order, each once: what the client draws before it exports."""
    found: dict[str, str] = {}
    for source in _diagram_sources(messages):
        found.setdefault(diagram_id(source), source)
    return [PdfDiagram(id=key, source=source) for key, source in list(found.items())[:PDF_DIAGRAMS_MAX]]


def _drawn_diagrams(sent: Iterable[PdfDiagramImage], known: set[str]) -> dict[str, Picture]:
    """The client's drawings that are really a PNG of one of these diagrams. The others are left
    out, and the document shows those diagrams' text: one bad picture never costs the export."""
    pictures: dict[str, Picture] = {}
    refused = 0
    for diagram in sent:
        picture = None
        if diagram.id in known and diagram.id not in pictures:
            try:
                picture = load_diagram(base64.b64decode(diagram.data, validate=True))
            except (binascii.Error, ValueError):
                picture = None
        if picture is None:
            refused += 1
        else:
            pictures[diagram.id] = picture
    if refused:
        logger.warning("pdf_diagrams_refused", "Some diagram pictures of a PDF export were not used", refused=refused)
    return pictures


async def _load_pictures(db: AsyncSession, messages: list[MessageTable]) -> dict[str, Picture]:
    """The scope's pictures by attachment id, each made page-sized before the next is read."""
    wanted: list[AttachmentTable] = [
        item for message in messages for item in message.attachments or []
        if is_shareable(item) and item.blob_id and is_image_thumbnailable(item.mime_type or "", item.file_name or "")
    ]
    pictures: dict[str, Picture] = {}
    read = 0
    for item in wanted[:_MOST_PICTURES]:
        if (item.size_bytes or 0) > _PICTURE_BYTES or read >= _ALL_PICTURES_BYTES:
            continue
        raw = await read_blob_part(db, item.blob_id, 0, _PICTURE_BYTES + 1)
        read += len(raw)
        picture = await asyncio.to_thread(load_picture, raw) if 0 < len(raw) <= _PICTURE_BYTES else None
        if picture is not None:
            pictures[item.id] = picture
    return pictures


async def _reader_words(db: AsyncSession, user_id: str) -> Words:
    """The document's words: the language the person chose, else their browser's, on their own clock when it is known."""
    row = (await db.execute(select(UserTable.locale, UserTable.time_zone).where(UserTable.id == user_id))).first()
    language = await load_ui_language(db, user_id) or normalize_ui_language(row.locale if row else None)
    zone = known_time_zone(row.time_zone) if row else None
    return Words(language, ZoneInfo(zone) if zone else UTC)


async def export_pdf(
    db: AsyncSession, user_id: str, conversation: ConversationTable, messages: list[MessageTable],
    diagrams: list[PdfDiagramImage],
) -> bytes:
    """The PDF of the scope's messages (:func:`load_scope`), drawn off the event loop."""
    sources = (
        {source.id: source for source in await fetch_conversation_sources(user_id, conversation.id)}
        if has_citation_markers(message.content for message in messages)
        else {}
    )
    words = await _reader_words(db, user_id)
    pictures = await _load_pictures(db, messages)
    turns = await asyncio.to_thread(conversation_turns, messages)
    present = await load_present(db, user_id, [part for turn in turns for part in turn.parts], words)

    def draw() -> bytes:
        known = {diagram_id(source) for source in _diagram_sources(messages)} if diagrams else set()
        return render_conversation_pdf(
            conversation, messages, Material(words, sources, pictures, _drawn_diagrams(diagrams, known), present)
        )

    return await asyncio.to_thread(draw)


__all__ = ["export_pdf", "load_scope", "scope_diagrams"]
