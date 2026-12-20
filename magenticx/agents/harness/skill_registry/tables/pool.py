"""A user's skill pool and which of its skills each agent has switched on.

``skill_pool`` holds one row per skill a user holds (tombstoned, never deleted,
while the user lives), ``skill_files`` the bytes of their ``custom`` skills,
and ``agent_skills`` the tier ② assignments. Part of
:class:`harness.skill_registry.store.SkillStore`; the skill routes call these.
"""
from __future__ import annotations

from typing import Any, Optional

from harness.skill_registry.tables.remote_copies import insert_remote_copy
from harness.skill_registry.tables.rows import (
    POOL_COLUMNS,
    POOL_TYPE_CUSTOM,
    POOL_TYPE_GLOBAL,
    POOL_TYPE_REMOTE,
    pool_row,
)


class SkillPoolMixin:
    """Pool CRUD and per-agent assignment, over the store's connection pool (``self._pool``)."""

    # -- pool CRUD (used by the skill routes) ------------------------------
    async def list_pool(self, user_id: str) -> list[dict[str, Any]]:
        """Every live pool entry for this user, newest name order stable."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {POOL_COLUMNS} "  # nosec B608
                "FROM skill_pool WHERE user_id = %s AND deleted_at IS NULL "
                "ORDER BY skill_name",
                (user_id,),
            )
            rows = await cur.fetchall()
        return [pool_row(row) for row in rows]

    async def get_pool_entry(self, user_id: str, skill_name: str) -> Optional[dict[str, Any]]:
        """One live pool entry, or ``None`` when the user does not hold it."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {POOL_COLUMNS} "  # nosec B608
                "FROM skill_pool WHERE user_id = %s AND skill_name = %s "
                "AND deleted_at IS NULL",
                (user_id, skill_name),
            )
            row = await cur.fetchone()
        return None if row is None else pool_row(row)

    async def add_global(
        self, user_id: str, skill_name: str, *, category: str, description: str = ""
    ) -> None:
        """Reference a catalogue skill. No content is copied — that is the point."""
        async with self._pool.connection() as conn:
            await conn.execute(
                "INSERT INTO skill_pool (user_id, skill_name, type, category, description, "
                "added_at, deleted_at) VALUES (%s, %s, %s, %s, %s, now(), NULL) "
                "ON CONFLICT (user_id, skill_name) DO UPDATE SET "
                "type = EXCLUDED.type, category = EXCLUDED.category, "
                "description = EXCLUDED.description, deleted_at = NULL",
                (user_id, skill_name, POOL_TYPE_GLOBAL, category, description),
            )

    async def add_custom(
        self,
        user_id: str,
        skill_name: str,
        *,
        files: dict[str, tuple[str, str]],
        description: str = "",
        origin: str = "user",
        created_by_agent: str | None = None,
    ) -> None:
        """Create or replace a user-authored skill and all of its files.

        ``files`` maps a relative path to ``(content, encoding)``. A skill folder
        may carry binary assets, so the encoding travels with the bytes rather
        than being guessed from the extension on read.

        Replace, not merge: a save carries the whole folder, so a file the user
        removed must not survive as a leftover row.
        """
        async with self._pool.connection() as conn:
            async with conn.transaction():
                await conn.execute(
                    "INSERT INTO skill_pool (user_id, skill_name, type, category, "
                    "description, origin, created_by_agent, added_at, deleted_at) "
                    "VALUES (%s, %s, %s, '', %s, %s, %s, now(), NULL) "
                    "ON CONFLICT (user_id, skill_name) DO UPDATE SET "
                    "type = EXCLUDED.type, description = EXCLUDED.description, "
                    "origin = EXCLUDED.origin, "
                    "created_by_agent = EXCLUDED.created_by_agent, "
                    "deleted_at = NULL",
                    (user_id, skill_name, POOL_TYPE_CUSTOM, description, origin,
                     created_by_agent),
                )
                await conn.execute(
                    "DELETE FROM skill_files WHERE user_id = %s AND skill_name = %s",
                    (user_id, skill_name),
                )
                for path, (content, encoding) in files.items():
                    await conn.execute(
                        "INSERT INTO skill_files "
                        "(user_id, skill_name, path, content, encoding) "
                        "VALUES (%s, %s, %s, %s, %s)",
                        (user_id, skill_name, path, content, encoding),
                    )

    async def add_remote(
        self,
        user_id: str,
        skill_name: str,
        *,
        source_id: str,
        content_ref: str,
        source_commit: str,
        licence: Optional[str],
        category: str = "",
        description: str = "",
        files: Optional[dict[str, tuple[str, str, str]]] = None,
    ) -> None:
        """Reference a remote skill's shared copy, writing the copy first if new.

        ``files`` maps a relative path to ``(content, encoding, sha256)`` and is
        ``None`` when the copy already exists (someone added this skill at this
        content before), in which case the Add is a single row — O(1), like a
        global entry. Copy and pool row commit together or not at all.

        ``ON CONFLICT DO NOTHING`` on the copy makes two users adding the same
        skill at once safe: identical content under an identical key.
        """
        async with self._pool.connection() as conn:
            async with conn.transaction():
                if files:
                    await insert_remote_copy(conn, source_id, skill_name, content_ref, files)
                await conn.execute(
                    "INSERT INTO skill_pool (user_id, skill_name, type, category, description, "
                    "origin, created_by_agent, source_id, source_ref, source_commit, licence, "
                    "added_at, deleted_at) "
                    "VALUES (%s, %s, %s, %s, %s, 'user', NULL, %s, %s, %s, %s, now(), NULL) "
                    "ON CONFLICT (user_id, skill_name) DO UPDATE SET "
                    "type = EXCLUDED.type, category = EXCLUDED.category, "
                    "description = EXCLUDED.description, origin = EXCLUDED.origin, "
                    "created_by_agent = NULL, source_id = EXCLUDED.source_id, "
                    "source_ref = EXCLUDED.source_ref, source_commit = EXCLUDED.source_commit, "
                    "licence = EXCLUDED.licence, added_at = now(), deleted_at = NULL",
                    (user_id, skill_name, POOL_TYPE_REMOTE, category, description,
                     source_id, content_ref, source_commit, licence),
                )


    async def remove(self, user_id: str, skill_name: str) -> bool:
        """Drop a skill from the pool, its files, and every agent assignment.

        Tombstoned rather than deleted so a name the user removed does not come
        back from a stale read. Returns whether anything was held.
        """
        async with self._pool.connection() as conn:
            async with conn.transaction():
                cur = await conn.execute(
                    "UPDATE skill_pool SET deleted_at = now() "
                    "WHERE user_id = %s AND skill_name = %s AND deleted_at IS NULL",
                    (user_id, skill_name),
                )
                removed = cur.rowcount > 0
                await conn.execute(
                    "DELETE FROM skill_files WHERE user_id = %s AND skill_name = %s",
                    (user_id, skill_name),
                )
                # Cascade: an assignment to a skill the user no longer holds
                # would mount a folder with nothing behind it.
                await conn.execute(
                    "DELETE FROM agent_skills WHERE user_id = %s AND skill_name = %s",
                    (user_id, skill_name),
                )
        return removed

    async def purge_user(self, user_id: str) -> dict[str, int]:
        """Delete everything skill-related the user holds (plan 32).

        Unlike :meth:`remove` this is a real ``DELETE`` of the pool rows,
        tombstones included: the tombstone guards a *living* user's view, and
        there is no user left to read it. The shared copies of remote skills
        are public content keyed by commit, not the user's — they stay.
        One transaction; idempotent.
        """
        async with self._pool.connection() as conn:
            async with conn.transaction():
                assignments = await conn.execute(
                    "DELETE FROM agent_skills WHERE user_id = %s", (user_id,)
                )
                files = await conn.execute(
                    "DELETE FROM skill_files WHERE user_id = %s", (user_id,)
                )
                pool = await conn.execute(
                    "DELETE FROM skill_pool WHERE user_id = %s", (user_id,)
                )
                return {
                    "agent_skills": assignments.rowcount,
                    "skill_files": files.rowcount,
                    "skill_pool": pool.rowcount,
                }

    # -- per-agent assignment ---------------------------------------------
    async def list_agent_skills(self, user_id: str, agent_slug: str) -> list[str]:
        """Skill names this user switched on for this agent (tier ②)."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT a.skill_name FROM agent_skills a "
                "JOIN skill_pool p ON p.user_id = a.user_id AND p.skill_name = a.skill_name "
                "WHERE a.user_id = %s AND a.agent_slug = %s AND p.deleted_at IS NULL "
                "ORDER BY a.skill_name",
                (user_id, agent_slug),
            )
            rows = await cur.fetchall()
        return [row["skill_name"] for row in rows]

    async def assign(self, user_id: str, agent_slug: str, skill_name: str) -> None:
        async with self._pool.connection() as conn:
            await conn.execute(
                "INSERT INTO agent_skills (user_id, agent_slug, skill_name) "
                "VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
                (user_id, agent_slug, skill_name),
            )

    async def unassign(self, user_id: str, agent_slug: str, skill_name: str) -> None:
        async with self._pool.connection() as conn:
            await conn.execute(
                "DELETE FROM agent_skills "
                "WHERE user_id = %s AND agent_slug = %s AND skill_name = %s",
                (user_id, agent_slug, skill_name),
            )
