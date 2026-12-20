"""What the remote skill sync writes: the catalogue, its manifests and per-source state.

The sync (``harness.skill_registry.remote.sync``) replaces one source's slice
of ``skill_catalogue`` and ``remote_skill_manifest`` per pass, in one
transaction, records the outcome in ``remote_skill_sources``, and holds an
advisory lock so two replicas never sync at once. Part of
:class:`harness.skill_registry.store.SkillStore`.
"""
from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any, AsyncGenerator, Iterable, Optional

from harness.skill_registry.tables.rows import CATALOGUE_COLUMNS, CatalogueEntry, catalogue_row

#: Session-level advisory lock key for the remote sync. Any constant works as
#: long as nothing else in `agent_runtime` uses it; this one spells "skil5".
_SYNC_LOCK_KEY = 0x736B696C35


class CatalogueSyncMixin:
    """The sync's side of the catalogue, over the store's connection pool (``self._pool``)."""

    # -- catalogue: sync side ----------------------------------------------
    @asynccontextmanager
    async def sync_lock(self) -> AsyncGenerator[bool, None]:
        """Hold the sync's advisory lock for the duration of the block.

        Yields whether the lock was taken. Session-level, on one checked-out
        connection, so it is released when that connection's block exits even
        if the pass raises — and two replicas can never sync at once.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute("SELECT pg_try_advisory_lock(%s) AS taken", (_SYNC_LOCK_KEY,))
            row = await cur.fetchone()
            taken = bool(row and row["taken"])
            try:
                yield taken
            finally:
                if taken:
                    await conn.execute("SELECT pg_advisory_unlock(%s)", (_SYNC_LOCK_KEY,))

    async def get_source_state(self, source_id: str) -> Optional[dict[str, Any]]:
        """What the last sync of this source recorded, or ``None`` if never synced."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT source_id, source_ref, synced_at, last_error, skill_count, admitted_count "
                "FROM remote_skill_sources WHERE source_id = %s",
                (source_id,),
            )
            row = await cur.fetchone()
        return None if row is None else dict(row)

    async def list_source_states(self) -> list[dict[str, Any]]:
        """Every source's last sync outcome — the ops view."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT source_id, source_ref, synced_at, last_error, skill_count, admitted_count "
                "FROM remote_skill_sources ORDER BY source_id"
            )
            rows = await cur.fetchall()
        return [dict(row) for row in rows]

    async def list_catalogue(self, source_id: str) -> dict[str, dict[str, Any]]:
        """Every row this source has, refused ones included, keyed by skill id.

        The sync reads it to decide which skills changed: a row whose
        ``meta_sha`` still matches upstream is reused without a single read.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {CATALOGUE_COLUMNS} FROM skill_catalogue WHERE source_id = %s",  # nosec B608
                (source_id,),
            )
            rows = await cur.fetchall()
        return {row["skill_id"]: catalogue_row(row) for row in rows}

    async def apply_source_sync(
        self,
        source_id: str,
        *,
        source_ref: str,
        entries: list[CatalogueEntry],
        manifests: Optional[dict[str, list[tuple[str, str, int]]]],
        record_state: bool = True,
    ) -> None:
        """Replace this source's slice of the catalogue, in one transaction.

        * Every entry is upserted and un-withdrawn.
        * A row the pass did not see is **withdrawn, not deleted**: users who
          hold that skill keep their pinned copy, and nobody new can add it.
        * ``manifests`` (``skill_id → [(path, blob_sha, size)]``) replaces the
          source's file lists wholesale; ``None`` leaves them alone (a source
          with no per-file manifest, or the platform's own catalogue).

        Either all of it lands or none of it does — a sync never leaves the
        catalogue half-updated for a search to read.
        """
        seen = [entry.skill_id for entry in entries]
        admitted = sum(1 for entry in entries if entry.refusal is None)
        async with self._pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    if entries:
                        await cur.executemany(
                            "INSERT INTO skill_catalogue (source_id, skill_id, name, description, "
                            "category, licence, risk, source_ref, entry_path, meta_sha, content_ref, "
                            "artifact_url, artifact_type, refusal, withdrawn_at, updated_at) "
                            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NULL, now()) "
                            "ON CONFLICT (source_id, skill_id) DO UPDATE SET "
                            "name = EXCLUDED.name, description = EXCLUDED.description, "
                            "category = EXCLUDED.category, licence = EXCLUDED.licence, "
                            "risk = EXCLUDED.risk, source_ref = EXCLUDED.source_ref, "
                            "entry_path = EXCLUDED.entry_path, meta_sha = EXCLUDED.meta_sha, "
                            "content_ref = EXCLUDED.content_ref, artifact_url = EXCLUDED.artifact_url, "
                            "artifact_type = EXCLUDED.artifact_type, refusal = EXCLUDED.refusal, "
                            "withdrawn_at = NULL, updated_at = now()",
                            [
                                (source_id, e.skill_id, e.name, e.description, e.category,
                                 e.licence, e.risk, e.source_ref, e.entry_path, e.meta_sha,
                                 e.content_ref, e.artifact_url, e.artifact_type, e.refusal)
                                for e in entries
                            ],
                        )
                    await cur.execute(
                        "UPDATE skill_catalogue SET withdrawn_at = now(), updated_at = now() "
                        "WHERE source_id = %s AND withdrawn_at IS NULL "
                        "AND NOT (skill_id = ANY(%s))",
                        (source_id, seen),
                    )
                    if manifests is not None:
                        await cur.execute(
                            "DELETE FROM remote_skill_manifest WHERE source_id = %s", (source_id,)
                        )
                        rows = [
                            (source_id, skill_id, path, blob_sha, size)
                            for skill_id, files in manifests.items()
                            for path, blob_sha, size in files
                        ]
                        if rows:
                            await cur.executemany(
                                "INSERT INTO remote_skill_manifest "
                                "(source_id, skill_id, path, blob_sha, size) "
                                "VALUES (%s, %s, %s, %s, %s)",
                                rows,
                            )
                    if record_state:
                        await cur.execute(
                            "INSERT INTO remote_skill_sources (source_id, source_ref, synced_at, "
                            "last_error, skill_count, admitted_count) "
                            "VALUES (%s, %s, now(), NULL, %s, %s) "
                            "ON CONFLICT (source_id) DO UPDATE SET source_ref = EXCLUDED.source_ref, "
                            "synced_at = now(), last_error = NULL, "
                            "skill_count = EXCLUDED.skill_count, admitted_count = EXCLUDED.admitted_count",
                            (source_id, source_ref, len(entries), admitted),
                        )

    async def reconcile_platform_skills(
        self, names: Iterable[str], refusal: str
    ) -> list[dict[str, Any]]:
        """Keep the catalogue in line with the platform skills (plan 44).

        A remote row whose id or name is a platform skill is refused with
        ``refusal`` and its file manifest dropped, so it can neither be found
        nor added: the platform's local copy is the only one. A row refused this
        way whose name is no longer a platform skill makes its source re-sync
        from scratch on the next pass (its ``source_ref`` is cleared), which
        re-admits it on its own merits. Runs every pass, since a source whose
        upstream did not move is otherwise skipped as "unchanged".

        Returns the live platform-covered rows (``source_id``, ``skill_id``,
        ``content_ref``, ``source_ref``), for the update-available check.
        """
        names = list(names)
        async with self._pool.connection() as conn:
            async with conn.transaction():
                async with conn.cursor() as cur:
                    await cur.execute(
                        "UPDATE skill_catalogue SET refusal = %s, updated_at = now() "
                        "WHERE (skill_id = ANY(%s) OR name = ANY(%s)) "
                        "AND refusal IS DISTINCT FROM %s",
                        (refusal, names, names, refusal),
                    )
                    await cur.execute(
                        "DELETE FROM remote_skill_manifest m USING skill_catalogue c "
                        "WHERE m.source_id = c.source_id AND m.skill_id = c.skill_id "
                        "AND c.refusal = %s",
                        (refusal,),
                    )
                    await cur.execute(
                        "UPDATE remote_skill_sources SET source_ref = NULL "
                        "WHERE source_id IN (SELECT source_id FROM skill_catalogue "
                        "WHERE refusal = %s AND NOT (skill_id = ANY(%s) OR name = ANY(%s)))",
                        (refusal, names, names),
                    )
                    await cur.execute(
                        "SELECT source_id, skill_id, content_ref, source_ref FROM skill_catalogue "
                        "WHERE refusal = %s AND withdrawn_at IS NULL "
                        "AND (skill_id = ANY(%s) OR name = ANY(%s)) ORDER BY source_id, skill_id",
                        (refusal, names, names),
                    )
                    return list(await cur.fetchall())

    async def record_source_error(self, source_id: str, reason: str) -> None:
        """Note a failed pass without touching the catalogue.

        The previous rows stay exactly as they were — a source that cannot be
        read keeps serving its last good catalogue rather than going empty.
        """
        async with self._pool.connection() as conn:
            await conn.execute(
                "INSERT INTO remote_skill_sources (source_id, last_error, synced_at) "
                "VALUES (%s, %s, now()) "
                "ON CONFLICT (source_id) DO UPDATE SET last_error = EXCLUDED.last_error, "
                "synced_at = now()",
                (source_id, reason[:200]),
            )
