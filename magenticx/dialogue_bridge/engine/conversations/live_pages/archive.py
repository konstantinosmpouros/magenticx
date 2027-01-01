"""A page as a ZIP that opens on any computer, streamed.

The same tree the page was written in: ``output/<folder>/…`` and ``input/…``,
so every address in it still leads to its file. The user's uploads are the
originals, never the smaller photos the browser gets. ``Open page.html`` at the
top saves the user from looking for the page inside.

Nothing is held whole: each file goes from its store into the archive and out,
a chunk at a time (``utils/zip_stream.py``).
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from html import escape

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_context, get_logger
from engine.conversations.live_pages.manifest import load_manifest, open_page_file
from engine.conversations.live_pages.uploads import find_upload, read_upload
from schema import PageManifest
from utils.zip_stream import ZipStream

logger = get_logger(__name__)

OPEN_NAME = "Open page.html"
MISSING_NAME = "Missing files.txt"
#: Worth compressing; pictures, sound and Office files already are.
_TEXT = (".html", ".htm", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".md", ".csv", ".tsv")


def _open_page(manifest: PageManifest) -> bytes:
    """A page that only leads to the real one."""
    title, target = escape(manifest.title), escape(manifest.index_path)
    return (
        f'<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>{title}</title>\n'
        f'<meta http-equiv="refresh" content="0; url={target}">\n</head>\n'
        f'<body><p><a href="{target}">{title}</a></p></body>\n</html>\n'
    ).encode()


async def page_archive(db: AsyncSession, user_id: str, conversation_id: str, version_id: str) -> \
        tuple[str, AsyncIterator[bytes]]:
    """The ZIP's file name and its bytes as they are made; a 404 when there is no such version."""
    manifest = await load_manifest(user_id, conversation_id, version_id)
    if manifest is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Page not found.")
    return f"{manifest.folder}.zip", _archive(db, user_id, conversation_id, version_id, manifest)


async def _archive(db: AsyncSession, user_id: str, conversation_id: str, version_id: str,
                   manifest: PageManifest) -> AsyncIterator[bytes]:
    context = get_context()
    archive = ZipStream()
    missing: list[str] = []

    async def entry(path: str, chunks: AsyncIterator[bytes]) -> AsyncIterator[bytes]:
        yield await archive.open(path, compress=path.lower().endswith(_TEXT))
        async for chunk in chunks:
            yield await archive.write(chunk)
        yield await archive.close()

    async def text(content: bytes) -> AsyncIterator[bytes]:
        yield content

    async for data in entry(OPEN_NAME, text(_open_page(manifest))):
        yield data
    for file in manifest.files:
        async with open_page_file(user_id, conversation_id, version_id, file.sha256) as chunks:
            if chunks is None:
                missing.append(file.path)
                continue
            async for data in entry(file.path, chunks):
                yield data
    for upload in manifest.inputs:
        blob_id = await find_upload(db, user_id, conversation_id, upload)
        if blob_id is None:
            missing.append(upload.path)
            continue
        async for data in entry(upload.path, read_upload(db, blob_id, 0, upload.size - 1)):
            yield data
    if missing:
        note = "These files of the page were deleted and are not in this archive:\n\n" + "\n".join(missing) + "\n"
        async for data in entry(MISSING_NAME, text(note.encode())):
            yield data
    yield await archive.finish()
    logger.info("live_page_downloaded", "A live page was downloaded", context=context, files=len(manifest.files),
                inputs=len(manifest.inputs), missing=len(missing), size_bytes=sum(archive.sizes.values()))


__all__ = ["MISSING_NAME", "OPEN_NAME", "page_archive"]
