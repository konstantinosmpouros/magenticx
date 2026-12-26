"""Workflow definitions, versions and persisted state, stored in ``agent_runtime``.

The agents service compiles and runs workflows, so it owns their definitions —
the same rule plan 25 set for skills and agent definitions (runtime content
lives in the database of the service that consumes it). Like those tables,
these are DDL-on-boot: ``agent_runtime`` has no alembic chain, so every column
the code reads is asserted in ``_DDL``.

* ``workflow_definitions`` — one row per workflow: owner, name, the editable
  ``draft`` (plan 50 §3.4: autosaved, never versioned, never run, may be
  invalid; ``draft_rev`` is its compare-and-set counter), the newest version
  number and the **live** one (``live_version_no``: what schedules and Run ▸
  run; ``NULL`` until the first Publish). ``origin`` (user | template | agent)
  and ``status`` (draft | active) say where the row came from and whether its
  owner has kept it; ``notify`` is the "Notify me" preference.
* ``workflow_versions`` — immutable snapshots, appended only by Publish; a run
  pins one. Publishing a draft equal to the live spec adds no version.
  ``restored_from`` marks the rows earlier engines wrote on a restore (a
  restore now copies a version into the draft).
* ``workflow_persisted_state`` — the variables an ``end`` step keeps
  (``keep``), carried from one completed run to the next (``field`` is the
  variable name).

Rows written before plan 50 had no live pointer: what ran was the newest
version. Setup backfills ``live_version_no = latest_version_no`` for them, so
they keep running exactly what they ran. The statement is idempotent: a row
with versions always has a live one (Publish sets both), so only a pre-plan-50
row ever matches it.

Every read and write is scoped by ``owner_user_id``: a workflow that is not the
caller's is indistinguishable from one that does not exist (the router's 404).
"""
from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any

from psycopg.types.json import Jsonb

from harness.workflows.spec import canonical_json, normalize_spec

MAX_LIST_LIMIT = 100
#: The most versions one history page returns.
MAX_VERSION_PAGE = 100

_DDL = """
CREATE TABLE IF NOT EXISTS workflow_definitions (
    id                 text PRIMARY KEY,
    owner_user_id      text NOT NULL,
    name               text NOT NULL,
    description        text NOT NULL DEFAULT '',
    draft              jsonb NOT NULL,
    latest_version_no  integer NOT NULL DEFAULT 0,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_definitions_owner_idx
    ON workflow_definitions (owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS workflow_versions (
    workflow_id  text NOT NULL REFERENCES workflow_definitions (id) ON DELETE CASCADE,
    version_no   integer NOT NULL,
    spec         jsonb NOT NULL,
    created_by   text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    restored_from integer,
    PRIMARY KEY (workflow_id, version_no)
);

CREATE TABLE IF NOT EXISTS workflow_persisted_state (
    workflow_id    text NOT NULL REFERENCES workflow_definitions (id) ON DELETE CASCADE,
    owner_user_id  text NOT NULL,
    field          text NOT NULL,
    value          jsonb NOT NULL,
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workflow_id, field)
);
CREATE INDEX IF NOT EXISTS workflow_persisted_state_owner_idx
    ON workflow_persisted_state (owner_user_id);

-- Idempotent column assertions: add a line here with every new column.
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS latest_version_no integer NOT NULL DEFAULT 0;
ALTER TABLE workflow_versions ADD COLUMN IF NOT EXISTS restored_from integer;
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS live_version_no integer;
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS draft_rev integer NOT NULL DEFAULT 0;
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'user';
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS source_conversation_id text;
ALTER TABLE workflow_definitions ADD COLUMN IF NOT EXISTS notify jsonb NOT NULL
    DEFAULT '{"mode": "every_run", "email": false}'::jsonb;

-- "Notify me" used to start as "never" and did nothing. Now that it is sent, it
-- starts as "every_run", once also for the workflows that have the old start.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = current_schema() AND table_name = 'workflow_definitions'
                 AND column_name = 'notify' AND column_default LIKE '%"never"%') THEN
        ALTER TABLE workflow_definitions ALTER COLUMN notify SET DEFAULT '{"mode": "every_run", "email": false}'::jsonb;
        UPDATE workflow_definitions SET notify = jsonb_set(notify, '{mode}', '"every_run"')
            WHERE notify->>'mode' = 'never';
    END IF;
END $$;

-- CHECKs: Postgres has no ADD CONSTRAINT IF NOT EXISTS, so each is guarded.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'workflow_definitions'::regclass
                   AND conname = 'workflow_definitions_origin_check') THEN
        ALTER TABLE workflow_definitions ADD CONSTRAINT workflow_definitions_origin_check
            CHECK (origin IN ('user', 'template', 'agent'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'workflow_definitions'::regclass
                   AND conname = 'workflow_definitions_status_check') THEN
        ALTER TABLE workflow_definitions ADD CONSTRAINT workflow_definitions_status_check
            CHECK (status IN ('draft', 'active'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'workflow_definitions'::regclass
                   AND conname = 'workflow_definitions_notify_check') THEN
        ALTER TABLE workflow_definitions ADD CONSTRAINT workflow_definitions_notify_check
            CHECK (jsonb_typeof(notify) = 'object'
                   AND COALESCE(notify->>'mode', '') IN ('never', 'needs_me', 'every_run')
                   AND COALESCE(jsonb_typeof(notify->'email'), '') = 'boolean');
    END IF;
END $$;

-- Plan 50 backfill: a pre-draft row runs its newest version, as before.
UPDATE workflow_definitions SET live_version_no = latest_version_no
    WHERE live_version_no IS NULL AND latest_version_no > 0;
"""

_COMMENTS = [
    "COMMENT ON TABLE workflow_definitions IS "
    "'One row per workflow: owner, name, the editable draft WorkflowSpec (never run) "
    "and the live version schedules and Run use. Not an agent and not a conversation.'",
    "COMMENT ON COLUMN workflow_definitions.live_version_no IS "
    "'The published version runs use; NULL until the first Publish.'",
    "COMMENT ON COLUMN workflow_definitions.draft_rev IS "
    "'Compare-and-set counter of the draft: every draft write bumps it.'",
    "COMMENT ON TABLE workflow_versions IS "
    "'Immutable WorkflowSpec snapshots; a run pins one (workflow_id, version_no).'",
    "COMMENT ON TABLE workflow_persisted_state IS "
    "'Workflow variables an end step keeps, carried from one completed run to the next (field = variable name).'",
]

_SUMMARY_COLUMNS = (
    "id, owner_user_id, name, description, latest_version_no, live_version_no, draft_rev, "
    "origin, status, source_conversation_id, notify, created_at, updated_at"
)
#: The same columns qualified by the definitions alias ``d``, for joins.
_SUMMARY_COLUMNS_D = ", ".join(f"d.{column.strip()}" for column in _SUMMARY_COLUMNS.split(","))

#: "Notify me" when the row says nothing (the column default).
DEFAULT_NOTIFY: dict[str, Any] = {"mode": "every_run", "email": False}
#: Name of a workflow whose draft has none yet.
UNTITLED = "Untitled workflow"
_MAX_NAME = 120
_MAX_DESCRIPTION = 2000


class StaleDraft(Exception):
    """The draft moved on since the caller read it (``draft_rev`` compare-and-set lost).

    ``current_rev`` is the draft's revision now, so the caller can tell the
    owner and reload.
    """

    def __init__(self, current_rev: int) -> None:
        super().__init__(f"The draft is at revision {current_rev}.")
        self.current_rev = current_rev


class NothingLive(Exception):
    """The workflow was never published, so its draft has no live version to go back to."""


@dataclass(frozen=True)
class Published:
    """What a publish did: the live version number, and whether it is new."""

    version_no: int
    created: bool


def _json(value: Any) -> Any:
    """jsonb arrives decoded from psycopg; a text column would not."""
    return json.loads(value) if isinstance(value, (str, bytes)) else value


def _summary(row: dict[str, Any]) -> dict[str, Any]:
    notify = _json(row["notify"])
    return {
        "id": str(row["id"]),
        "owner_user_id": row["owner_user_id"],
        "name": row["name"],
        "description": row["description"],
        "latest_version_no": row["latest_version_no"],
        "live_version_no": row["live_version_no"],
        "draft_rev": row["draft_rev"],
        "origin": row["origin"],
        "status": row["status"],
        "source_conversation_id": row["source_conversation_id"],
        "notify": notify if isinstance(notify, dict) else dict(DEFAULT_NOTIFY),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def _listed_changes(row: dict[str, Any]) -> bool:
    """Whether a list row's draft differs from its live spec (see :meth:`WorkflowStore.list`)."""
    if row["never_live"]:
        return True
    if row["same_draft"]:
        return False
    draft, live = normalize_spec(_json(row["diff_draft"])), normalize_spec(_json(row["diff_spec"]))
    return canonical_json(draft) != canonical_json(live)


def draft_title(draft: Any) -> tuple[str | None, str | None]:
    """The ``(name, description)`` a draft gives the row, ``None`` where it gives none.

    A draft may be invalid, so neither is trusted: a name must be non-blank
    text and both are cut to the spec's own caps. The row keeps its previous
    value for whatever comes back ``None``.
    """
    if not isinstance(draft, dict):
        return None, None
    name = draft.get("name")
    name = name.strip()[:_MAX_NAME] if isinstance(name, str) and name.strip() else None
    description = draft.get("description")
    description = description[:_MAX_DESCRIPTION] if isinstance(description, str) else None
    return name, description


class WorkflowStore:
    """The workflow tables over the shared ``agent_runtime`` pool."""

    def __init__(self, pool: Any) -> None:
        self._pool = pool

    async def setup(self) -> None:
        """Create the tables if absent and backfill the live pointer (run once from the lifespan)."""
        async with self._pool.connection() as conn:
            await conn.execute(_DDL)
            for statement in _COMMENTS:
                await conn.execute(statement)

    # -- definitions -------------------------------------------------------
    async def list(self, owner_user_id: str, *, limit: int, offset: int) -> list[dict[str, Any]]:
        """One page of the owner's workflows, most recently changed first, each
        with ``unpublished_changes`` (its draft differs from its live spec).

        Every row of the owner is listed, an unsaved agent draft
        (``origin='agent'``, ``status='draft'``) included: the Automations page
        shows it as a draft row (plan 50); the sidebar leaves it out until it
        is saved.

        The flag is the single GET's, kept cheap: a never-published row has
        changes by definition, and a draft equal to its live spec as stored
        (jsonb equality) has none — neither sends a document back. Only a row
        whose stored draft differs returns both documents, compared in today's
        shape (an old live spec does not "differ" by defaults alone).
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_SUMMARY_COLUMNS_D}, "  # nosec B608
                "(v.spec IS NULL) AS never_live, (d.draft = v.spec) AS same_draft, "
                "CASE WHEN v.spec IS NULL OR d.draft = v.spec THEN NULL ELSE d.draft END AS diff_draft, "
                "CASE WHEN v.spec IS NULL OR d.draft = v.spec THEN NULL ELSE v.spec END AS diff_spec "
                "FROM workflow_definitions d "
                "LEFT JOIN workflow_versions v ON v.workflow_id = d.id AND v.version_no = d.live_version_no "
                "WHERE d.owner_user_id = %s "
                "ORDER BY d.updated_at DESC, d.id LIMIT %s OFFSET %s",
                (owner_user_id, min(limit, MAX_LIST_LIMIT), offset),
            )
            rows = await cur.fetchall()
        return [{**_summary(row), "unpublished_changes": _listed_changes(row)} for row in rows]

    async def get(self, owner_user_id: str, workflow_id: str) -> dict[str, Any] | None:
        """The definition with its draft and its **live** version's spec (``None``
        before the first Publish), or ``None`` when it is not the owner's."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_SUMMARY_COLUMNS_D}, d.draft, v.spec FROM workflow_definitions d "  # nosec B608
                "LEFT JOIN workflow_versions v ON v.workflow_id = d.id AND v.version_no = d.live_version_no "
                "WHERE d.id = %s AND d.owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            row = await cur.fetchone()
        if row is None:
            return None
        return {**_summary(row), "draft": _json(row["draft"]), "spec": _json(row["spec"])}

    async def list_for_builder(
        self, owner_user_id: str, conversation_id: str, *, query: str, limit: int, offset: int
    ) -> list[dict[str, Any]]:
        """The owner's workflows as the Workflow builder may see them (its ``workflow_list``).

        Light rows only — id, name, description, status, origin, live version,
        ``updated_at`` and the draft's step count, never a document — newest
        first. **Another conversation's unsaved agent draft is left out**
        (``origin='agent'``, ``status='draft'``, made elsewhere): it belongs to
        that conversation's build until the user saves it. ``query`` keeps the
        rows whose name contains it (case-insensitive, matched as plain text,
        never as a pattern).
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT id, name, description, status, origin, live_version_no, updated_at, "
                "CASE WHEN jsonb_typeof(draft->'nodes') = 'array' THEN jsonb_array_length(draft->'nodes') "
                "ELSE 0 END AS steps "
                "FROM workflow_definitions "
                "WHERE owner_user_id = %s "
                "AND NOT (origin = 'agent' AND status = 'draft' AND source_conversation_id IS DISTINCT FROM %s) "
                "AND (%s = '' OR strpos(lower(name), lower(%s)) > 0) "
                "ORDER BY updated_at DESC, id LIMIT %s OFFSET %s",
                (owner_user_id, conversation_id, query, query, min(limit, MAX_LIST_LIMIT), max(0, offset)),
            )
            rows = await cur.fetchall()
        return [{**row, "id": str(row["id"])} for row in rows]

    async def create(
        self,
        owner_user_id: str,
        draft: dict[str, Any],
        *,
        origin: str = "user",
        status: str = "active",
        source_conversation_id: str | None = None,
    ) -> str:
        """Store a new workflow as a draft: no version, nothing live (plan 50 §3.4)."""
        workflow_id = str(uuid.uuid4())
        name, description = draft_title(draft)
        async with self._pool.connection() as conn:
            await conn.execute(
                "INSERT INTO workflow_definitions (id, owner_user_id, name, description, draft, "
                "latest_version_no, origin, status, source_conversation_id) "
                "VALUES (%s, %s, %s, %s, %s, 0, %s, %s, %s)",
                (workflow_id, owner_user_id, name or UNTITLED, description or "", Jsonb(draft),
                 origin, status, source_conversation_id),
            )
        return workflow_id

    async def save_draft(
        self, owner_user_id: str, workflow_id: str, draft: dict[str, Any], *, expected_rev: int
    ) -> dict[str, Any] | None:
        """Replace the draft if it is still at ``expected_rev``; bump the revision.

        One conditional ``UPDATE`` is the compare-and-set: two tabs saving the
        same revision cannot both win. Returns ``{draft_rev, updated_at}``,
        ``None`` when the workflow is not the owner's, and raises
        :class:`StaleDraft` when the revision moved on. No version is written
        and nothing live changes.
        """
        name, description = draft_title(draft)
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE workflow_definitions SET draft = %s, draft_rev = draft_rev + 1, "
                "name = COALESCE(%s, name), description = COALESCE(%s, description), updated_at = now() "
                "WHERE id = %s AND owner_user_id = %s AND draft_rev = %s "
                "RETURNING draft_rev, updated_at",
                (Jsonb(draft), name, description, workflow_id, owner_user_id, expected_rev),
            )
            row = await cur.fetchone()
            if row is not None:
                return dict(row)
            cur = await conn.execute(
                "SELECT draft_rev FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            current = await cur.fetchone()
        if current is None:
            return None
        raise StaleDraft(current["draft_rev"])

    async def publish(
        self, owner_user_id: str, workflow_id: str, spec: dict[str, Any], *, expected_rev: int
    ) -> Published | None:
        """Make ``spec`` (the validated draft) the live version.

        In one transaction, with the row locked: the draft must still be at
        ``expected_rev`` (else :class:`StaleDraft` — what was validated is no
        longer the draft); a spec equal to the live one adds nothing; otherwise
        a version is appended and becomes both the newest and the live one.
        Publishing also keeps the row (``status = 'active'``). The draft itself
        and its revision are left alone, so an autosave in flight never loses
        its compare-and-set to a publish. ``None`` when not the owner's.
        """
        async with self._pool.connection() as conn, conn.transaction():
            cur = await conn.execute(
                "SELECT d.draft_rev, d.latest_version_no, d.live_version_no, v.spec FROM workflow_definitions d "
                "LEFT JOIN workflow_versions v ON v.workflow_id = d.id AND v.version_no = d.live_version_no "
                "WHERE d.id = %s AND d.owner_user_id = %s FOR UPDATE OF d",
                (workflow_id, owner_user_id),
            )
            row = await cur.fetchone()
            if row is None:
                return None
            if row["draft_rev"] != expected_rev:
                raise StaleDraft(row["draft_rev"])
            live = row["live_version_no"]
            # Compared in today's shape: a live spec stored before notes / layout
            # is not "changed" by a draft that only fills their defaults.
            if live is not None and row["spec"] is not None and (
                canonical_json(normalize_spec(_json(row["spec"]))) == canonical_json(spec)
            ):
                await conn.execute(
                    "UPDATE workflow_definitions SET status = 'active' WHERE id = %s", (workflow_id,)
                )
                return Published(version_no=live, created=False)
            version_no = row["latest_version_no"] + 1
            await conn.execute(
                "INSERT INTO workflow_versions (workflow_id, version_no, spec, created_by) VALUES (%s, %s, %s, %s)",
                (workflow_id, version_no, Jsonb(spec), owner_user_id),
            )
            await conn.execute(
                "UPDATE workflow_definitions SET latest_version_no = %s, live_version_no = %s, "
                "status = 'active', name = %s, description = %s, updated_at = now() WHERE id = %s",
                (version_no, version_no, spec["name"], spec.get("description", ""), workflow_id),
            )
        return Published(version_no=version_no, created=True)

    async def restore_to_draft(self, owner_user_id: str, workflow_id: str, version_no: int) -> int | None:
        """Copy a kept version into the draft (plan 50: not live until Publish).

        Bumps ``draft_rev`` without a compare: a restore is an explicit choice
        that replaces the draft, and an editor still holding the old revision
        gets a 409 on its next autosave and reloads. Returns the new revision,
        ``None`` when the workflow or the version is not the owner's.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE workflow_definitions d SET draft = v.spec, draft_rev = d.draft_rev + 1, "
                "name = COALESCE(NULLIF(btrim(v.spec->>'name'), ''), d.name), "
                "description = COALESCE(v.spec->>'description', d.description), updated_at = now() "
                "FROM workflow_versions v "
                "WHERE d.id = %s AND d.owner_user_id = %s AND v.workflow_id = d.id AND v.version_no = %s "
                "RETURNING d.draft_rev",
                (workflow_id, owner_user_id, version_no),
            )
            row = await cur.fetchone()
        return None if row is None else row["draft_rev"]

    async def reset_draft(self, owner_user_id: str, workflow_id: str, *, expected_rev: int) -> int | None:
        """Throw away the draft's changes: copy the live version back into it.

        Unlike :meth:`restore_to_draft` this is a compare-and-set on
        ``draft_rev``: the owner discards the changes they were shown, so a
        change made since (an autosave, the Workflow builder agent) is never
        lost unseen — :class:`StaleDraft` instead. Returns the new revision,
        ``None`` when the workflow is not the owner's, and raises
        :class:`NothingLive` when it was never published (there is nothing to
        go back to).
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE workflow_definitions d SET draft = v.spec, draft_rev = d.draft_rev + 1, "
                "name = COALESCE(NULLIF(btrim(v.spec->>'name'), ''), d.name), "
                "description = COALESCE(v.spec->>'description', d.description), updated_at = now() "
                "FROM workflow_versions v "
                "WHERE d.id = %s AND d.owner_user_id = %s AND d.draft_rev = %s "
                "AND v.workflow_id = d.id AND v.version_no = d.live_version_no "
                "RETURNING d.draft_rev",
                (workflow_id, owner_user_id, expected_rev),
            )
            row = await cur.fetchone()
            if row is not None:
                return row["draft_rev"]
            cur = await conn.execute(
                "SELECT draft_rev, live_version_no FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            current = await cur.fetchone()
        if current is None:
            return None
        if current["live_version_no"] is None:
            raise NothingLive(workflow_id)
        raise StaleDraft(current["draft_rev"])

    async def set_notify(self, owner_user_id: str, workflow_id: str, notify: dict[str, Any]) -> bool:
        """Store the "Notify me" preference (validated by the caller). ``False`` when not the owner's."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE workflow_definitions SET notify = %s, updated_at = now() "
                "WHERE id = %s AND owner_user_id = %s",
                (Jsonb(notify), workflow_id, owner_user_id),
            )
        return cur.rowcount > 0

    async def keep(self, owner_user_id: str, workflow_id: str) -> bool:
        """Save a draft workflow (``status = 'active'``): it is listed from now on.

        Nothing is published and the draft is untouched; keeping one already
        kept is a no-op. ``False`` when it is not the owner's.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "UPDATE workflow_definitions SET status = 'active', updated_at = CASE WHEN status = 'active' "
                "THEN updated_at ELSE now() END WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
        return cur.rowcount > 0

    async def discard(self, owner_user_id: str, workflow_id: str) -> str:
        """Delete an unsaved, never-published draft made for the owner (an agent's or a template's).

        One conditional ``DELETE``: only ``origin`` agent or template, ``status``
        draft, nothing ever live. Returns ``deleted``, ``not_found`` (not the
        owner's, or gone) or ``not_discardable`` (the owner's, but kept,
        published or their own).
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "DELETE FROM workflow_definitions WHERE id = %s AND owner_user_id = %s "
                "AND origin IN ('agent', 'template') AND status = 'draft' AND live_version_no IS NULL",
                (workflow_id, owner_user_id),
            )
            if cur.rowcount > 0:
                return "deleted"
            cur = await conn.execute(
                "SELECT 1 FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            exists = await cur.fetchone()
        return "not_discardable" if exists is not None else "not_found"

    async def sweep_agent_drafts(self, *, older_than_days: int) -> list[tuple[str, str]]:
        """Delete agent drafts nobody kept for ``older_than_days`` (never-published, still ``draft``).

        Returns ``(owner_user_id, workflow_id)`` of each one deleted.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "DELETE FROM workflow_definitions WHERE origin = 'agent' AND status = 'draft' "
                "AND live_version_no IS NULL AND updated_at < now() - make_interval(days => %s) "
                "RETURNING owner_user_id, id",
                (older_than_days,),
            )
            rows = await cur.fetchall()
        return [(row["owner_user_id"], str(row["id"])) for row in rows]

    async def delete(self, owner_user_id: str, workflow_id: str) -> bool:
        """Delete a workflow; versions and persisted state go with it (cascade)."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "DELETE FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
        return cur.rowcount > 0

    async def get_version(
        self, owner_user_id: str, workflow_id: str, version_no: int | None
    ) -> tuple[int, dict[str, Any]] | None:
        """``(version_no, spec)`` of a pinned version; ``None`` asks for the **live** one.

        ``None`` back when the workflow is not the owner's, the version does not
        exist, or (asking for live) nothing was ever published.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT v.version_no, v.spec FROM workflow_versions v "
                "JOIN workflow_definitions d ON d.id = v.workflow_id "
                "WHERE d.id = %s AND d.owner_user_id = %s "
                "AND v.version_no = COALESCE(%s, d.live_version_no)",
                (workflow_id, owner_user_id, version_no),
            )
            row = await cur.fetchone()
        return None if row is None else (row["version_no"], _json(row["spec"]))

    # -- history ---------------------------------------------------------------
    async def list_versions(
        self, owner_user_id: str, workflow_id: str, *, limit: int, before: int | None = None
    ) -> list[dict[str, Any]] | None:
        """One page of the workflow's versions, newest first, without their specs.

        Keyset-paged on ``version_no`` (``before`` = the oldest number already
        shown). Each row carries a short summary read inside the database —
        the version's name and its step / connection counts — so a page never
        moves whole specs. ``None`` when the workflow is not the owner's.
        """
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT 1 FROM workflow_definitions WHERE id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            if await cur.fetchone() is None:
                return None
            cur = await conn.execute(
                "SELECT v.version_no, v.created_at, v.created_by, v.restored_from, "
                "COALESCE(v.spec->>'name', '') AS name, "
                "COALESCE(v.spec->>'description', '') AS description, "
                "CASE WHEN jsonb_typeof(v.spec->'nodes') = 'array' "
                "THEN jsonb_array_length(v.spec->'nodes') ELSE 0 END AS node_count, "
                "CASE WHEN jsonb_typeof(v.spec->'edges') = 'array' "
                "THEN jsonb_array_length(v.spec->'edges') ELSE 0 END AS edge_count "
                "FROM workflow_versions v WHERE v.workflow_id = %s "
                "AND (%s::integer IS NULL OR v.version_no < %s::integer) "
                "ORDER BY v.version_no DESC LIMIT %s",
                (workflow_id, before, before, min(max(limit, 1), MAX_VERSION_PAGE)),
            )
            rows = await cur.fetchall()
        return [dict(row) for row in rows]

    async def get_version_detail(
        self, owner_user_id: str, workflow_id: str, version_no: int
    ) -> dict[str, Any] | None:
        """One kept version with its whole spec, or ``None``."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT v.version_no, v.spec, v.created_at, v.created_by, v.restored_from "
                "FROM workflow_versions v JOIN workflow_definitions d ON d.id = v.workflow_id "
                "WHERE d.id = %s AND d.owner_user_id = %s AND v.version_no = %s",
                (workflow_id, owner_user_id, version_no),
            )
            row = await cur.fetchone()
        return None if row is None else {**row, "spec": _json(row["spec"])}

    # -- persisted state ---------------------------------------------------
    async def load_persisted(self, owner_user_id: str, workflow_id: str) -> dict[str, Any]:
        """The kept variable values the last completed runs left."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT field, value FROM workflow_persisted_state WHERE workflow_id = %s AND owner_user_id = %s",
                (workflow_id, owner_user_id),
            )
            rows = await cur.fetchall()
        # `value` is jsonb, decoded by psycopg: a kept string arrives as a
        # plain str, which `_json` would wrongly parse a second time.
        return {row["field"]: row["value"] for row in rows}

    async def save_persisted(self, owner_user_id: str, workflow_id: str, values: dict[str, Any]) -> None:
        """Upsert the kept variables of a completed run, in one transaction."""
        if not values:
            return
        async with self._pool.connection() as conn, conn.transaction():
            for field, value in values.items():
                await conn.execute(
                    "INSERT INTO workflow_persisted_state (workflow_id, owner_user_id, field, value) "
                    "VALUES (%s, %s, %s, %s) ON CONFLICT (workflow_id, field) "
                    "DO UPDATE SET value = EXCLUDED.value, updated_at = now() "
                    "WHERE workflow_persisted_state.owner_user_id = EXCLUDED.owner_user_id",
                    (workflow_id, owner_user_id, field, Jsonb(value)),
                )

    # -- account deletion (plan 32) ------------------------------------------
    async def purge_user(self, user_id: str) -> dict[str, int]:
        """Delete every workflow the user owns, with its versions and state.

        Reported as ``{"workflows", "workflow_versions"}`` — the keys the
        bridge's deletion record reads.
        """
        async with self._pool.connection() as conn, conn.transaction():
            await conn.execute(
                "DELETE FROM workflow_persisted_state WHERE owner_user_id = %s", (user_id,)
            )
            versions = await conn.execute(
                "DELETE FROM workflow_versions WHERE workflow_id IN "
                "(SELECT id FROM workflow_definitions WHERE owner_user_id = %s)",
                (user_id,),
            )
            definitions = await conn.execute(
                "DELETE FROM workflow_definitions WHERE owner_user_id = %s", (user_id,)
            )
            # Persisted state is deleted too; the bridge records these two counts.
            return {"workflows": definitions.rowcount, "workflow_versions": versions.rowcount}

    # -- export (plan 27): keyset pages, never a whole user at once ----------
    async def page_workflows(self, owner_user_id: str, after_id: str, limit: int) -> list[dict[str, Any]]:
        """One page of the owner's workflows — draft, live pointer, origin and notify included — keyed after ``after_id``."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                f"SELECT {_SUMMARY_COLUMNS}, draft FROM workflow_definitions "  # nosec B608
                "WHERE owner_user_id = %s AND id > %s ORDER BY id LIMIT %s",
                (owner_user_id, after_id, limit),
            )
            rows = await cur.fetchall()
        return [{**_summary(row), "draft": _json(row["draft"])} for row in rows]

    async def page_versions(
        self, owner_user_id: str, after: tuple[str, int], limit: int
    ) -> list[dict[str, Any]]:
        """One page of the owner's workflow versions, keyed after ``(id, version_no)``."""
        async with self._pool.connection() as conn:
            cur = await conn.execute(
                "SELECT v.workflow_id, v.version_no, v.spec, v.created_by, v.created_at "
                "FROM workflow_versions v JOIN workflow_definitions d ON d.id = v.workflow_id "
                "WHERE d.owner_user_id = %s AND (v.workflow_id, v.version_no) > (%s, %s) "
                "ORDER BY v.workflow_id, v.version_no LIMIT %s",
                (owner_user_id, after[0], after[1], limit),
            )
            rows = await cur.fetchall()
        return [{**row, "spec": _json(row["spec"])} for row in rows]


__all__ = [
    "DEFAULT_NOTIFY",
    "MAX_LIST_LIMIT",
    "MAX_VERSION_PAGE",
    "UNTITLED",
    "NothingLive",
    "Published",
    "StaleDraft",
    "WorkflowStore",
    "draft_title",
]
