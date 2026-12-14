"""Test snapshots and pinned outputs, stored in ``agent_runtime`` (plan 50 §3.4, R7).

Two tables, DDL-on-boot like :mod:`harness.workflows.store` (``agent_runtime``
has no alembic chain); both hang off ``workflow_definitions`` with ``ON DELETE
CASCADE``, so deleting a workflow deletes its snapshots and pins.

* ``workflow_test_snapshots`` — an immutable copy of the **draft** a test run
  executes. A test run pins one (the bridge stores its id on the run), exactly
  as a live run pins a version, so a later autosave never changes what a test
  run ran — and its graph can be drawn again. Rows are never updated: a
  trigger refuses any ``UPDATE``.

  **Pruning.** Snapshots are kept for :data:`SNAPSHOT_TTL_DAYS` days, and longer
  while a *kept run* references one. The runs live in the bridge
  (``workflow_runs``), which keeps at most ``WORKFLOW_MAX_RUNS_PER_WORKFLOW``
  runs per workflow and mode and prunes the rest; so "kept" is exactly "still a
  row there". The bridge passes the snapshot ids its remaining runs of that
  workflow reference (``keep_ids``) whenever it asks for a new snapshot, and the
  same call deletes that workflow's older, unreferenced snapshots. A workflow
  that is never tested again keeps its last few snapshots until it is deleted —
  bounded by how many test runs it had in its last 14 days.
* ``workflow_pins`` — one pinned output per (workflow, step): a JSON sample
  (≤ :data:`MAX_PIN_BYTES`) typed by the owner or taken from a run
  (``source_run_id``). Used **only** by test runs (the node wrapper reads them
  from the run's config; a live run never loads them). Owner-scoped through the
  workflow: every query joins ``workflow_definitions`` on the owner, so another
  user's pin is indistinguishable from a missing one.

Nothing here logs a spec or a pin: ids and counts only.
"""
from __future__ import annotations

import json
import uuid
from collections.abc import Iterable
from typing import Any

from psycopg.types.json import Jsonb

#: How long a snapshot no kept run references is kept.
SNAPSHOT_TTL_DAYS = 14
#: The cap on one pinned output, as compact UTF-8 JSON.
MAX_PIN_BYTES = 64 * 1024
#: The most snapshot ids one prune call may protect (the bridge's per-workflow
#: run cap is far below it).
MAX_KEEP_IDS = 2000

_DDL = """
CREATE TABLE IF NOT EXISTS workflow_test_snapshots (
    id             uuid PRIMARY KEY,
    workflow_id    text NOT NULL REFERENCES workflow_definitions (id) ON DELETE CASCADE,
    owner_user_id  text NOT NULL,
    spec           jsonb NOT NULL,
    spec_hash      text NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_test_snapshots_workflow_idx
    ON workflow_test_snapshots (workflow_id, created_at);
CREATE INDEX IF NOT EXISTS workflow_test_snapshots_owner_idx
    ON workflow_test_snapshots (owner_user_id);

CREATE TABLE IF NOT EXISTS workflow_pins (
    workflow_id    text NOT NULL REFERENCES workflow_definitions (id) ON DELETE CASCADE,
    node_id        text NOT NULL,
    output         jsonb NOT NULL,
    source_run_id  text,
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workflow_id, node_id)
);

-- Snapshots are immutable: what a test run ran never changes under it.
CREATE OR REPLACE FUNCTION workflow_test_snapshots_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'workflow_test_snapshots rows are immutable';
END $$ LANGUAGE plpgsql;
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'workflow_test_snapshots_no_update') THEN
        CREATE TRIGGER workflow_test_snapshots_no_update BEFORE UPDATE ON workflow_test_snapshots
            FOR EACH ROW EXECUTE FUNCTION workflow_test_snapshots_immutable();
    END IF;
END $$;
"""

_COMMENTS = [
    "COMMENT ON TABLE workflow_test_snapshots IS "
    "'Immutable copies of a workflow draft that test runs execute; pruned after 14 days "
    "unless a run the bridge still keeps references one.'",
    "COMMENT ON TABLE workflow_pins IS "
    "'Pinned step outputs (JSON <= 64 KiB): used only by test runs, never by live runs.'",
]


def _json(value: Any) -> Any:
    """jsonb arrives decoded from psycopg; a text column would not."""
    return json.loads(value) if isinstance(value, (str, bytes)) else value


def pin_size_bytes(output: Any) -> int:
    """A pin's size as compact UTF-8 JSON — what :data:`MAX_PIN_BYTES` measures."""
    return len(json.dumps(output, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def _uuids(values: Iterable[str]) -> list[str]:
    """The valid UUIDs among ``values`` (anything else cannot name a snapshot)."""
    out: list[str] = []
    for value in values:
        try:
            out.append(str(uuid.UUID(str(value))))
        except ValueError:
            continue
    return out[:MAX_KEEP_IDS]


class WorkflowTestStore:
    """Test snapshots and pins over the shared ``agent_runtime`` pool."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def setup(self) -> None:
        """Create the tables if absent (after ``WorkflowStore.setup``: they reference it)."""
        async with self._pool.connection() as conn:
            await conn.execute(_DDL)
            for statement in _COMMENTS:
                await conn.execute(statement)

    # -- snapshots ---------------------------------------------------------------
    async def create_snapshot(
        self,
        owner_user_id: str,
        workflow_id: str,
        spec: dict[str, Any],
        spec_hash: str,
        *,
        keep_ids: Iterable[str] = (),
    ) -> dict[str, Any] | None:
        """Store an immutable copy of ``spec`` and prune the workflow's stale ones.

        The insert is guarded by the owner (``INSERT … SELECT`` from the owner's
        row), so a snapshot can only ever hang off the caller's own workflow.
        In the same transaction, the workflow's snapshots older than
        :data:`SNAPSHOT_TTL_DAYS` that none of ``keep_ids`` names are deleted.
        Returns ``{id, spec_hash, created_at, pruned}``, ``None`` when the
        workflow is not the owner's.
        """
        snapshot_id = str(uuid.uuid4())
        keep = _uuids(keep_ids)
        async with self._pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "INSERT INTO workflow_test_snapshots (id, workflow_id, owner_user_id, spec, spec_hash) "
                "SELECT %s, d.id, d.owner_user_id, %s, %s FROM workflow_definitions d "
                "WHERE d.id = %s AND d.owner_user_id = %s RETURNING id, spec_hash, created_at",
                (snapshot_id, Jsonb(spec), spec_hash, workflow_id, owner_user_id),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            pruned = await conn.execute(
                "DELETE FROM workflow_test_snapshots WHERE workflow_id = %s AND owner_user_id = %s "
                "AND created_at < now() - make_interval(days => %s) AND id <> ALL(%s::uuid[])",
                (workflow_id, owner_user_id, SNAPSHOT_TTL_DAYS, keep),
            )
        return {**dict(row), "id": str(row["id"]), "pruned": pruned.rowcount}

    async def get_snapshot(
        self, owner_user_id: str, workflow_id: str, snapshot_id: str
    ) -> dict[str, Any] | None:
        """One snapshot of the owner's workflow (``{id, workflow_id, spec, spec_hash, created_at}``), or ``None``."""
        if not _uuids([snapshot_id]):
            return None
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id, workflow_id, spec, spec_hash, created_at FROM workflow_test_snapshots "
                "WHERE id = %s AND workflow_id = %s AND owner_user_id = %s",
                (snapshot_id, workflow_id, owner_user_id),
            )
            row = await cur.fetchone()
        return None if row is None else {**dict(row), "id": str(row["id"]), "spec": _json(row["spec"])}

    # -- pins --------------------------------------------------------------------
    async def _owns(self, conn: Any, owner_user_id: str, workflow_id: str) -> bool:
        cur = await conn.execute(
            "SELECT 1 FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
            (workflow_id, owner_user_id),
        )
        return await cur.fetchone() is not None

    async def list_pins(self, owner_user_id: str, workflow_id: str) -> list[dict[str, Any]] | None:
        """Every pin of the owner's workflow (``node_id``, ``output``, ``source_run_id``,
        ``updated_at``), by step id; ``None`` when the workflow is not the owner's."""
        async with self._pool.connection() as conn:
            if not await self._owns(conn, owner_user_id, workflow_id):
                return None
            cur = await conn.execute(
                "SELECT node_id, output, source_run_id, updated_at FROM workflow_pins "
                "WHERE workflow_id = %s ORDER BY node_id",
                (workflow_id,),
            )
            rows = await cur.fetchall()
        return [{**dict(row), "output": _json(row["output"])} for row in rows]

    async def load_pins(self, owner_user_id: str, workflow_id: str) -> dict[str, Any]:
        """``{node_id: output}`` for a test run (empty when none, or not the owner's)."""
        return {row["node_id"]: row["output"] for row in await self.list_pins(owner_user_id, workflow_id) or []}

    async def put_pin(
        self,
        owner_user_id: str,
        workflow_id: str,
        node_id: str,
        output: Any,
        *,
        source_run_id: str | None = None,
    ) -> dict[str, Any] | None:
        """Pin (or re-pin) a step's output; ``None`` when the workflow is not the owner's.

        The caller has bounded the size and checked the step. One upsert,
        guarded by the owner through the definitions row.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "INSERT INTO workflow_pins (workflow_id, node_id, output, source_run_id) "
                "SELECT d.id, %s, %s, %s FROM workflow_definitions d WHERE d.id = %s AND d.owner_user_id = %s "
                "ON CONFLICT (workflow_id, node_id) DO UPDATE SET output = EXCLUDED.output, "
                "source_run_id = EXCLUDED.source_run_id, updated_at = now() "
                "RETURNING node_id, output, source_run_id, updated_at",
                (node_id, Jsonb(output), source_run_id, workflow_id, owner_user_id),
            )
            row = await cur.fetchone()
        return None if row is None else {**dict(row), "output": _json(row["output"])}

    async def delete_pin(self, owner_user_id: str, workflow_id: str, node_id: str) -> bool | None:
        """Unpin a step: ``True`` when a pin went, ``False`` when there was none,
        ``None`` when the workflow is not the owner's."""
        async with self._pool.connection() as conn:
            if not await self._owns(conn, owner_user_id, workflow_id):
                return None
            cur = await conn.execute(
                "DELETE FROM workflow_pins WHERE workflow_id = %s AND node_id = %s", (workflow_id, node_id)
            )
        return cur.rowcount > 0

    # -- account deletion (plan 32) --------------------------------------------
    async def purge_user(self, user_id: str) -> dict[str, int]:
        """Delete the user's snapshots and pins, before their workflows go.

        The cascade would remove them with the definitions anyway; deleting
        them here first is what lets the deletion record count them.
        """
        async with self._pool.connection() as conn, conn.transaction():
            pins = await conn.execute(
                "DELETE FROM workflow_pins WHERE workflow_id IN "
                "(SELECT id FROM workflow_definitions WHERE owner_user_id = %s)",
                (user_id,),
            )
            snapshots = await conn.execute(
                "DELETE FROM workflow_test_snapshots WHERE owner_user_id = %s", (user_id,)
            )
        return {"workflow_test_snapshots": snapshots.rowcount, "workflow_pins": pins.rowcount}

    # -- export (plan 27): keyset pages ----------------------------------------
    async def page_snapshots(self, owner_user_id: str, after_id: str, limit: int) -> list[dict[str, Any]]:
        """One page of the owner's test snapshots, keyed after ``after_id`` (a UUID string, ``""`` first)."""
        after = after_id or "00000000-0000-0000-0000-000000000000"
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id, workflow_id, spec, spec_hash, created_at FROM workflow_test_snapshots "
                "WHERE owner_user_id = %s AND id > %s::uuid ORDER BY id LIMIT %s",
                (owner_user_id, after, limit),
            )
            rows = await cur.fetchall()
        return [{**dict(row), "id": str(row["id"]), "spec": _json(row["spec"])} for row in rows]

    async def page_pins(self, owner_user_id: str, after: tuple[str, str], limit: int) -> list[dict[str, Any]]:
        """One page of the owner's pins, keyed after ``(workflow_id, node_id)``."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT p.workflow_id, p.node_id, p.output, p.source_run_id, p.updated_at "
                "FROM workflow_pins p JOIN workflow_definitions d ON d.id = p.workflow_id "
                "WHERE d.owner_user_id = %s AND (p.workflow_id, p.node_id) > (%s, %s) "
                "ORDER BY p.workflow_id, p.node_id LIMIT %s",
                (owner_user_id, after[0], after[1], limit),
            )
            rows = await cur.fetchall()
        return [{**dict(row), "output": _json(row["output"])} for row in rows]


__all__ = [
    "MAX_PIN_BYTES",
    "SNAPSHOT_TTL_DAYS",
    "WorkflowTestStore",
    "pin_size_bytes",
]
