"""GET /v1/attachments/thumbnail/{user_id}/{attachment_id} for documents: a
PDF / Word / PowerPoint file's first page as a picture, and a workbook's
top-left corner as a grid.

The database, the owner join, PDFium (pypdfium2), Pillow and openpyxl are
real; only the agents service (the sandbox box's Office → PDF conversion) is
faked. Pinned:

* ``kind=image`` on a PDF: page 1 as a WebP whose longest edge is the clamped
  ``w``; rendered once and kept in ``attachment_thumbnails`` (one row per
  attachment), every width cut from it; strong ETag + 304;
* on a .docx / .pptx: page 1 of the PDF the preview route uses — converted in
  the box once, cached in ``attachment_pdf_previews`` and reused by the
  preview route; the box down is its structured 503, nothing cached; a
  workbook, a .doc and a broken or locked PDF are refused (415), too many
  pages is a 413;
* ``kind=grid`` on an .xlsx: the first sheet's first 8 rows × 5 columns as
  JSON, formulas never evaluated, long cells cut, trailing blanks dropped;
  .xls / .ods / a non-workbook are 415; a zip bomb is a 413 from its
  directory; another user's file is a 404 for every kind.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import io
import zipfile

import httpx
import pytest
from openpyxl import Workbook
from openpyxl.xml import DEFUSEDXML
from PIL import Image
from sqlalchemy import func, select

from core.database import (
    AttachmentPdfPreviewTable,
    AttachmentTable,
    AttachmentThumbnailTable,
    BlobTable,
    ConversationTable,
    MessageTable,
)
from core.settings import settings
from engine.conversations.thumbnail_render import cell_text

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _url(user_id: str, attachment_id: str) -> str:
    return f"/v1/attachments/thumbnail/{user_id}/{attachment_id}"


def _office_upstream(user_id: str, conversation_id: str) -> str:
    return f"/users/{user_id}/conversations/{conversation_id}/office-preview"


def _pdf(size: tuple[int, int] = (595, 842), pages: int = 1) -> bytes:
    """A real PDF (Pillow writes one page per image, at 72 dpi: points = px)."""
    first, *rest = [Image.new("RGB", size, (30, 90, 200)) for _ in range(pages)]
    out = io.BytesIO()
    first.save(out, format="PDF", resolution=72, save_all=True, append_images=rest)
    return out.getvalue()


def _xlsx(rows: list[list[object]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    for row in rows:
        sheet.append(row)
    workbook.create_sheet("Second").append(["never", "shown"])
    out = io.BytesIO()
    workbook.save(out)
    return out.getvalue()


async def _conversation(session_factory, user_id: str, agent) -> str:
    async with session_factory() as s:
        conv = ConversationTable(user_id=user_id, agent_id=agent.id, agent_name=agent.name, title="t",
                                 is_private=False)
        s.add(conv)
        await s.commit()
        return conv.id


async def _attachment(session_factory, conversation_id: str, *, name: str, mime: str, data: bytes) -> str:
    async with session_factory() as s:
        message = MessageTable(conversation_id=conversation_id, sender="user", content=name)
        s.add(message)
        await s.flush()
        attachment = AttachmentTable(
            message_id=message.id, file_name=name, mime_type=mime, size_bytes=len(data),
            content_sha256=hashlib.sha256(data).hexdigest(), blob=BlobTable(data=data),
        )
        s.add(attachment)
        await s.commit()
        return attachment.id


async def _count(session_factory, table) -> int:
    async with session_factory() as s:
        return (await s.execute(select(func.count()).select_from(table))).scalar_one()


@pytest.fixture
async def conv(session_factory, seeded_user, seeded_agent):
    return await _conversation(session_factory, seeded_user.id, seeded_agent)


def _webp_size(body: bytes) -> tuple[int, int]:
    image = Image.open(io.BytesIO(body))
    assert image.format == "WEBP"
    return image.size


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------
async def test_a_pdf_shows_its_first_page_rendered_once_and_cut_to_each_width(
    client, session_factory, seeded_user, conv
):
    attachment = await _attachment(session_factory, conv, name="report.pdf", mime="application/pdf",
                                   data=_pdf(pages=3))
    url = _url(seeded_user.id, attachment)

    card = await client.get(url, params={"kind": "image", "w": 480})
    row = await client.get(url, params={"kind": "image", "w": 96})

    assert card.status_code == row.status_code == 200
    assert card.headers["content-type"] == "image/webp"
    assert card.headers["cache-control"] == "private, max-age=86400"
    assert card.headers["content-security-policy"] == "sandbox; default-src 'none'"
    # A4 portrait: the longest edge (the height) is the width asked for.
    assert _webp_size(card.content) == (339, 480)
    assert _webp_size(row.content) == (68, 96)
    # One rendered page per attachment, at the largest width.
    async with session_factory() as s:
        cached = (await s.execute(select(AttachmentThumbnailTable))).scalar_one()
    assert cached.attachment_id == attachment and max(_webp_size(cached.data)) == 960

    etag = card.headers["etag"]
    again = await client.get(url, params={"w": 480}, headers={"If-None-Match": etag})
    assert again.status_code == 304


async def test_a_landscape_slide_keeps_its_shape(client, session_factory, seeded_user, conv):
    attachment = await _attachment(session_factory, conv, name="deck.pdf", mime="application/pdf",
                                   data=_pdf(size=(960, 540)))

    resp = await client.get(_url(seeded_user.id, attachment), params={"w": 320})

    assert _webp_size(resp.content) == (320, 180)


@pytest.mark.parametrize(("data", "status_code"), [
    (b"%PDF-1.7 not really", 415),
    (b"just text", 415),
])
async def test_an_unreadable_pdf_is_refused_and_nothing_is_cached(client, session_factory, seeded_user, conv,
                                                                   data, status_code):
    attachment = await _attachment(session_factory, conv, name="broken.pdf", mime="application/pdf", data=data)

    resp = await client.get(_url(seeded_user.id, attachment), params={"w": 480})

    assert resp.status_code == status_code
    assert await _count(session_factory, AttachmentThumbnailTable) == 0


async def test_too_many_pages_is_a_413(client, session_factory, seeded_user, conv, monkeypatch):
    monkeypatch.setattr(settings.attachments, "thumbnail_pdf_max_pages", 2)
    attachment = await _attachment(session_factory, conv, name="long.pdf", mime="application/pdf",
                                   data=_pdf(pages=3))

    assert (await client.get(_url(seeded_user.id, attachment))).status_code == 413


async def test_a_pdf_over_the_source_cap_is_a_413(client, session_factory, seeded_user, conv, monkeypatch):
    monkeypatch.setattr(settings.attachments, "thumbnail_max_source_bytes", 100)
    attachment = await _attachment(session_factory, conv, name="big.pdf", mime="application/pdf", data=_pdf())

    assert (await client.get(_url(seeded_user.id, attachment))).status_code == 413


# ---------------------------------------------------------------------------
# Word / PowerPoint, through the preview's PDF
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(("name", "mime", "size", "expected"), [
    ("brief.docx", DOCX, (595, 842), (339, 480)),
    ("deck.pptx", PPTX, (960, 540), (480, 270)),
])
async def test_an_office_file_shows_the_first_page_of_its_preview_pdf(
    client, agents_service, session_factory, seeded_user, conv, name, mime, size, expected
):
    uid = seeded_user.id
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=b"PK office bytes")
    agents_service.on("POST", _office_upstream(uid, conv),
                      httpx.Response(200, content=_pdf(size=size), headers={"content-type": "application/pdf"}))

    first = await client.get(_url(uid, attachment), params={"w": 480})
    other_width = await client.get(_url(uid, attachment), params={"w": 96})
    preview = await client.get(f"/v1/attachments/{uid}/{attachment}/preview.pdf")

    assert first.status_code == other_width.status_code == preview.status_code == 200
    assert _webp_size(first.content) == expected
    # Converted in the box once: the thumbnail's PDF is the preview's PDF.
    assert len(agents_service.called("POST", _office_upstream(uid, conv))) == 1
    assert await _count(session_factory, AttachmentPdfPreviewTable) == 1
    assert await _count(session_factory, AttachmentThumbnailTable) == 1


async def test_the_sandbox_down_fails_the_thumbnail_and_caches_nothing(
    client, agents_service, session_factory, seeded_user, conv
):
    uid = seeded_user.id
    attachment = await _attachment(session_factory, conv, name="brief.docx", mime=DOCX, data=b"PK docx")
    agents_service.on("POST", _office_upstream(uid, conv), httpx.Response(503, json={"detail": "x"}))

    resp = await client.get(_url(uid, attachment), params={"w": 480})

    assert resp.status_code == 503
    assert resp.json()["detail"]["code"] == "sandbox_unavailable"
    assert await _count(session_factory, AttachmentThumbnailTable) == 0


@pytest.mark.parametrize(("name", "mime"), [
    ("numbers.xlsx", XLSX),  # a grid, not a page
    ("legacy.doc", "application/msword"),  # the box converts no .doc
    ("notes.txt", "text/plain"),
])
async def test_files_with_no_page_are_a_415_without_a_conversion(
    client, agents_service, session_factory, seeded_user, conv, name, mime
):
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=b"PK bytes")

    resp = await client.get(_url(seeded_user.id, attachment), params={"kind": "image"})

    assert resp.status_code == 415
    assert agents_service.calls == []


async def test_another_users_document_is_a_404_for_every_kind(
    client, agents_service, session_factory, seeded_user, seeded_agent
):
    other = await _conversation(session_factory, "someone-else", seeded_agent)
    pdf = await _attachment(session_factory, other, name="theirs.pdf", mime="application/pdf", data=_pdf())
    docx = await _attachment(session_factory, other, name="theirs.docx", mime=DOCX, data=b"PK theirs")
    sheet = await _attachment(session_factory, other, name="theirs.xlsx", mime=XLSX, data=_xlsx([["a"]]))

    for attachment, kind in ((pdf, "image"), (docx, "image"), (sheet, "grid")):
        assert (await client.get(_url(seeded_user.id, attachment), params={"kind": kind})).status_code == 404
    assert agents_service.calls == []
    assert await _count(session_factory, AttachmentThumbnailTable) == 0


# ---------------------------------------------------------------------------
# Workbook grid
# ---------------------------------------------------------------------------
async def test_a_workbook_is_its_first_sheets_corner_as_a_grid(client, session_factory, seeded_user, conv):
    rows = [["Region", "Q1", "Q2", "Total", "Note", "Sixth column"]]
    rows += [[f"R{i}", i * 10, 2.5, f"=B{i + 2}+C{i + 2}", "x" * 60] for i in range(12)]
    rows[1][4] = dt.datetime(2026, 12, 7)
    attachment = await _attachment(session_factory, conv, name="Πωλήσεις.xlsx", mime="application/octet-stream",
                                   data=_xlsx(rows))
    url = _url(seeded_user.id, attachment)

    resp = await client.get(url, params={"kind": "grid"})

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/json"
    assert resp.headers["x-content-type-options"] == "nosniff"
    grid = resp.json()["rows"]
    assert len(grid) == 8 and all(len(row) == 5 for row in grid)
    assert grid[0] == ["Region", "Q1", "Q2", "Total", "Note"]
    # A formula's saved value (none: openpyxl wrote it) — never evaluated, never its text.
    assert grid[1] == ["R0", "0", "2.5", "", "2026-12-07"]
    assert grid[2][4] == "x" * 39 + "…"

    etag = resp.headers["etag"]
    assert (await client.get(url, params={"kind": "grid"}, headers={"If-None-Match": etag})).status_code == 304


async def test_trailing_blank_rows_and_columns_are_dropped(client, session_factory, seeded_user, conv):
    attachment = await _attachment(session_factory, conv, name="small.xlsx", mime=XLSX,
                                   data=_xlsx([["a", "b"], [1, None], [None, None]]))
    empty = await _attachment(session_factory, conv, name="empty.xlsx", mime=XLSX, data=_xlsx([]))

    assert (await client.get(_url(seeded_user.id, attachment), params={"kind": "grid"})).json() == {
        "rows": [["a", "b"], ["1", ""]]
    }
    assert (await client.get(_url(seeded_user.id, empty), params={"kind": "grid"})).json() == {"rows": []}


@pytest.mark.parametrize(("name", "mime", "data"), [
    ("old.xls", "application/vnd.ms-excel", b"\xd0\xcf\x11\xe0 legacy"),
    ("calc.ods", "application/vnd.oasis.opendocument.spreadsheet", b"PK ods"),
    ("rows.csv", "text/csv", b"a,b\n1,2\n"),
    ("fake.xlsx", XLSX, b"not a zip at all"),
    ("report.pdf", "application/pdf", b"%PDF-1.7"),
])
async def test_what_is_not_an_open_xml_workbook_is_a_415_as_a_grid(client, session_factory, seeded_user, conv,
                                                                   name, mime, data):
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=data)

    assert (await client.get(_url(seeded_user.id, attachment), params={"kind": "grid"})).status_code == 415


async def test_a_zip_bomb_is_refused_from_its_directory(client, session_factory, seeded_user, conv, monkeypatch):
    monkeypatch.setattr(settings.attachments, "thumbnail_sheet_max_part_bytes", 1024)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(_xlsx([["a"]]))) as source, zipfile.ZipFile(out, "w",
                                                                                 zipfile.ZIP_DEFLATED) as bomb:
        for part in source.infolist():
            bomb.writestr(part, source.read(part))
        # Megabytes of zeros that compress to almost nothing, read whole by openpyxl.
        bomb.writestr("xl/sharedStrings.xml", b"\0" * (4 * 1024 * 1024))
    attachment = await _attachment(session_factory, conv, name="bomb.xlsx", mime=XLSX, data=out.getvalue())

    assert (await client.get(_url(seeded_user.id, attachment), params={"kind": "grid"})).status_code == 413


@pytest.mark.parametrize(("value", "text"), [
    (None, ""), (True, "TRUE"), (12, "12"), (3.0, "3"), (1234.56789, "1234.5679"), (0.00001234, "1.23e-05"),
    (float("nan"), ""), (dt.date(2026, 1, 2), "2026-01-02"), (dt.datetime(2026, 1, 2, 9, 30), "2026-01-02 09:30"),
    (dt.time(14, 5), "14:05"), ("line\nbreak\ttab", "line break tab"),
])
def test_cell_text(value, text):
    assert cell_text(value) == text


def test_openpyxl_parses_workbooks_through_defusedxml():
    """defusedxml is a pinned requirement: without it openpyxl falls back to
    the plain parser silently."""
    assert DEFUSEDXML is True
