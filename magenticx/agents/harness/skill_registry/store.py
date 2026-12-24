"""Skills, stored in ``agent_runtime`` — no per-user filesystem underneath.

A user's skills used to live as directories on the agents volume, with a second
copy of the same bytes in ``chat_db`` and a 900-second loop reading, hashing and
reconciling both for **every user** whether or not anything had changed. That is
``O(content x users)` forever, so it does not degrade gracefully — it degrades
linearly with signups.

They now live in this database, and ``/skills/`` and ``/default_skills/`` are
*virtual* routes over it. There is one copy, so there is nothing to reconcile.

**Why ``agent_runtime`` and not ``chat_db``:** the consumer owns the store. An
agent reads its skills on every run; the Skills tab reads them when somebody
opens it. Keeping them in this service's own database makes the hot path a local
read and leaves the rare path as the HTTP call the bridge already makes — the
exact shape ``/memories/`` has, mirrored rather than reinvented.

**This store is also the resolver.** A pool entry is one of three kinds and only
one of them keeps its files in rows of its own:

* ``custom`` — the user authored it; the bytes are in ``skill_files``.
* ``global`` — **legacy**: a *reference* into the bundled catalogue plan 30
  deleted from the image. No rows, no copy; reads are still served from
  ``global/skills/<category>/<name>/`` on the volume so an entry a user holds
  keeps working until it is pruned. Nothing creates one any more.
* ``remote`` — added from a remote source (plan 30). Also a pointer, into a
  **shared, immutable** copy in ``remote_skill_files`` keyed by the skill's
  content, so a skill a hundred users add is stored once and never changes
  under any of them.

Doing that dispatch inside the store means the mount stays one plain
``StoreBackend`` and inherits its directory synthesis (``ls`` splits keys on
``/`` and reports the first segment with ``is_dir=True``), which is what
``SkillsMiddleware`` discovery needs. No bespoke backend, no new contract.

**The store is assembled from the table modules** of
:mod:`harness.skill_registry.tables` — the pool and its assignments, the shared
remote copies, the catalogue's sync and search sides, the export's paged reads —
so each group of tables has one module. This one keeps what makes it a
``BaseStore``: the schema setup, the per-kind file dispatch and the read-only
mount face.

**The catalogue lives here too.** ``skill_catalogue`` indexes every remote
skill the sync has seen, so one full-text query answers the Skills tab's search.
Refused skills are kept as rows with their reason — that is what lets the next
sync skip re-reading them — and are never returned by a search or accepted by
an Add.
"""
from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from langgraph.store.base import (
    BaseStore,
    GetOp,
    Item,
    ListNamespacesOp,
    PutOp,
    Result,
    SearchItem,
    SearchOp,
)

from core.logging import get_logger
from harness.filesystem import layout
from harness.skill_registry.tables.catalogue_search import CatalogueSearchMixin
from harness.skill_registry.tables.catalogue_sync import CatalogueSyncMixin
from harness.skill_registry.tables.export import SkillExportMixin
from harness.skill_registry.tables.pool import SkillPoolMixin
from harness.skill_registry.tables.remote_copies import RemoteCopyMixin
from harness.skill_registry.tables.rows import POOL_TYPE_GLOBAL, POOL_TYPE_REMOTE, TIER_ASSIGNED
from harness.skill_registry.tables.schema import COMMENTS, DDL

logger = get_logger(__name__)


def catalogue_dir(category: str, skill_name: str) -> Path:
    """On-disk folder of a legacy catalogue skill.

    The image no longer ships the bundled catalogue (plan 30), but what an
    earlier image seeded is still on the volume, and a ``global`` pool entry
    reads from there until it is pruned.
    """
    return layout.global_skills_root() / category / skill_name


class SkillStore(
    SkillPoolMixin,
    RemoteCopyMixin,
    CatalogueSyncMixin,
    CatalogueSearchMixin,
    SkillExportMixin,
    BaseStore,
):
    """``BaseStore`` over the skill tables, scoped by namespace.

    Namespace is ``(user_id, agent_slug, tier)``. Two mounts share one store and
    differ only by tier, so ``/skills/`` and ``/default_skills/`` cannot see each
    other's entries even though they read the same tables.

    Keys are **route-relative absolute paths** — ``/<skill>/SKILL.md`` — with the
    mount prefix already stripped by ``CompositeBackend``. The leading slash is
    load-bearing: ``StoreBackend.ls`` prefix-matches on it and reports the key
    verbatim as the file path, so a relative key is invisible to ``ls``/``glob``.

    Only :meth:`abatch` is abstract on ``BaseStore`` — ``get``/``search`` and
    friends are defined in terms of it — so the read surface here is small
    despite backing a full file API.
    """

    supports_ttl = False

    def __init__(self, pool: Any) -> None:
        self._pool = pool
        # Captured for the sync `batch` bridge below. Safe to take here: every
        # construction site (the mount factory, the skill routes) runs on the
        # service's event loop.
        try:
            self._loop = asyncio.get_running_loop()
        except RuntimeError:
            self._loop = None

    # -- schema -----------------------------------------------------------
    async def setup(self) -> None:
        """Create the tables if absent.

        ``agent_runtime`` has no alembic chain; DDL-on-boot is the convention the
        checkpointer established and agent memory follows. The trade is
        deliberate: no versioned history for these tables.
        """
        async with self._pool.connection() as conn:
            await conn.execute(DDL)
            for statement in COMMENTS:
                await conn.execute(statement)

    # -- file reads (the mount) -------------------------------------------
    async def read_files(
        self, user_id: str, skill_name: str
    ) -> dict[str, tuple[str, str]]:
        """Every file of one skill as ``{relative path: (content, encoding)}``.

        Dispatches on the entry's kind: a custom skill's bytes are rows here, a
        global entry's are read from the catalogue on the volume, and a remote
        entry's from the shared copy its ``source_ref`` pins.
        """
        entry = await self.get_pool_entry(user_id, skill_name)
        if entry is None:
            return {}
        if entry["type"] == POOL_TYPE_GLOBAL:
            return _read_catalogue_files(entry["category"], skill_name)
        if entry["type"] == POOL_TYPE_REMOTE:
            return await self.read_remote_copy(
                entry.get("source_id") or "", skill_name, entry.get("source_ref") or ""
            )

        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT path, content, encoding FROM skill_files "
                "WHERE user_id = %s AND skill_name = %s ORDER BY path",
                (user_id, skill_name),
            )
            rows = await cur.fetchall()
        return {row["path"]: (row["content"], row["encoding"]) for row in rows}

    async def _names_for(self, namespace: tuple[str, ...]) -> list[str]:
        """Skill names a namespace exposes.

        ``assigned`` is the per-agent tier ② list. ``declared`` is tier ① for a
        user-authored agent: the spec's names, handed in by the caller through
        the namespace so this store never has to read an agent definition.
        """
        user_id, agent_slug, tier = namespace[0], namespace[1], namespace[2]
        if tier == TIER_ASSIGNED:
            return await self.list_agent_skills(user_id, agent_slug)
        # DECLARED carries its names in the namespace tail: the resolver knows
        # the spec, this store knows the content, and neither needs the other's
        # source.
        return [name for name in namespace[3:] if name]

    async def _files_for(self, namespace: tuple[str, ...]) -> dict[str, tuple[str, str]]:
        """Every file the namespace exposes, keyed by route-relative path."""
        user_id = namespace[0]
        out: dict[str, tuple[str, str]] = {}
        for name in await self._names_for(namespace):
            for rel_path, payload in (await self.read_files(user_id, name)).items():
                out[f"/{name}/{rel_path}"] = payload
        return out

    # -- the one abstract method ------------------------------------------
    async def abatch(self, ops: Iterable[Any]) -> list[Result]:
        results: list[Result] = []
        for op in ops:
            if isinstance(op, GetOp):
                results.append(await self._get(op))
            elif isinstance(op, SearchOp):
                results.append(await self._search(op))
            elif isinstance(op, PutOp):
                # The mount is read-only — `/skills/` is write-denied by the
                # permission ladder — so a write reaching here is a bug
                # elsewhere, not a case to support silently.
                logger.warning(
                    "skill_store_write_ignored",
                    "Ignored a write to the read-only skills mount",
                    key=getattr(op, "key", ""),
                )
                results.append(None)
            elif isinstance(op, ListNamespacesOp):
                results.append([])
            else:
                results.append(None)
        return results

    def batch(self, ops: Iterable[Any]) -> list[Result]:
        """Sync bridge, as ``AgentMemoryStore`` does it.

        ``BaseStore`` requires both faces. Everything here is async, so the sync
        one hands the work to the loop this store was built on rather than
        opening a second connection path.
        """
        if self._loop is None or not self._loop.is_running():
            return asyncio.run(self.abatch(ops))
        future = asyncio.run_coroutine_threadsafe(self.abatch(list(ops)), self._loop)
        return future.result()

    # -- read helpers ------------------------------------------------------
    async def _get(self, op: GetOp) -> Optional[Item]:
        files = await self._files_for(tuple(op.namespace))
        payload = files.get(op.key)
        if payload is None:
            return None
        return _as_item(tuple(op.namespace), op.key, *payload)

    async def _search(self, op: SearchOp) -> list[SearchItem]:
        files = await self._files_for(tuple(op.namespace_prefix))
        items = [
            _as_search_item(tuple(op.namespace_prefix), key, *payload)
            for key, payload in sorted(files.items())
        ]
        offset = op.offset or 0
        limit = op.limit if op.limit is not None else len(items)
        return items[offset : offset + limit]


def _read_catalogue_files(category: str, skill_name: str) -> dict[str, tuple[str, str]]:
    """Read a catalogue skill's folder off the volume.

    Best-effort by design: a catalogue entry can disappear between image builds
    while a user still references it, and an unreadable file must not fail a run
    — the skill simply has one fewer file, or none at all.
    """
    root = catalogue_dir(category, skill_name)
    if not root.is_dir():
        return {}
    out: dict[str, tuple[str, str]] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        try:
            out[rel] = (path.read_text(encoding="utf-8"), "utf-8")
        except UnicodeDecodeError:
            # A catalogue skill may ship an image or a PDF beside SKILL.md.
            try:
                out[rel] = (base64.b64encode(path.read_bytes()).decode("ascii"), "base64")
            except OSError:
                continue
        except OSError:
            continue
    return out


def _as_item(namespace: tuple[str, ...], key: str, content: str, encoding: str) -> Item:
    """Wrap content in the shape ``StoreBackend`` expects to read a file from.

    ``encoding`` rides along so a binary asset round-trips — the file layer
    reads it to decide whether the payload is text or base64.
    """
    now = datetime.now(timezone.utc)
    return Item(
        namespace=namespace,
        key=key,
        value={"content": content, "encoding": encoding, "modified_at": now.isoformat()},
        created_at=now,
        updated_at=now,
    )


def _as_search_item(
    namespace: tuple[str, ...], key: str, content: str, encoding: str
) -> SearchItem:
    now = datetime.now(timezone.utc)
    return SearchItem(
        namespace=namespace,
        key=key,
        value={"content": content, "encoding": encoding, "modified_at": now.isoformat()},
        created_at=now,
        updated_at=now,
    )


__all__ = [
    "SkillStore",
    "catalogue_dir",
]
