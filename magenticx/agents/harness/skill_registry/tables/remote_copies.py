"""The shared, immutable copies of remote skills (plan 30).

A remote pool entry is a pointer into ``remote_skill_files``, keyed by the
skill's content (``content_ref``), so a skill a hundred users add is stored
once and never changes under any of them. The catalogue preview caches the
same copy before anyone adds it. Part of
:class:`harness.skill_registry.store.SkillStore`.
"""
from __future__ import annotations

from typing import Any


class RemoteCopyMixin:
    """Writes and reads of shared remote copies, over the store's connection pool (``self._pool``)."""

    # -- writes ------------------------------------------------------------
    async def put_remote_copy(
        self,
        source_id: str,
        skill_id: str,
        content_ref: str,
        files: dict[str, tuple[str, str, str]],
    ) -> None:
        """Store a verified shared copy with no pool row pointing at it.

        The catalogue preview's cache: someone opened a skill before anyone
        added it. The copy is the one an Add would write (same verified bytes,
        same content-ref key), so a later Add finds it and is a single row. One
        transaction; ``ON CONFLICT DO NOTHING`` makes a concurrent Add or
        preview of the same content harmless.
        """
        async with self._pool.connection() as conn:
            async with conn.transaction():
                await insert_remote_copy(conn, source_id, skill_id, content_ref, files)

    async def has_remote_copy(self, source_id: str, skill_id: str, content_ref: str) -> bool:
        """Whether a shared copy of this exact content is already stored."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT 1 FROM remote_skill_files "
                "WHERE source_id = %s AND skill_id = %s AND content_ref = %s LIMIT 1",
                (source_id, skill_id, content_ref),
            )
            return await cur.fetchone() is not None


    # -- reads -------------------------------------------------------------
    async def read_remote_copy(
        self, source_id: str, skill_id: str, content_ref: str
    ) -> dict[str, tuple[str, str]]:
        """The files of one shared remote copy, as ``{path: (content, encoding)}``."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT path, content, encoding FROM remote_skill_files "
                "WHERE source_id = %s AND skill_id = %s AND content_ref = %s ORDER BY path",
                (source_id, skill_id, content_ref),
            )
            rows = await cur.fetchall()
        return {row["path"]: (row["content"], row["encoding"]) for row in rows}

    async def read_remote_copy_preview(
        self,
        source_id: str,
        skill_id: str,
        content_ref: str,
        *,
        inline_limit: int,
        max_files: int,
    ) -> list[dict[str, Any]]:
        """One shared copy as the read-only viewer needs it, without its blobs.

        Returns ``{path, encoding, size, content}`` per file, sorted by path,
        at most ``max_files`` rows. ``size`` is the file's real byte length
        (base64 is sized arithmetically, never decoded); ``content`` is the
        text only for a UTF-8 file of at most ``inline_limit`` bytes and
        ``None`` otherwise, so a binary asset or a large file never leaves the
        database for a preview.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT path, encoding, "
                "CASE WHEN encoding = 'base64' "
                "THEN (length(content) / 4) * 3 - (length(content) - length(rtrim(content, '='))) "
                "ELSE octet_length(content) END AS size, "
                "CASE WHEN encoding = 'utf-8' AND octet_length(content) <= %s "
                "THEN content ELSE NULL END AS content "
                "FROM remote_skill_files "
                "WHERE source_id = %s AND skill_id = %s AND content_ref = %s "
                "ORDER BY path LIMIT %s",
                (inline_limit, source_id, skill_id, content_ref, max_files),
            )
            rows = await cur.fetchall()
        return [
            {
                "path": row["path"],
                "encoding": row["encoding"],
                "size": int(row["size"] or 0),
                "content": row["content"],
            }
            for row in rows
        ]


async def insert_remote_copy(
    conn: Any,
    source_id: str,
    skill_id: str,
    content_ref: str,
    files: dict[str, tuple[str, str, str]],
) -> None:
    """Write one shared copy's files on an open connection (the caller owns the
    transaction). The one place the copy rows are written, for an Add and for a
    catalogue preview alike."""
    async with conn.cursor() as cur:
        await cur.executemany(
            "INSERT INTO remote_skill_files "
            "(source_id, skill_id, content_ref, path, content, encoding, sha256) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s) ON CONFLICT DO NOTHING",
            [
                (source_id, skill_id, content_ref, path, content, encoding, digest)
                for path, (content, encoding, digest) in sorted(files.items())
            ],
        )
