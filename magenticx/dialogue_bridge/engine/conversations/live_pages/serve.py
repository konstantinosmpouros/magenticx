"""One file of an open live page: what the public live route answers with.

There is no session here. The token says which version it opens, and the path
is looked up in that version's manifest: a path that is not in it does not
exist, whatever it looks like, so no path is ever joined or resolved. Every
refusal is the same 404, so an address tells nothing about what there is.

What the page may do once it is loaded is not decided here but by the headers
every response of the route gets (``core/security/live_pages.py``).
"""
from __future__ import annotations

import asyncio
import re
import unicodedata
from collections.abc import AsyncIterator

from fastapi import HTTPException, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable
from core.security.live_pages import TOKEN_TTL_SECONDS, PageGrant, read_page_token
from engine.conversations.live_pages.page_script import PAGE_SCRIPT_ID, with_page_script
from engine.conversations.live_pages.manifest import load_manifest, open_page_file
from engine.conversations.live_pages.photos import LONGEST_EDGE, is_large_photo, photo_slots, shrink_photo
from engine.conversations.live_pages.uploads import find_upload, read_upload
from engine.conversations.thumbnails import etag_matches
from schema import PageManifest, PageManifestFile, PageManifestInput

#: Exact types by extension: with ``nosniff`` a browser runs a script or applies
#: a stylesheet only under its own type. Anything else is just bytes.
_TYPES = {
    "html": "text/html; charset=utf-8", "htm": "text/html; charset=utf-8", "css": "text/css; charset=utf-8",
    "js": "text/javascript; charset=utf-8", "mjs": "text/javascript; charset=utf-8",
    "json": "application/json", "svg": "image/svg+xml", "txt": "text/plain; charset=utf-8",
    "md": "text/plain; charset=utf-8", "csv": "text/csv; charset=utf-8", "tsv": "text/tab-separated-values; charset=utf-8",
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif", "webp": "image/webp",
    "avif": "image/avif", "bmp": "image/bmp", "ico": "image/x-icon",
    "mp4": "video/mp4", "m4v": "video/mp4", "webm": "video/webm", "mov": "video/quicktime", "ogv": "video/ogg",
    "mp3": "audio/mpeg", "wav": "audio/wav", "ogg": "audio/ogg", "oga": "audio/ogg", "m4a": "audio/mp4",
    "aac": "audio/aac", "flac": "audio/flac", "opus": "audio/ogg",
    "woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf", "pdf": "application/pdf",
}
_RANGE = re.compile(r"bytes=(\d{0,18})-(\d{0,18})")


def _not_found() -> HTTPException:
    return HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")


async def _opened_file(
    db: AsyncSession, token: str, path: str
) -> tuple[PageGrant, PageManifestFile | PageManifestInput]:
    """The grant and the file it asks for, or the one 404."""
    grant = read_page_token(token)
    if grant is None:
        raise _not_found()
    owned = await db.scalar(select(ConversationTable.id).where(
        ConversationTable.id == grant.conversation_id, ConversationTable.user_id == grant.user_id))
    await db.rollback()  # the connection goes back before anything slow
    manifest: PageManifest | None = await load_manifest(
        grant.user_id, grant.conversation_id, grant.version_id) if owned else None
    if manifest is None:
        raise _not_found()
    path = unicodedata.normalize("NFC", path)
    entry = next((entry for entry in (*manifest.files, *manifest.inputs) if entry.path == path), None)
    if entry is None:
        raise _not_found()
    return grant, entry


def _part(range_header: str | None, size: int) -> tuple[int, int] | None:
    """The one range asked for, both ends included, or None for the whole file.

    A range that starts past the end is a 416. A header this cannot read, or
    one with several ranges, is ignored, as the standard allows.
    """
    match = _RANGE.fullmatch((range_header or "").replace(" ", ""))
    if match is None or match.groups() == ("", ""):
        return None
    first, last = match.groups()
    if first == "":  # the last n bytes
        start, end = max(size - int(last), 0), size - 1
        if int(last) == 0:
            start = size
    else:
        start, end = int(first), min(int(last), size - 1) if last else size - 1
        if last and int(last) < int(first):
            return None
    if start >= size:
        raise HTTPException(status.HTTP_416_RANGE_NOT_SATISFIABLE, "Range Not Satisfiable",
                            headers={"Content-Range": f"bytes */{size}"})
    return start, end


async def _bytes(
    db: AsyncSession, grant: PageGrant, entry: PageManifestFile | PageManifestInput, start: int, end: int
) -> AsyncIterator[bytes]:
    """The bytes of a file from whichever side holds it. A file that is gone is the 404."""
    if isinstance(entry, PageManifestInput):
        blob_id = await find_upload(db, grant.user_id, grant.conversation_id, entry)
        if blob_id is None:
            raise _not_found()
        async for chunk in read_upload(db, blob_id, start, end):
            yield chunk
        return
    async with open_page_file(grant.user_id, grant.conversation_id, grant.version_id, entry.sha256,
                              offset=start, length=end - start + 1) as chunks:
        if chunks is None:
            raise _not_found()
        async for chunk in chunks:
            yield chunk


async def _started(chunks: AsyncIterator[bytes]) -> AsyncIterator[bytes]:
    """``chunks`` with its first one already here, so a refusal comes before the headers do."""
    first = await anext(chunks, b"")

    async def rest() -> AsyncIterator[bytes]:
        try:
            yield first
            async for chunk in chunks:
                yield chunk
        finally:
            await chunks.aclose()

    return rest()


async def serve_page_file(
    db: AsyncSession, token: str, path: str, *,
    head: bool, range_header: str | None, if_range: str | None, if_none_match: str | None,
) -> Response:
    """The response for one file of the page the token opens."""
    grant, entry = await _opened_file(db, token, path)
    extension = entry.path.rsplit(".", 1)[-1].lower()
    photo = is_large_photo(entry.path, entry.size)
    # The agent's own html goes out with a script of ours in front. A page the
    # user uploaded is their file, and goes out as it is.
    page = extension in ("html", "htm") and isinstance(entry, PageManifestFile)
    made = LONGEST_EDGE if photo else PAGE_SCRIPT_ID if page else None
    etag = f'"{entry.sha256}-{made}"' if made else f'"{entry.sha256}"'
    # The page's own files never change under one address. Its html does when our
    # script does, and an old script does not understand a newer app, so the
    # browser asks each time and gets a 304 as long as it is the same.
    kept = "no-cache" if page else f"max-age={TOKEN_TTL_SECONDS}"
    headers = {"ETag": etag, "Cache-Control": f"private, {kept}"}
    if extension in ("woff", "woff2", "ttf", "otf", "js", "mjs"):
        # A page in the sandbox has no origin, and a browser asks for a font as
        # a stranger would, and for a script where it is to tell what failed in
        # it (``page_script``). The address is what protects them, as for the rest.
        headers["Access-Control-Allow-Origin"] = "*"
    if etag_matches(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    media_type = _TYPES.get(extension, "application/octet-stream")

    if photo:
        async with photo_slots:
            raw = b"".join([chunk async for chunk in _bytes(db, grant, entry, 0, entry.size - 1)])
            small = await asyncio.to_thread(shrink_photo, raw)
        return Response(content=raw if small is None else small, headers=headers,
                        media_type=media_type if small is None else "image/webp")

    if page:  # small, and not the bytes that are stored: whole, never a part
        raw = b"".join([chunk async for chunk in _bytes(db, grant, entry, 0, entry.size - 1)]) if entry.size else b""
        sent = await asyncio.to_thread(with_page_script, raw)
        headers["Content-Length"] = str(len(sent))
        return Response(content=b"" if head else sent, headers=headers, media_type=media_type)

    headers["Accept-Ranges"] = "bytes"
    part = _part(range_header, entry.size) if not if_range or if_range.strip() == etag else None
    start, end = part or (0, entry.size - 1)
    headers["Content-Length"] = str(end - start + 1)
    code = status.HTTP_200_OK
    if part is not None:
        code = status.HTTP_206_PARTIAL_CONTENT
        headers["Content-Range"] = f"bytes {start}-{end}/{entry.size}"
    if head or entry.size == 0:
        return Response(status_code=code, headers=headers, media_type=media_type)
    chunks = await _started(_bytes(db, grant, entry, start, end))
    return StreamingResponse(chunks, status_code=code, headers=headers, media_type=media_type)


__all__ = ["serve_page_file"]
