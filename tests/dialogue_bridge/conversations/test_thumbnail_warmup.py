"""Pre-rendering documents' first pages when a run ends
(engine.conversations.thumbnail_warmup).

The database, the owner join and PDFium are real. Pinned:

* the run-finished hook is registered and returns at once (the work runs in a
  background task), so nothing at the end of a run waits on it;
* the documents on the answer and on the user message it answered are
  rendered once into ``attachment_thumbnails``; images, workbooks and other
  conversations' files are left alone; a second pass renders nothing;
* a file that does not render (a broken PDF) is skipped, never raised.
"""
from __future__ import annotations

import asyncio
import hashlib
import io

from PIL import Image
from sqlalchemy import func, select

from core.database import AttachmentTable, AttachmentThumbnailTable, BlobTable, ConversationTable, MessageTable
from engine.conversations import thumbnail_warmup
from engine.inference.runs import finish


def _pdf() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (595, 842), (30, 90, 200)).save(out, format="PDF", resolution=72)
    return out.getvalue()


def _png() -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (40, 40), (200, 0, 0)).save(out, format="PNG")
    return out.getvalue()


def _attachment(message_id: str, name: str, mime: str, data: bytes) -> AttachmentTable:
    return AttachmentTable(message_id=message_id, file_name=name, mime_type=mime, size_bytes=len(data),
                           content_sha256=hashlib.sha256(data).hexdigest(), blob=BlobTable(data=data))


async def _run_with_files(session_factory, user, agent, *, answer_files, upload_files) -> str:
    async with session_factory() as s:
        conv = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="t",
                                 is_private=False)
        s.add(conv)
        await s.flush()
        question = MessageTable(conversation_id=conv.id, sender="user", content="q")
        s.add(question)
        await s.flush()
        answer = MessageTable(conversation_id=conv.id, sender="ai", content="a",
                              parent_message_id=question.id)
        s.add(answer)
        await s.flush()
        for name, mime, data in upload_files:
            s.add(_attachment(question.id, name, mime, data))
        for name, mime, data in answer_files:
            s.add(_attachment(answer.id, name, mime, data))
        await s.commit()
        return answer.id


async def _cached_pages(session_factory) -> int:
    async with session_factory() as s:
        return (await s.execute(select(func.count()).select_from(AttachmentThumbnailTable))).scalar_one()


def test_the_warm_up_is_a_registered_run_finished_hook():
    assert thumbnail_warmup.on_run_finished in finish._run_finished_hooks


async def test_the_hook_returns_at_once_and_renders_in_the_background(
    session_factory, seeded_user, seeded_agent
):
    run_id = await _run_with_files(session_factory, seeded_user, seeded_agent,
                                   answer_files=[("report.pdf", "application/pdf", _pdf())], upload_files=[])

    await thumbnail_warmup.on_run_finished(run_id, session_factory)
    assert await _cached_pages(session_factory) == 0  # not done inside the hook
    await asyncio.gather(*list(thumbnail_warmup._warmups))

    assert await _cached_pages(session_factory) == 1


async def test_the_answers_and_the_uploads_documents_are_rendered_once(
    session_factory, seeded_user, seeded_agent
):
    run_id = await _run_with_files(
        session_factory, seeded_user, seeded_agent,
        answer_files=[
            ("report.pdf", "application/pdf", _pdf()),
            ("photo.png", "image/png", _png()),
            ("data.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", b"PK\x03\x04"),
        ],
        upload_files=[("brief.pdf", "application/pdf", _pdf())],
    )
    # Another conversation's document is never touched.
    await _run_with_files(session_factory, seeded_user, seeded_agent,
                          answer_files=[("other.pdf", "application/pdf", _pdf())], upload_files=[])

    assert await thumbnail_warmup.warm_run_documents(run_id, session_factory) == 2
    assert await _cached_pages(session_factory) == 2
    # Already cached: nothing to do the second time.
    assert await thumbnail_warmup.warm_run_documents(run_id, session_factory) == 0


async def test_a_file_that_does_not_render_is_skipped_not_raised(session_factory, seeded_user, seeded_agent):
    run_id = await _run_with_files(
        session_factory, seeded_user, seeded_agent,
        answer_files=[("broken.pdf", "application/pdf", b"%PDF-1.7 not really"),
                      ("good.pdf", "application/pdf", _pdf())],
        upload_files=[],
    )

    assert await thumbnail_warmup.warm_run_documents(run_id, session_factory) == 1


async def test_an_unknown_run_renders_nothing(session_factory):
    assert await thumbnail_warmup.warm_run_documents("no-such-run", session_factory) == 0
