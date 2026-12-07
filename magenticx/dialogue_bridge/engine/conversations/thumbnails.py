"""Server-side previews for the Artifacts page's cards and the chat's
artifact tiles: a small WebP of an image or of a document's first page, the
first 2 KB of a text file, or the top-left corner of a workbook as a grid.

Before this route, every grid card downloaded the whole file through
``/download`` (an image skipped above 8 MiB, a text file decoded only its
head). Here the bridge does the bounded work once and the browser keeps the
result a day:

* **Owner-checked like the download.** The attachment → message →
  conversation → user join; anything not the caller's is a 404, the same as
  one that does not exist.
* **Untrusted bytes, bounded work.** Only PNG, JPEG, WebP and GIF (first
  frame) are decoded — Pillow is told to try no other parser, and SVG is
  refused outright (it can carry script; the UI keeps its icon tile). The
  read from the database is capped (413), the pixel count is checked from the
  header before a pixel is decoded (413, and Pillow's ``MAX_IMAGE_PIXELS``
  backs it up), JPEG decodes at a reduced scale (``draft``), and only
  ``ATTACHMENT_THUMBNAIL_MAX_CONCURRENT`` decodes run at once, each in a
  worker thread so the event loop never stalls.
* **A fresh file.** The thumbnail is re-encoded from pixels only — EXIF
  (location, camera), ICC and XMP are never copied — after the EXIF
  orientation is applied, so a phone photo stands the right way up.
* **Cacheable.** A blob never changes, so the strong ``ETag`` (blob id, hash,
  kind, width, algorithm version) is stable; ``If-None-Match`` gets a 304.

* **Documents as their first page** (``kind=image`` on a PDF, Word or
  PowerPoint file). A PDF's page 1 is rendered with PDFium; an Office file's
  page 1 comes from the PDF its preview uses (LibreOffice in the sandbox box,
  cached in ``attachment_pdf_previews`` — converted once, whichever asks
  first). The page is rendered once at the largest width and kept in
  ``attachment_thumbnails``; every width the UI asks for is cut from it. The
  sandbox down or the file unreadable fails the request (503 / 502 / 415) and
  the UI keeps its icon tile. Bounds: :mod:`engine.conversations.thumbnail_render`.
* **Workbooks as a grid** (``kind=grid`` on an ``.xlsx`` / ``.xlsm``): the
  first sheet's first 8 rows × 5 columns as JSON (:class:`schema.SheetGridOut`),
  read with openpyxl (never evaluating a formula), cached like the text head
  by the browser only. ``.xls`` and ``.ods`` are a 415 (no cheap safe reader).

There is deliberately no Redis cache of the encoded WebP: the bridge's Redis
runs ``allkeys-lru`` under a 256 MB cap, so thumbnails would evict the run
event logs and the logout denylist. The browser cache covers repeat views.

Logs carry ids, kinds, widths, sizes and outcomes — never a file name or content.
"""
from __future__ import annotations

import asyncio
import hashlib
import io
from dataclasses import dataclass
from typing import Literal

from fastapi import HTTPException, Response, status
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from sqlalchemy.exc import IntegrityError, SQLAlchemyError

from core.database import AttachmentTable, AttachmentThumbnailTable, BlobTable, ConversationTable, MessageTable
from core.logging import get_logger
from core.settings import settings
from engine.conversations.thumbnail_render import (
    WEBP_QUALITY,
    RenderSlots,
    ThumbnailRejected,
    read_sheet_grid,
    render_pdf_first_page,
    shrink_webp,
)
from engine.conversations.user_files import classify_file_type
from engine.documents.export import OfficePdfUnavailable, office_extension, office_pdf
from schema import SheetGridOut

logger = get_logger(__name__)

ThumbnailKind = Literal["image", "text", "grid"]

# Process-wide (Pillow has no per-call limit): an image above this is refused
# by Pillow itself, a second line behind the explicit header check below.
# The avatar upload keeps its own, equal, explicit check.
Image.MAX_IMAGE_PIXELS = settings.attachments.thumbnail_max_pixels

#: The longest edge a thumbnail may be asked for, and the step it snaps to —
#: so the widths a client can ask for (and so the distinct cached copies in a
#: browser) stay few.
MIN_WIDTH = 64
MAX_WIDTH = 960
WIDTH_STEP = 32
DEFAULT_WIDTH = 480

#: How much of a text file's head is served for its page snippet.
TEXT_HEAD_BYTES = 2048

#: Bumped whenever the rendering changes, so every old ETag stops matching.
_ALGORITHM_VERSION = "1"
#: The first-page rendering's version: a cached page from another one is
#: rendered again (``attachment_thumbnails.version``).
PAGE_VERSION = "1"

#: Office types previewed as their first page; a workbook is a grid instead.
_PAGE_OFFICE_EXTENSIONS = frozenset({"docx", "odt", "pptx", "odp"})
#: Workbooks openpyxl reads (Office Open XML). ``.xls`` / ``.ods`` are not.
_GRID_EXTENSIONS = frozenset({"xlsx", "xlsm"})
_GRID_MIMES = frozenset({
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-excel.sheet.macroenabled.12",
})

#: Pillow format names that are decoded. Pillow tries only these parsers.
_RASTER_FORMATS = ("PNG", "JPEG", "WEBP", "GIF")
#: The stored MIME types / extensions that may be one of them. The stored
#: MIME is the uploader's word, so the bytes still decide (via Pillow).
_RASTER_MIMES = frozenset({"image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/webp", "image/gif"})
_RASTER_EXTENSIONS = frozenset({"png", "jpg", "jpeg", "webp", "gif"})
#: Delimited text the UI snippets as lines; the file listing files it as a sheet.
_DELIMITED_MIMES = frozenset({"text/csv", "text/tab-separated-values"})
_DELIMITED_EXTENSIONS = frozenset({"csv", "tsv"})

_NOT_THUMBNAILABLE = "This file has no thumbnail."
_TOO_LARGE = "The file is too large for a thumbnail."
_BUSY = "Thumbnails are busy. Please try again shortly."

# At most this many decodes at once across the process: one decoded image can
# be ~160 MB, so the bound is on memory as much as on CPU.
_RENDER_SLOTS = asyncio.Semaphore(settings.attachments.thumbnail_max_concurrent)
# PDFium is not thread-safe: one page render at a time, process-wide.
_PAGE_SLOTS = RenderSlots(1)
# A workbook holds its shared strings in memory while its corner is read.
_GRID_SLOTS = RenderSlots(settings.attachments.thumbnail_max_concurrent)
# Office files converted in the sandbox box for a thumbnail, at once.
_OFFICE_SLOTS = asyncio.Semaphore(settings.attachments.thumbnail_office_max_concurrent)


@dataclass(frozen=True)
class _Attachment:
    """The metadata of one owned attachment — never its bytes."""

    id: str
    blob_id: str
    file_name: str
    mime: str
    content_sha256: str | None
    size: int | None


def clamp_width(width: int) -> int:
    """``width`` clamped to 64–960 and rounded up to a multiple of 32."""
    bounded = min(MAX_WIDTH, max(MIN_WIDTH, width))
    return min(MAX_WIDTH, -(-bounded // WIDTH_STEP) * WIDTH_STEP)


def _extension(file_name: str) -> str:
    name = file_name.strip().lower()
    return name.rsplit(".", 1)[-1] if "." in name else ""


def _base_mime(mime: str) -> str:
    return mime.split(";")[0].strip().lower()


def is_image_thumbnailable(mime: str, file_name: str) -> bool:
    """A raster image by its stored MIME or extension — never an SVG, whatever
    the other one says. The bytes are checked again when decoded."""
    base, ext = _base_mime(mime), _extension(file_name)
    if base == "image/svg+xml" or ext in ("svg", "svgz"):
        return False
    return base in _RASTER_MIMES or ext in _RASTER_EXTENSIONS


def is_text_snippetable(mime: str, file_name: str) -> bool:
    """Text the Artifacts page shows as a page snippet: what the file listing
    calls "text", plus CSV / TSV (filed as sheets, read as lines)."""
    base, ext = _base_mime(mime), _extension(file_name)
    if base in _DELIMITED_MIMES or ext in _DELIMITED_EXTENSIONS:
        return True
    return classify_file_type(mime, file_name) == "text"


def page_source(mime: str, file_name: str) -> Literal["pdf", "office"] | None:
    """Whether a file previews as its first page, and where that page comes
    from: the PDF itself, or the PDF its Office preview renders (Word,
    PowerPoint and their OpenDocument twins — a workbook is a grid instead).
    ``.doc`` / ``.ppt`` / ``.rtf`` are not: the box converts only Open XML /
    OpenDocument files."""
    office = office_extension(file_name, mime)
    if office is not None:
        return "office" if office in _PAGE_OFFICE_EXTENSIONS else None
    return "pdf" if classify_file_type(mime, file_name) == "pdf" else None


def is_sheet_griddable(mime: str, file_name: str) -> bool:
    """An Office Open XML workbook, by its extension — or, with none, by its
    stored MIME. The bytes still decide (a non-workbook is a 415)."""
    ext = _extension(file_name)
    return ext in _GRID_EXTENSIONS or (not ext and _base_mime(mime) in _GRID_MIMES)


def utf8_head(data: bytes) -> bytes:
    """``data`` without a multi-byte UTF-8 sequence cut off at its end.

    Only the tail is inspected: the last lead byte (anything but ``10xxxxxx``)
    says how long its sequence should be, and an incomplete one is dropped.
    The rest is passed on as is; the browser decodes it as UTF-8.
    """
    end = len(data)
    # A sequence is at most 4 bytes, so its lead is among the last four.
    for back in range(1, min(4, end) + 1):
        byte = data[end - back]
        if byte & 0xC0 == 0x80:
            continue  # a continuation byte: keep looking for the lead
        if byte >= 0xF0:
            need = 4
        elif byte >= 0xE0:
            need = 3
        elif byte >= 0xC0:
            need = 2
        else:
            need = 1
        return data if back >= need else data[: end - back]
    return data


def render_image_thumbnail(raw: bytes, width: int) -> bytes:
    """A WebP of ``raw`` whose longest edge is at most ``width``, or raise
    :class:`ThumbnailRejected`.

    CPU-bound and synchronous — call it through ``asyncio.to_thread``.
    """
    max_pixels = settings.attachments.thumbnail_max_pixels
    try:
        with Image.open(io.BytesIO(raw), formats=_RASTER_FORMATS) as probe:
            # The header states the size: checked before a pixel is decoded.
            if probe.width * probe.height > max_pixels:
                raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_pixels")
            if probe.format == "JPEG":
                # Decode at the smallest DCT scale still at least this big —
                # square, so it holds whichever way the photo is rotated.
                probe.draft("RGB", (width, width))
            probe.seek(0)  # GIF / animated WebP: the first frame only
            probe.load()
            image = ImageOps.exif_transpose(probe)
            alpha = image.mode in ("RGBA", "LA", "PA", "RGBa", "La") or "transparency" in image.info
            image = image.convert("RGBA" if alpha else "RGB")
    except Image.DecompressionBombError as exc:
        raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_pixels") from exc
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError) as exc:
        # Not one of the four formats, or a file Pillow cannot read.
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc

    image.thumbnail((width, width), Image.Resampling.LANCZOS)
    # A new file holds only the pixels: no EXIF, ICC or XMP is carried over.
    image.info = {}
    out = io.BytesIO()
    image.save(out, format="WEBP", quality=WEBP_QUALITY, method=4, exif=b"")
    return out.getvalue()


def make_etag(attachment: _Attachment, kind: str, width: int | None) -> str:
    """A strong ETag: the same blob, kind and width always render the same bytes.
    ``kind`` is the rendering (``image``, ``page``, ``text``, ``grid``)."""
    version = f"{_ALGORITHM_VERSION}.{PAGE_VERSION}" if kind == "page" else _ALGORITHM_VERSION
    source = f"{version}:{attachment.blob_id}:{attachment.content_sha256 or ''}:{kind}:{width or 0}"
    return f'"{hashlib.sha256(source.encode()).hexdigest()[:40]}"'


def etag_matches(if_none_match: str | None, etag: str) -> bool:
    """Whether ``If-None-Match`` names ``etag`` (``*`` included). Weak
    comparison, as RFC 9110 asks for this header: a proxy that compresses the
    body may have turned the tag into ``W/"…"``."""
    if not if_none_match:
        return False
    for candidate in if_none_match[:4096].split(","):
        tag = candidate.strip()
        if tag == "*":
            return True
        if tag.startswith("W/"):
            tag = tag[2:]
        if tag == etag:
            return True
    return False


async def _owned_attachment(db: AsyncSession, user_id: str, attachment_id: str) -> _Attachment:
    """The attachment's metadata when ``user_id`` owns its conversation — the
    download route's owner join; 404 otherwise. The blob's bytes are not read."""
    result = await db.execute(
        select(
            AttachmentTable.id,
            AttachmentTable.blob_id,
            AttachmentTable.file_name,
            AttachmentTable.mime_type,
            AttachmentTable.content_sha256,
            func.coalesce(AttachmentTable.size_bytes, func.length(BlobTable.data)).label("size"),
        )
        .select_from(AttachmentTable)
        .join(BlobTable, BlobTable.id == AttachmentTable.blob_id)
        .join(MessageTable, MessageTable.id == AttachmentTable.message_id)
        .join(ConversationTable, ConversationTable.id == MessageTable.conversation_id)
        .where(AttachmentTable.id == attachment_id, ConversationTable.user_id == user_id)
    )
    row = result.mappings().one_or_none()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Attachment not found.")
    return _Attachment(
        id=row["id"],
        blob_id=row["blob_id"],
        file_name=row["file_name"] or "",
        mime=row["mime_type"] or "",
        content_sha256=row["content_sha256"],
        size=row["size"],
    )


async def _read_head(db: AsyncSession, blob_id: str, length: int) -> bytes:
    """At most ``length`` bytes from the start of the blob, read by column in
    the database — never the whole blob when only its head is needed."""
    value = (
        await db.execute(select(func.substring(BlobTable.data, 1, length)).where(BlobTable.id == blob_id))
    ).scalar_one_or_none()
    if value is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Attachment not found.")
    return value.tobytes() if isinstance(value, memoryview) else bytes(value)


def _headers(etag: str) -> dict[str, str]:
    return {
        "ETag": etag,
        "Cache-Control": f"private, max-age={settings.attachments.thumbnail_cache_max_age_seconds}",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "inline",
        # Fetched by the UI and drawn by an <img> or as text; opened directly
        # it runs nothing on the app origin.
        "Content-Security-Policy": "sandbox; default-src 'none'",
    }


def _refuse(attachment: _Attachment, kind: str, status_code: int, reason: str) -> HTTPException:
    logger.info(
        "attachment_thumbnail_refused",
        "An attachment thumbnail was refused",
        attachment_id=attachment.id,
        kind=kind,
        status_code=status_code,
        reason=reason,
    )
    if status_code == status.HTTP_413_CONTENT_TOO_LARGE:
        detail = _TOO_LARGE
    elif status_code == status.HTTP_503_SERVICE_UNAVAILABLE:
        detail = _BUSY
    else:
        detail = _NOT_THUMBNAILABLE
    return HTTPException(status_code, detail)


def _not_modified(attachment: _Attachment, kind: str, width: int | None, etag: str) -> Response:
    logger.info("attachment_thumbnail_not_modified", "An attachment thumbnail is still current",
                attachment_id=attachment.id, kind=kind, width=width)
    return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=_headers(etag))


async def _text_head(db: AsyncSession, attachment: _Attachment, if_none_match: str | None) -> Response:
    """The first ``TEXT_HEAD_BYTES`` of a text file, cut at a UTF-8 boundary."""
    if not is_text_snippetable(attachment.mime, attachment.file_name):
        raise _refuse(attachment, "text", status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "not_text")
    etag = make_etag(attachment, "text", None)
    if etag_matches(if_none_match, etag):
        return _not_modified(attachment, "text", None, etag)
    head = utf8_head(await _read_head(db, attachment.blob_id, TEXT_HEAD_BYTES))
    logger.info("attachment_thumbnail_served", "Served an attachment's text head",
                attachment_id=attachment.id, kind="text", size_bytes=len(head))
    return Response(content=head, media_type="text/plain; charset=utf-8", headers=_headers(etag))


async def _read_capped(db: AsyncSession, attachment: _Attachment, kind: str, cap: int) -> bytes:
    """The whole blob, refused (413) above ``cap`` — by its stored size first,
    then by the bytes, read one past the cap so an understated size is caught."""
    if attachment.size is not None and attachment.size > cap:
        raise _refuse(attachment, kind, status.HTTP_413_CONTENT_TOO_LARGE, "source_too_large")
    raw = await _read_head(db, attachment.blob_id, cap + 1)
    if len(raw) > cap:
        raise _refuse(attachment, kind, status.HTTP_413_CONTENT_TOO_LARGE, "source_too_large")
    return raw


async def _cached_page(db: AsyncSession, attachment_id: str) -> bytes | None:
    """The first page already rendered for this attachment by this version."""
    value = (
        await db.execute(
            select(AttachmentThumbnailTable.data).where(
                AttachmentThumbnailTable.attachment_id == attachment_id,
                AttachmentThumbnailTable.version == PAGE_VERSION,
            )
        )
    ).scalar_one_or_none()
    return bytes(value) if value is not None else None


async def _store_page(db: AsyncSession, attachment_id: str, master: bytes) -> None:
    """Keep the rendered first page beside its attachment, replacing one from
    an older version. A concurrent request that stored it first wins."""
    row = await db.get(AttachmentThumbnailTable, attachment_id)
    if row is None:
        db.add(AttachmentThumbnailTable(attachment_id=attachment_id, version=PAGE_VERSION, data=master,
                                        size_bytes=len(master)))
    else:
        row.version, row.data, row.size_bytes = PAGE_VERSION, master, len(master)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()


async def _page_pdf(db: AsyncSession, user_id: str, attachment: _Attachment,
                    source: Literal["pdf", "office"]) -> bytes:
    """The PDF whose first page is drawn: the file itself, or its Office
    preview's PDF (cached; converted in the box only when not yet)."""
    if source == "pdf":
        return await _read_capped(db, attachment, "page", settings.attachments.thumbnail_max_source_bytes)
    async with _OFFICE_SLOTS:
        pdf, _ = await office_pdf(db, user_id, attachment.id)
    return pdf


async def _render_page(
    db: AsyncSession, user_id: str, attachment: _Attachment, source: Literal["pdf", "office"]
) -> bytes:
    """Render a document's first page at the largest width and cache it.

    Raises :class:`OfficePdfUnavailable` (the box down, the file unconverted)
    or :class:`HTTPException` (refused: too large, unreadable, busy)."""
    pdf = await _page_pdf(db, user_id, attachment, source)
    try:
        master = await _PAGE_SLOTS.run(settings.attachments.thumbnail_page_timeout_seconds,
                                       render_pdf_first_page, pdf, MAX_WIDTH)
    except ThumbnailRejected as exc:
        raise _refuse(attachment, "page", exc.status_code, exc.reason) from exc
    await _store_page(db, attachment.id, master)
    logger.info("attachment_page_rendered", "Rendered and cached a document's first page",
                attachment_id=attachment.id, source=source, source_bytes=len(pdf), size_bytes=len(master))
    return master


async def _page_thumbnail(
    db: AsyncSession, user_id: str, attachment: _Attachment, source: Literal["pdf", "office"], width: int,
    if_none_match: str | None,
) -> Response:
    """A document's first page as a WebP whose longest edge is ``width``: cut
    from the cached page, which is rendered (once) when missing."""
    etag = make_etag(attachment, "page", width)
    if etag_matches(if_none_match, etag):
        return _not_modified(attachment, "page", width, etag)

    master = await _cached_page(db, attachment.id)
    if master is None:
        try:
            master = await _render_page(db, user_id, attachment, source)
        except OfficePdfUnavailable as exc:
            # The box is down or the file did not convert: its structured
            # 502 / 503 / 504; the UI keeps the icon tile.
            logger.info("attachment_thumbnail_refused", "An attachment thumbnail was refused",
                        attachment_id=attachment.id, kind="page", status_code=exc.response.status_code,
                        reason="office_pdf_unavailable")
            return exc.response
    try:
        async with _RENDER_SLOTS:
            webp = await asyncio.to_thread(shrink_webp, master, width)
    except ThumbnailRejected as exc:
        raise _refuse(attachment, "page", exc.status_code, exc.reason) from exc
    logger.info("attachment_thumbnail_served", "Served a document's first page",
                attachment_id=attachment.id, kind="page", width=width, size_bytes=len(webp))
    return Response(content=webp, media_type="image/webp", headers=_headers(etag))


async def _sheet_grid(db: AsyncSession, attachment: _Attachment, if_none_match: str | None) -> Response:
    """A workbook's first sheet's top-left corner as :class:`SheetGridOut` JSON."""
    if not is_sheet_griddable(attachment.mime, attachment.file_name):
        raise _refuse(attachment, "grid", status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "not_a_workbook")
    cap = settings.attachments.thumbnail_max_source_bytes
    if attachment.size is not None and attachment.size > cap:
        raise _refuse(attachment, "grid", status.HTTP_413_CONTENT_TOO_LARGE, "source_too_large")
    etag = make_etag(attachment, "grid", None)
    if etag_matches(if_none_match, etag):
        return _not_modified(attachment, "grid", None, etag)
    raw = await _read_capped(db, attachment, "grid", cap)
    try:
        rows = await _GRID_SLOTS.run(settings.attachments.thumbnail_page_timeout_seconds, read_sheet_grid, raw)
    except ThumbnailRejected as exc:
        raise _refuse(attachment, "grid", exc.status_code, exc.reason) from exc
    body = SheetGridOut(rows=rows).model_dump_json()
    logger.info("attachment_thumbnail_served", "Served a workbook's grid snippet",
                attachment_id=attachment.id, kind="grid", rows=len(rows))
    return Response(content=body, media_type="application/json", headers=_headers(etag))


async def _image_thumbnail(
    db: AsyncSession, attachment: _Attachment, width: int, if_none_match: str | None
) -> Response:
    """A raster image as a WebP whose longest edge is at most ``width``."""
    cap = settings.attachments.thumbnail_max_source_bytes
    if attachment.size is not None and attachment.size > cap:
        raise _refuse(attachment, "image", status.HTTP_413_CONTENT_TOO_LARGE, "source_too_large")
    etag = make_etag(attachment, "image", width)
    if etag_matches(if_none_match, etag):
        return _not_modified(attachment, "image", width, etag)

    # One byte past the cap: a stored size that understates the blob is
    # caught here rather than trusted.
    raw = await _read_head(db, attachment.blob_id, cap + 1)
    if len(raw) > cap:
        raise _refuse(attachment, "image", status.HTTP_413_CONTENT_TOO_LARGE, "source_too_large")
    try:
        async with _RENDER_SLOTS:
            webp = await asyncio.to_thread(render_image_thumbnail, raw, width)
    except ThumbnailRejected as exc:
        raise _refuse(attachment, "image", exc.status_code, exc.reason) from exc
    logger.info("attachment_thumbnail_served", "Rendered an attachment thumbnail",
                attachment_id=attachment.id, kind="image", width=width, source_bytes=len(raw),
                size_bytes=len(webp))
    return Response(content=webp, media_type="image/webp", headers=_headers(etag))


async def warm_page_thumbnail(db: AsyncSession, user_id: str, attachment_id: str) -> bool:
    """Render and cache a document's first page ahead of its first view
    (:mod:`engine.conversations.thumbnail_warmup`), so its card or tile shows
    at once. The same owner check, bounds, slots and cache as the route.

    True when a page was rendered now; False when there was nothing to do (not
    a document, already cached) or it failed — never raises: the route renders
    it on demand as before."""
    try:
        attachment = await _owned_attachment(db, user_id, attachment_id)
        if is_image_thumbnailable(attachment.mime, attachment.file_name):
            return False
        source = page_source(attachment.mime, attachment.file_name)
        if source is None or await _cached_page(db, attachment.id) is not None:
            return False
        await _render_page(db, user_id, attachment, source)
        return True
    except (HTTPException, OfficePdfUnavailable):
        # Refused or the box unavailable: already logged; the route tries again on view.
        return False
    except (SQLAlchemyError, OSError):
        # The database or a socket failed mid-way: the view renders it later.
        logger.warning("attachment_page_warm_failed", "Could not pre-render a document's first page",
                       exc_info=True, attachment_id=attachment_id)
        return False


async def attachment_thumbnail(
    db: AsyncSession,
    user_id: str,
    attachment_id: str,
    *,
    kind: ThumbnailKind,
    width: int,
    if_none_match: str | None,
) -> Response:
    """An owned attachment's card preview: a WebP (``image``, ``width``
    clamped by :func:`clamp_width`) of a raster image or of a PDF / Word /
    PowerPoint file's first page, the first 2 KB of text (``text``), or a
    workbook's corner as a grid (``grid``). 404 not the user's, 415 not that
    kind (SVG always), 413 too large, 503 busy or the sandbox down (Office),
    304 when the browser's copy is current."""
    attachment = await _owned_attachment(db, user_id, attachment_id)
    if kind == "text":
        return await _text_head(db, attachment, if_none_match)
    if kind == "grid":
        return await _sheet_grid(db, attachment, if_none_match)
    if not is_image_thumbnailable(attachment.mime, attachment.file_name):
        source = page_source(attachment.mime, attachment.file_name)
        if source is None:
            raise _refuse(attachment, "image", status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "not_a_picture")
        return await _page_thumbnail(db, user_id, attachment, source, clamp_width(width), if_none_match)
    return await _image_thumbnail(db, attachment, clamp_width(width), if_none_match)


__all__ = [
    "DEFAULT_WIDTH",
    "MAX_WIDTH",
    "MIN_WIDTH",
    "PAGE_VERSION",
    "TEXT_HEAD_BYTES",
    "ThumbnailKind",
    "attachment_thumbnail",
    "clamp_width",
    "etag_matches",
    "is_image_thumbnailable",
    "is_sheet_griddable",
    "is_text_snippetable",
    "make_etag",
    "page_source",
    "render_image_thumbnail",
    "utf8_head",
    "warm_page_thumbnail",
]
