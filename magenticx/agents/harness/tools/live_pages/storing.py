"""A page's folder, checked and stored as a version, whoever asks for it.

``present_page`` does when the agent calls it, and the end of the run does for
a page that changed and was not presented (:mod:`.ending`): one way in, so what
the user is shown was always checked.
"""
from __future__ import annotations

import asyncio
from collections.abc import Sequence

from harness.conversation_files import ConversationFiles, PageVersionStore
from harness.conversation_files.pages import PageChanged, PageFile, PageVersion, tree_path
from harness.conversation_files.paths import CONVERSATION_ROOT, OUTPUT_PREFIX
from harness.tools.live_pages.check import (
    INDEX,
    MAX_FILES,
    MAX_TEXT_BYTES,
    TEXT_EXTENSIONS,
    PageCheck,
    check_page,
    extension,
    file_kind,
)

#: Checks of a page whose files keep changing under them (a sub-agent still writing).
_ATTEMPTS = 3


async def page_files(files: ConversationFiles, folder: str) -> list[PageFile]:
    """The page's own files as they are now, index first: the order a version keeps them in."""
    root = f"{OUTPUT_PREFIX}{folder}/"
    entries = await files.store.list_files(files.user_id, files.conversation_id, root)
    entries.sort(key=lambda entry: (entry.path != f"{root}{INDEX}", entry.path))
    return [PageFile(path=tree_path(entry.path), sha256=entry.sha256, size=entry.size) for entry in entries]


def is_text(entry: PageFile) -> bool:
    """Whether the check reads the file: html, css, js and the like, of a size it can."""
    return extension(entry.path) in TEXT_EXTENSIONS and entry.size <= MAX_TEXT_BYTES


async def read_page(files: ConversationFiles, folder: str, named: Sequence[str]) -> tuple[list[PageFile], PageCheck]:
    """The page's folder as it is now, index first, and what the check says of it."""
    page = await page_files(files, folder)
    if len(page) > MAX_FILES:  # said before anything is read
        return page, PageCheck(problems=[f"The folder has {len(page)} files; the most is {MAX_FILES}."])
    read = await files.store.read_many(files.user_id, files.conversation_id, [
        f"{CONVERSATION_ROOT}/{entry.path}" for entry in page if is_text(entry)
    ])
    uploads = await files.inputs.files()

    def check() -> PageCheck:
        texts = {tree_path(path): data.decode("utf-8-sig", errors="replace") for path, data in read.items()}
        return check_page(folder, page, texts, uploads, named)

    return page, await asyncio.to_thread(check)


async def store_page(files: ConversationFiles, pages: PageVersionStore, folder: str, title: str,
                      named: Sequence[str]) -> PageVersion | list[str]:
    """Check the page and store it as it was checked: its version, or what to fix."""
    for _ in range(_ATTEMPTS):
        page, found = await read_page(files, folder, named)
        if found.problems:
            return found.problems
        try:
            return await pages.record(files.user_id, files.conversation_id, folder, title=title, files=page,
                                      inputs=found.inputs, run_id=files.run_id)
        except PageChanged:
            continue  # something wrote to the folder meanwhile: read it again
    return ["The page's files are still being changed. Call present_page once they are finished."]


def ready_event(page: PageVersion) -> dict[str, object]:
    """The ``PAGE_READY`` value of a version."""
    def entry(path: str, size: int) -> dict[str, object]:
        return {"path": path, "size": size, "kind": file_kind(path)}

    return {
        "folder": page.folder, "title": page.title, "versionId": page.id, "version": page.version,
        "files": [entry(item.path, item.size) for item in page.files],
        "inputs": [entry(item.path, item.size) for item in page.inputs],
        "totalBytes": page.total_bytes,
    }


__all__ = ["is_text", "page_files", "read_page", "ready_event", "store_page"]
