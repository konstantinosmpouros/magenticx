"""What the bridge asks of a conversation's live pages: a version's manifest, and its files.

Thin over :class:`~harness.conversation_files.PageVersionStore`; the routes in
``router/live_pages.py`` only translate. A version is named by its id alone,
never with a branch: the id comes from the card of the answer that made it.
"""
from __future__ import annotations

import uuid
from dataclasses import asdict

from harness.conversation_files import PageVersionStore
from harness.memory import get_memory_pool
from schema import PageFileOut, PageInputOut, PageVersionOut


def _store() -> PageVersionStore:
    return PageVersionStore(get_memory_pool())


async def read_page_version(user_id: str, conversation_id: str, version_id: uuid.UUID) -> PageVersionOut | None:
    """One version's manifest, or None when the conversation has no such version."""
    page = await _store().get(user_id, conversation_id, version_id)
    if page is None:
        return None
    return PageVersionOut(
        id=page.id, folder=page.folder, version=page.version, title=page.title, created_at=page.created_at,
        files=[PageFileOut(**asdict(entry)) for entry in page.files],
        inputs=[PageInputOut(**asdict(entry)) for entry in page.inputs],
    )


async def read_page_file(
    user_id: str, conversation_id: str, version_id: uuid.UUID, sha256: str, *,
    offset: int = 0, length: int | None = None,
) -> bytes | None:
    """One of the version's own files, or a part of it; None when the version names no such file.

    The part is cut after decrypting: a blob is encrypted whole. What it saves
    is the way to the browser, for a player that asks for a video piece by piece.
    """
    data = await _store().read_file(user_id, conversation_id, version_id, sha256)
    if data is None:
        return None
    return data[offset:] if length is None else data[offset:offset + length]


__all__ = ["read_page_file", "read_page_version"]
