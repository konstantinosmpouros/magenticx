"""The CPU-bound halves of the thumbnail route that open documents: a PDF's
first page as a picture (pypdfium2), and a workbook's top-left corner as a
grid of short strings (openpyxl).

Kept apart from :mod:`engine.conversations.thumbnails` (owner checks, caching,
responses) because everything here is synchronous work on untrusted bytes
and runs in a worker thread through :class:`RenderSlots`.

Threat model: the bytes are the user's own file, or a file an agent wrote for
them (possibly from web content). The parsers are the attack surface, so the
work is bounded before and while it runs:

* **PDF** — PDFium (Chrome's PDF engine, Apache/BSD, heavily fuzzed) opens
  the document; no JavaScript or XFA runs (pypdfium2's PDFium has neither) and
  form fields are not drawn. The page count is capped, the first page's size
  must be sane, and the render scale is chosen so the bitmap's longest edge
  is the thumbnail's (≤ 960 px) whatever the page claims. PDFium is not
  thread-safe: one render at a time (``RenderSlots(1)``).
* **Workbook** — the zip directory is read first: too many parts, too many
  unpacked bytes, or a part openpyxl reads whole (shared strings, styles)
  past its cap, and the file is refused before anything inflates. openpyxl
  runs ``read_only`` (rows stream) and ``data_only`` (a formula is never
  evaluated: the value Excel saved is shown), parses XML through
  ``defusedxml`` (no entity expansion), and only the first 8 rows × 5 columns
  are read.
* **Time** — a slot waits and runs at most ``thumbnail_page_timeout_seconds``
  for the request; a thread that overruns keeps its slot until it ends, so a
  slow file never lets a second PDFium call start beside it.

No file name or content is ever logged.
"""
from __future__ import annotations

import asyncio
import datetime as dt
import io
import math
import re
import warnings
import zipfile
from collections.abc import Callable
from concurrent.futures import Future
from typing import TypeVar

import pypdfium2 as pdfium
from fastapi import status
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from PIL import Image, UnidentifiedImageError

from core.settings import settings
from schema.conversations.attachments import SHEET_GRID_CELL_CHARS, SHEET_GRID_COLUMNS, SHEET_GRID_ROWS

T = TypeVar("T")

# openpyxl warns about every extension it does not read (data validation,
# conditional formats…) — noise for a read of eight rows.
warnings.filterwarnings("ignore", module="openpyxl")

#: The largest page edge accepted, in points: 200 inches, the PDF spec's limit.
MAX_PAGE_POINTS = 14_400
#: Quality of the cached first-page picture every smaller width is cut from.
MASTER_QUALITY = 85
#: Quality of a width served to the browser (the image thumbnails' value).
WEBP_QUALITY = 78
#: Most parts a workbook's zip may have before it is refused unopened.
MAX_ZIP_PARTS = 10_000

_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


class ThumbnailRejected(Exception):
    """The bytes cannot be thumbnailed; ``status_code`` is 413, 415 or 503.

    Not a ``ValueError``: a decoder's own ``ValueError`` is caught and turned
    into a 415, and that must never swallow a 413 raised here."""

    def __init__(self, status_code: int, reason: str) -> None:
        super().__init__(reason)
        self.status_code = status_code
        self.reason = reason


class RenderSlots:
    """At most ``size`` renders in worker threads at once, each bounded in time
    for the request waiting on it.

    A slot is taken before the thread starts and given back when the thread
    ends — not when the request stops waiting — so a render that overruns its
    timeout still counts against the bound (for PDFium, which is not
    thread-safe, the bound is what keeps two calls from ever overlapping).
    A request that cannot get a slot, or whose render overruns, is a 503."""

    def __init__(self, size: int) -> None:
        self._slots = asyncio.Semaphore(size)

    async def run(self, timeout: float, fn: Callable[..., T], *args: object) -> T:
        """``fn(*args)`` in a worker thread, within ``timeout`` seconds overall."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        try:
            await asyncio.wait_for(self._slots.acquire(), timeout)
        except TimeoutError as exc:
            raise ThumbnailRejected(status.HTTP_503_SERVICE_UNAVAILABLE, "busy") from exc
        try:
            future = loop.run_in_executor(None, fn, *args)
        except RuntimeError:
            self._slots.release()
            raise
        future.add_done_callback(self._finished)
        try:
            # Shielded: a timed-out or cancelled request leaves the thread to
            # finish (it cannot be stopped) and the callback frees the slot.
            return await asyncio.wait_for(asyncio.shield(future), max(0.0, deadline - loop.time()))
        except TimeoutError as exc:
            raise ThumbnailRejected(status.HTTP_503_SERVICE_UNAVAILABLE, "timeout") from exc

    def _finished(self, future: asyncio.Future | Future) -> None:
        self._slots.release()
        # Retrieve the outcome of a render nobody waited for any more, so its
        # error is not reported as "never retrieved".
        if not future.cancelled():
            future.exception()


# ---------------------------------------------------------------------------
# PDF: the first page
# ---------------------------------------------------------------------------
def render_pdf_first_page(pdf: bytes, width: int) -> bytes:
    """Page 1 of ``pdf`` as a WebP whose longest edge is ``width``, or raise
    :class:`ThumbnailRejected` (415 unreadable / encrypted / no pages / an
    absurd page, 413 too many pages).

    Synchronous and not thread-safe — run it through ``RenderSlots(1)``."""
    try:
        document = pdfium.PdfDocument(pdf)
    except pdfium.PdfiumError as exc:
        # Broken, not a PDF, or locked with a password.
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc
    try:
        pages = len(document)
        if pages < 1:
            raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "no_pages")
        if pages > settings.attachments.thumbnail_pdf_max_pages:
            raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_pages")
        page = document[0]
        try:
            page_width, page_height = page.get_size()
            if not all(math.isfinite(edge) and 1 <= edge <= MAX_PAGE_POINTS for edge in (page_width, page_height)):
                raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "page_size")
            # Whatever size the page claims, the bitmap's longest edge is `width`.
            bitmap = page.render(scale=width / max(page_width, page_height), may_draw_forms=False)
            try:
                image = bitmap.to_pil().convert("RGB")
            finally:
                bitmap.close()
        finally:
            page.close()
    except pdfium.PdfiumError as exc:
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc
    finally:
        document.close()
    out = io.BytesIO()
    image.save(out, format="WEBP", quality=MASTER_QUALITY, method=4)
    return out.getvalue()


def shrink_webp(master: bytes, width: int) -> bytes:
    """The cached first page at a longest edge of at most ``width``: the
    master itself when it is no larger, else scaled down and re-encoded.
    The master is our own WebP; it is still opened as WebP only."""
    try:
        with Image.open(io.BytesIO(master), formats=("WEBP",)) as image:
            if max(image.size) <= width:
                return master
            image.load()
            small = image.convert("RGB")
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc
    small.thumbnail((width, width), Image.Resampling.LANCZOS)
    out = io.BytesIO()
    small.save(out, format="WEBP", quality=WEBP_QUALITY, method=4)
    return out.getvalue()


# ---------------------------------------------------------------------------
# Workbook: the top-left corner of the first sheet
# ---------------------------------------------------------------------------
def _check_zip_directory(raw: bytes) -> None:
    """Refuse a workbook whose zip directory promises too much, before any
    part is inflated. The sizes are the directory's own; Python's zip reader
    never inflates a part past its declared size, so they bound the work."""
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            parts = archive.infolist()
    except (zipfile.BadZipFile, zipfile.LargeZipFile, OSError, ValueError) as exc:
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "not_a_workbook") from exc
    if len(parts) > MAX_ZIP_PARTS:
        raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "too_many_parts")
    if sum(part.file_size for part in parts) > settings.attachments.thumbnail_sheet_max_unpacked_bytes:
        raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "unpacked_too_large")
    cap = settings.attachments.thumbnail_sheet_max_part_bytes
    for part in parts:
        name = part.filename.lower()
        # Sheets stream (only their first rows are parsed) and media is never
        # decoded; every other XML part is read whole.
        if name.endswith((".xml", ".rels")) and not name.startswith("xl/worksheets/") and part.file_size > cap:
            raise ThumbnailRejected(status.HTTP_413_CONTENT_TOO_LARGE, "part_too_large")


def _number_text(value: float) -> str:
    if not math.isfinite(value):
        return ""
    if value.is_integer() and abs(value) < 1e15:
        return str(int(value))
    if value == 0 or abs(value) >= 0.001:
        return f"{value:.4f}".rstrip("0").rstrip(".")
    return f"{value:.3g}"


def cell_text(value: object) -> str:
    """A cell's stored value as the short text its grid square shows."""
    if value is None:
        text = ""
    elif isinstance(value, bool):
        text = "TRUE" if value else "FALSE"
    elif isinstance(value, int):
        text = str(value)
    elif isinstance(value, float):
        text = _number_text(value)
    elif isinstance(value, dt.datetime):
        text = value.date().isoformat() if value.time() == dt.time() else value.strftime("%Y-%m-%d %H:%M")
    elif isinstance(value, dt.date):
        text = value.isoformat()
    elif isinstance(value, dt.time):
        text = value.strftime("%H:%M")
    else:
        text = str(value)
    text = _CONTROL.sub(" ", text).strip()
    if len(text) > SHEET_GRID_CELL_CHARS:
        text = text[: SHEET_GRID_CELL_CHARS - 1].rstrip() + "…"
    return text


def read_sheet_grid(raw: bytes) -> list[list[str]]:
    """The first sheet's first 8 rows × 5 columns as text, trailing empty rows
    and columns dropped (``[]`` when the corner is empty), or raise
    :class:`ThumbnailRejected`. Synchronous — run it in a worker thread."""
    _check_zip_directory(raw)
    try:
        workbook = load_workbook(io.BytesIO(raw), read_only=True, data_only=True, keep_links=False)
    except (InvalidFileException, zipfile.BadZipFile, KeyError, ValueError, TypeError, IndexError,
            SyntaxError, OSError, EOFError) as exc:
        # Not a workbook openpyxl can read: corrupt, encrypted, or a DTD /
        # entity defusedxml refused (its errors are ValueErrors).
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc
    try:
        sheets = workbook.worksheets
        if not sheets:
            return []
        rows: list[list[str]] = []
        for values in sheets[0].iter_rows(min_row=1, max_row=SHEET_GRID_ROWS, max_col=SHEET_GRID_COLUMNS,
                                          values_only=True):
            cells = [cell_text(value) for value in values[:SHEET_GRID_COLUMNS]]
            rows.append(cells + [""] * (SHEET_GRID_COLUMNS - len(cells)))
    except (KeyError, ValueError, TypeError, IndexError, SyntaxError, OSError, EOFError,
            zipfile.BadZipFile) as exc:
        raise ThumbnailRejected(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, "undecodable") from exc
    finally:
        workbook.close()

    while rows and not any(rows[-1]):
        rows.pop()
    width = max((i + 1 for row in rows for i, cell in enumerate(row) if cell), default=0)
    return [row[:width] for row in rows] if width else []


__all__ = [
    "MASTER_QUALITY",
    "MAX_PAGE_POINTS",
    "RenderSlots",
    "ThumbnailRejected",
    "WEBP_QUALITY",
    "cell_text",
    "read_sheet_grid",
    "render_pdf_first_page",
    "shrink_webp",
]
