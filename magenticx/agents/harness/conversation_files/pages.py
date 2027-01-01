"""A live page's versions: a folder of the agent's files, and the uploads it uses.

A live page is a folder under ``/conversation/output/`` with an ``index.html``
that the agent presented (``harness.tools.live_pages``). Each time it does, the
page as it is then becomes a row in ``conversation_page_versions``: a
**manifest** naming every file of the folder by content hash and every upload
the page uses by attachment id. No byte is copied. The page is later served,
and downloaded, from the manifest alone, so a version stays what the user saw
however the files change afterwards.

**One tree.** Paths in a manifest are the page's own: ``output/<folder>/…`` and
``input/<name>``, the same two folders the agent has under ``/conversation/``.
A page that points to ``../../input/photo.jpg`` therefore works unchanged where
the agent wrote it, where the user looks at it and in the downloaded ZIP.

**Versions belong to a branch**, like the canvas documents' (:mod:`.versions`).
They are numbered under a transaction-scoped advisory lock on (conversation,
branch, folder), and the manifest is taken in that same transaction: two
presents at once cannot get one number, and a file changed since the page was
checked is noticed (:class:`PageChanged`) instead of being stored unchecked.

**Reading one** needs the conversation and the version's id, never a branch:
the id is on the answer's card, and a fork keeps it.

The DDL lives in :mod:`.store`, beside the blobs whose lifetime the versions
share.
"""
from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Any

from psycopg.types.json import Jsonb

from core.logging import get_logger
from harness.conversation_files import paths
from harness.conversation_files.store import ConversationFileStore

logger = get_logger(__name__)

_SCOPE = (
    "conversation_id = %(conversation_id)s AND branch_thread_id = %(branch)s AND user_id = %(user_id)s"
)
_COLUMNS = "id, conversation_id, folder, version, title, manifest, created_at"


class PageChanged(Exception):
    """A file of the page changed between its check and its version."""


@dataclass(frozen=True)
class PageFile:
    """One of the agent's files, by its path in the page's tree (``output/<folder>/…``)."""

    path: str
    sha256: str
    size: int


@dataclass(frozen=True)
class PageInput:
    """One upload the page uses (``input/<name>``). Named by its attachment; the
    hash finds the same file again in a fork, whose attachments have new ids."""

    name: str
    attachment_id: str
    sha256: str
    size: int

    @property
    def path(self) -> str:
        return f"input/{self.name}"


@dataclass(frozen=True)
class PageVersion:
    """One version of a live page and everything it is made of."""

    id: str
    conversation_id: str
    folder: str
    version: int
    title: str
    files: tuple[PageFile, ...]
    inputs: tuple[PageInput, ...]
    created_at: datetime

    @property
    def total_bytes(self) -> int:
        return sum(entry.size for entry in (*self.files, *self.inputs))


def tree_path(stored_path: str) -> str:
    """A stored path in the page's tree: ``/conversation/output/x/a.css`` → ``output/x/a.css``."""
    return stored_path[len(paths.CONVERSATION_ROOT) + 1:]


def _manifest(files: Sequence[PageFile], inputs: Sequence[PageInput]) -> dict[str, Any]:
    return {"files": [asdict(entry) for entry in files], "inputs": [asdict(entry) for entry in inputs]}


def _version(row: dict[str, Any]) -> PageVersion:
    manifest = row["manifest"]
    return PageVersion(
        id=str(row["id"]),
        conversation_id=row["conversation_id"],
        folder=row["folder"],
        version=int(row["version"]),
        title=row["title"],
        files=tuple(PageFile(**entry) for entry in manifest["files"]),
        inputs=tuple(PageInput(**entry) for entry in manifest["inputs"]),
        created_at=row["created_at"],
    )


class PageVersionStore(ConversationFileStore):
    """The live pages of one user's conversations, over the file store's tables.

    A subclass for the same reason as the documents' store: a version names the
    file store's blobs and is written against its file rows, in one transaction.
    """

    async def record(
        self, user_id: str, conversation_id: str, folder: str, *,
        title: str, files: Sequence[PageFile], inputs: Sequence[PageInput], run_id: str | None,
    ) -> PageVersion:
        """Store the page as its next version, exactly as it was checked.

        ``files`` is the folder as the caller read it. When the folder is not
        that any more, nothing is stored and :class:`PageChanged` says so. A
        page presented again unchanged, title included, keeps its version.
        """
        lower, upper = paths.children_range(f"{paths.OUTPUT_PREFIX}{folder}")
        scope = {"user_id": user_id, "conversation_id": conversation_id, "folder": folder}
        async with self._connect(user_id, conversation_id) as conn, conn.transaction():
            await conn.execute(
                "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                (f"conversation_page_versions\n{conversation_id}\n{self._branch}\n{folder}",),
            )
            # FOR SHARE: a file cannot be replaced, and its blob collected,
            # before the version names it too.
            cur = await conn.execute(
                f"SELECT path, sha256 FROM conversation_files WHERE {_SCOPE} "  # nosec B608
                "AND path >= %(lower)s AND path < %(upper)s FOR SHARE",
                {**scope, "lower": lower, "upper": upper},
            )
            current = {tree_path(row["path"]): row["sha256"] for row in await cur.fetchall()}
            if current != {entry.path: entry.sha256 for entry in files}:
                raise PageChanged(folder)
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM conversation_page_versions WHERE {_SCOPE} "  # nosec B608
                "AND folder = %(folder)s ORDER BY version DESC LIMIT 1",
                scope,
            )
            row = await cur.fetchone()
            latest = _version(row) if row else None
            if latest and (latest.title, latest.files, latest.inputs) == (title, tuple(files), tuple(inputs)):
                return latest
            page_id = uuid.uuid4()
            cur = await conn.execute(
                "INSERT INTO conversation_page_versions (conversation_id, branch_thread_id, id, user_id, folder, "
                "version, title, manifest, source_run_id, message_id) "
                "VALUES (%(conversation_id)s, %(branch)s, %(id)s, %(user_id)s, %(folder)s, %(version)s, %(title)s, "
                f"%(manifest)s, %(run_id)s, %(message_id)s) RETURNING {_COLUMNS}",  # nosec B608
                {**scope, "id": page_id, "version": latest.version + 1 if latest else 1, "title": title,
                 "manifest": Jsonb(_manifest(files, inputs)), "run_id": run_id},
            )
            saved = _version(await cur.fetchone())
            await conn.execute(
                "INSERT INTO conversation_page_blobs (conversation_id, branch_thread_id, page_id, user_id, sha256) "
                "SELECT %(conversation_id)s, %(branch)s, %(id)s, %(user_id)s, unnest(%(hashes)s::text[])",
                {**scope, "id": page_id, "hashes": sorted({entry.sha256 for entry in files})},
            )
        logger.info("page_version_saved", "Stored a version of a live page", version=saved.version,
                    files=len(files), inputs=len(inputs), size_bytes=saved.total_bytes)
        return saved

    async def latest_number(self, user_id: str, conversation_id: str, folder: str) -> int | None:
        """The number of the page's latest version on this branch, or None when it was never shown there."""
        async with self._connect(user_id, conversation_id) as conn:
            cur = await conn.execute(
                f"SELECT max(version) AS latest FROM conversation_page_versions WHERE {_SCOPE} "  # nosec B608
                "AND folder = %(folder)s",
                {"user_id": user_id, "conversation_id": conversation_id, "folder": folder},
            )
            return (await cur.fetchone())["latest"]

    async def latest(self, user_id: str, conversation_id: str, folder: str) -> PageVersion | None:
        """The page's latest version on this branch, or None when it was never shown there."""
        async with self._connect(user_id, conversation_id) as conn:
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM conversation_page_versions WHERE {_SCOPE} "  # nosec B608
                "AND folder = %(folder)s ORDER BY version DESC LIMIT 1",
                {"user_id": user_id, "conversation_id": conversation_id, "folder": folder},
            )
            row = await cur.fetchone()
        return _version(row) if row else None

    async def latest_titles(self, user_id: str, conversation_id: str) -> dict[str, str]:
        """Every page the user has on this branch: its folder and its latest version's title."""
        async with self._connect(user_id, conversation_id) as conn:
            cur = await conn.execute(
                f"SELECT DISTINCT ON (folder) folder, title FROM conversation_page_versions WHERE {_SCOPE} "  # nosec B608
                "ORDER BY folder, version DESC",
                {"user_id": user_id, "conversation_id": conversation_id},
            )
            return {row["folder"]: row["title"] for row in await cur.fetchall()}

    async def folders_written_by(self, user_id: str, conversation_id: str, run_id: str) -> set[str]:
        """The folders under output/ with a file this run was the last to write.

        From the files themselves, so it holds in a run that went on after an
        approval, and for what a command wrote.
        """
        lower, upper = paths.children_range(paths.OUTPUT_DIR)
        async with self._connect(user_id, conversation_id) as conn:
            cur = await conn.execute(
                f"SELECT path FROM conversation_files WHERE {_SCOPE} "  # nosec B608
                "AND path >= %(lower)s AND path < %(upper)s AND source_run_id = %(run_id)s",
                {"user_id": user_id, "conversation_id": conversation_id, "lower": lower, "upper": upper,
                 "run_id": run_id},
            )
            return {folder for row in await cur.fetchall() if (folder := paths.output_folder(row["path"]))}

    async def get(self, user_id: str, conversation_id: str, version_id: uuid.UUID) -> PageVersion | None:
        """One version by its id, whichever branches of the conversation hold it."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_COLUMNS} FROM conversation_page_versions "  # nosec B608
                "WHERE conversation_id = %(conversation_id)s AND user_id = %(user_id)s AND id = %(id)s LIMIT 1",
                {"conversation_id": conversation_id, "user_id": user_id, "id": version_id},
            )
            row = await cur.fetchone()
        return _version(row) if row else None

    async def read_file(
        self, user_id: str, conversation_id: str, version_id: uuid.UUID, sha256: str
    ) -> bytes | None:
        """The bytes of one of a version's own files, or None when it names no such file."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT b.cipher, b.data FROM conversation_page_blobs p "
                "JOIN conversation_file_blobs b ON b.user_id = p.user_id AND b.sha256 = p.sha256 "
                "WHERE p.conversation_id = %(conversation_id)s AND p.user_id = %(user_id)s "
                "AND p.page_id = %(id)s AND p.sha256 = %(sha256)s LIMIT 1",
                {"conversation_id": conversation_id, "user_id": user_id, "id": version_id, "sha256": sha256},
            )
            row = await cur.fetchone()
        return self._cipher.decrypt(row["cipher"], bytes(row["data"])) if row else None

    async def page_of_versions(
        self, user_id: str, after: tuple[str, uuid.UUID], limit: int
    ) -> list[PageVersion]:
        """The user's page versions after a (conversation, id), once each, for the data export."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT DISTINCT ON (conversation_id, id) {_COLUMNS} FROM conversation_page_versions "  # nosec B608
                "WHERE user_id = %(user_id)s AND (conversation_id, id) > (%(conversation_id)s, %(id)s) "
                "ORDER BY conversation_id, id LIMIT %(limit)s",
                {"user_id": user_id, "conversation_id": after[0], "id": after[1], "limit": limit},
            )
            return [_version(row) for row in await cur.fetchall()]


__all__ = ["PageChanged", "PageFile", "PageInput", "PageVersion", "PageVersionStore", "tree_path"]
