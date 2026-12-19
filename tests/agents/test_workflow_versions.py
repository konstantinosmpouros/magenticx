"""Workflow draft vs live, publish and version history (agents service, plan 50 §3.4).

Pinned here:

* the routes are internal-only and owner-scoped (another owner's workflow or
  version is a 404, like a missing one);
* create stores a **draft** with nothing live (no version); the draft may be
  unfinished, only its shape bounds (a JSON object, 256 KiB) are enforced;
* ``PUT …/draft`` is a compare-and-set on ``draft_rev``: a stale revision is a
  409 ``stale_draft`` carrying the current one; a save appends no version,
  leaves the live one alone and reports the draft's strict issues;
* ``POST …/publish`` holds the draft to the strict rules (422
  ``publish_invalid`` with every issue), appends a version and makes it live;
  publishing an unchanged draft adds nothing; warnings never block;
* restore copies a version into the draft (new ``draft_rev``) — not live, no
  version, no validation;
* the list is newest first, keyset-paged on ``version_no`` and carries a
  short summary (name, step and connection counts) instead of whole specs;
* "Notify me" is stored and validated;
* a run with no pinned version runs the **live** one; a never-published
  workflow is refused (409);
* the store's SQL, against real Postgres when ``WORKFLOW_STORE_TEST_DSN`` (or
  ``CONVERSATION_FILES_TEST_DSN``) names a maintenance database; skipped
  otherwise: the CAS, publish, restore, live resolution, the CHECKs and the
  idempotent backfill of rows written before plan 50.
"""
from __future__ import annotations

import asyncio
import copy
import importlib
import json
import os
import sys
import uuid
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

import pytest
import pytest_asyncio
from langgraph.checkpoint.memory import InMemorySaver

try:
    import psycopg
    from psycopg import conninfo, sql
    from psycopg.rows import dict_row
    from psycopg.types.json import Jsonb
    from psycopg_pool import AsyncConnectionPool
except ImportError:  # the routes half runs without a driver
    psycopg = None

EXAMPLE = Path(__file__).resolve().parent / "fixtures" / "workflows" / "fetch_loop_approval.json"
DSN = os.environ.get("WORKFLOW_STORE_TEST_DSN") or os.environ.get("CONVERSATION_FILES_TEST_DSN")
WORKFLOW_ID = "33333333-3333-3333-3333-333333333333"
NOW = datetime(2026, 11, 6, 12, 0, tzinfo=UTC)
NEVER = {"mode": "never", "email": False}


def _example() -> dict:
    return json.loads(EXAMPLE.read_text(encoding="utf-8"))


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        spec=importlib.import_module("harness.workflows.spec"),
        store=importlib.import_module("harness.workflows.store"),
        validator=importlib.import_module("harness.workflows.validator"),
        utils=importlib.import_module("utils.workflows"),
        checkpointer_store=importlib.import_module("harness.checkpointer.store"),
    )


class FakeStore:
    """``WorkflowStore``'s definition, draft and history half, in memory, same rules."""

    def __init__(self, wf):
        self._canonical = wf.spec.canonical_json
        self._normalize = wf.spec.normalize_spec
        self._title = wf.store.draft_title
        self._stale = wf.store.StaleDraft
        self._nothing_live = wf.store.NothingLive
        self._published = wf.store.Published
        self.rows: dict[str, dict] = {}
        self.versions: dict[tuple[str, int], dict] = {}

    def seed(self, workflow_id: str, owner: str, specs: list[dict], *, draft: dict | None = None) -> None:
        """A published workflow: ``specs`` are versions 1..n, the newest live."""
        self.rows[workflow_id] = {
            "id": workflow_id, "owner_user_id": owner, "name": specs[-1]["name"],
            "description": specs[-1].get("description", ""), "latest_version_no": len(specs),
            "live_version_no": len(specs), "draft_rev": 0, "origin": "user", "status": "active",
            "source_conversation_id": None, "notify": dict(NEVER),
            "created_at": NOW, "updated_at": NOW, "draft": draft if draft is not None else specs[-1],
        }
        for number, spec in enumerate(specs, start=1):
            self.versions[(workflow_id, number)] = {
                "version_no": number, "spec": spec, "created_by": owner, "created_at": NOW, "restored_from": None,
            }

    def _owned(self, owner, workflow_id):
        row = self.rows.get(workflow_id)
        return row if row is not None and row["owner_user_id"] == owner else None

    async def get(self, owner, workflow_id):
        row = self._owned(owner, workflow_id)
        if row is None:
            return None
        live = self.versions.get((workflow_id, row["live_version_no"])) if row["live_version_no"] else None
        return {**row, "spec": live["spec"] if live else None}

    async def create(self, owner, draft, *, origin="user", status="active", source_conversation_id=None):
        workflow_id = str(uuid.uuid4())
        name, description = self._title(draft)
        self.rows[workflow_id] = {
            "id": workflow_id, "owner_user_id": owner, "name": name or "Untitled workflow",
            "description": description or "", "latest_version_no": 0, "live_version_no": None,
            "draft_rev": 0, "origin": origin, "status": status, "source_conversation_id": source_conversation_id,
            "notify": dict(NEVER), "created_at": NOW, "updated_at": NOW, "draft": draft,
        }
        return workflow_id

    async def save_draft(self, owner, workflow_id, draft, *, expected_rev):
        row = self._owned(owner, workflow_id)
        if row is None:
            return None
        if row["draft_rev"] != expected_rev:
            raise self._stale(row["draft_rev"])
        row.update(draft=draft, draft_rev=row["draft_rev"] + 1)
        return {"draft_rev": row["draft_rev"], "updated_at": NOW}

    async def publish(self, owner, workflow_id, spec, *, expected_rev):
        row = self._owned(owner, workflow_id)
        if row is None:
            return None
        if row["draft_rev"] != expected_rev:
            raise self._stale(row["draft_rev"])
        live = row["live_version_no"]
        if live and self._canonical(self._normalize(self.versions[(workflow_id, live)]["spec"])) == self._canonical(spec):
            return self._published(version_no=live, created=False)
        number = row["latest_version_no"] + 1
        self.versions[(workflow_id, number)] = {
            "version_no": number, "spec": spec, "created_by": owner, "created_at": NOW, "restored_from": None,
        }
        row.update(latest_version_no=number, live_version_no=number, status="active", name=spec["name"])
        return self._published(version_no=number, created=True)

    async def restore_to_draft(self, owner, workflow_id, version_no):
        row = self._owned(owner, workflow_id)
        version = self.versions.get((workflow_id, version_no))
        if row is None or version is None:
            return None
        row.update(draft=copy.deepcopy(version["spec"]), draft_rev=row["draft_rev"] + 1)
        return row["draft_rev"]

    async def reset_draft(self, owner, workflow_id, *, expected_rev):
        row = self._owned(owner, workflow_id)
        if row is None:
            return None
        if row["live_version_no"] is None:
            raise self._nothing_live(workflow_id)
        if row["draft_rev"] != expected_rev:
            raise self._stale(row["draft_rev"])
        live = self.versions[(workflow_id, row["live_version_no"])]
        row.update(draft=copy.deepcopy(live["spec"]), draft_rev=row["draft_rev"] + 1)
        return row["draft_rev"]

    async def set_notify(self, owner, workflow_id, notify):
        row = self._owned(owner, workflow_id)
        if row is None:
            return False
        row["notify"] = notify
        return True

    async def list_versions(self, owner, workflow_id, *, limit, before=None):
        if self._owned(owner, workflow_id) is None:
            return None
        numbers = sorted(
            (n for (wid, n) in self.versions if wid == workflow_id and (before is None or n < before)), reverse=True
        )[:limit]
        rows = []
        for n in numbers:
            v = self.versions[(workflow_id, n)]
            rows.append({
                "version_no": n, "created_at": v["created_at"], "created_by": v["created_by"],
                "restored_from": v["restored_from"], "name": v["spec"].get("name", ""),
                "description": v["spec"].get("description", ""),
                "node_count": len(v["spec"].get("nodes", [])), "edge_count": len(v["spec"].get("edges", [])),
            })
        return rows

    async def get_version_detail(self, owner, workflow_id, version_no):
        if self._owned(owner, workflow_id) is None:
            return None
        v = self.versions.get((workflow_id, version_no))
        return None if v is None else copy.deepcopy(v)

    async def get_version(self, owner, workflow_id, version_no):
        row = self._owned(owner, workflow_id)
        number = version_no or (row or {}).get("live_version_no")
        v = self.versions.get((workflow_id, number)) if row is not None and number else None
        return None if v is None else (number, v["spec"])

    async def load_persisted(self, owner, workflow_id):
        return {}

    async def save_persisted(self, owner, workflow_id, values):
        return None


@pytest.fixture
def store(wf, monkeypatch):
    fake = FakeStore(wf)
    monkeypatch.setattr(wf.utils, "workflow_store", lambda: fake)
    return fake


def _normalized(wf, raw: dict) -> dict:
    """A spec as Publish stores it (the validator's model dump)."""
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is not None, issues
    return spec.model_dump(mode="json")


def _three_versions(wf) -> list[dict]:
    first = _normalized(wf, _example())
    second = copy.deepcopy(first)
    second["name"] = "Renamed"
    third = copy.deepcopy(second)
    third["description"] = "A third take."
    return [first, second, third]


# -- routes: guards ----------------------------------------------------------------


@pytest.mark.asyncio
async def test_routes_are_internal_only(client):
    base = f"/workflows/u1/{WORKFLOW_ID}"
    assert (await client.get(f"{base}/versions")).status_code == 403
    assert (await client.get(f"{base}/versions/1")).status_code == 403
    assert (await client.post(f"{base}/versions/1/restore")).status_code == 403
    assert (await client.put(f"{base}/draft", json={"spec": {}, "draft_rev": 0})).status_code == 403
    assert (await client.post(f"{base}/publish", json={"draft_rev": 0})).status_code == 403
    assert (await client.put(f"{base}/notify", json=NEVER)).status_code == 403


@pytest.mark.asyncio
async def test_another_owner_gets_404_everywhere(client, internal_headers, wf, store):
    store.seed(WORKFLOW_ID, "u1", _three_versions(wf))
    base = f"/workflows/u2/{WORKFLOW_ID}"
    assert (await client.get(base, headers=internal_headers)).status_code == 404
    assert (await client.get(f"{base}/versions", headers=internal_headers)).status_code == 404
    assert (await client.get(f"{base}/versions/1", headers=internal_headers)).status_code == 404
    assert (await client.post(f"{base}/versions/1/restore", headers=internal_headers)).status_code == 404
    draft = {"spec": _example(), "draft_rev": 0}
    assert (await client.put(f"{base}/draft", json=draft, headers=internal_headers)).status_code == 404
    assert (await client.post(f"{base}/publish", json={"draft_rev": 0}, headers=internal_headers)).status_code == 404
    assert (await client.put(f"{base}/notify", json=NEVER, headers=internal_headers)).status_code == 404
    # Nothing of u1's moved.
    assert store.rows[WORKFLOW_ID]["draft_rev"] == 0 and store.rows[WORKFLOW_ID]["live_version_no"] == 3
    # The owner's own missing version is a 404 too; a bad number never reaches the store.
    assert (await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions/9", headers=internal_headers)).status_code == 404
    assert (await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions/0", headers=internal_headers)).status_code == 422
    assert (await client.post(f"/workflows/u1/{WORKFLOW_ID}/versions/9/restore",
                              headers=internal_headers)).status_code == 404


# -- create, draft, publish ----------------------------------------------------------


@pytest.mark.asyncio
async def test_create_stores_a_draft_with_nothing_live(client, internal_headers, wf, store):
    unfinished = {"version": 1, "name": "Half done", "nodes": []}
    response = await client.post("/workflows/u1", json={"spec": unfinished, "origin": "template"},
                                 headers=internal_headers)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["draft"] == unfinished and body["spec"] is None
    assert body["live_version_no"] is None and body["latest_version_no"] == 0 and body["draft_rev"] == 0
    assert body["origin"] == "template" and body["status"] == "active" and body["notify"] == NEVER
    assert body["unpublished_changes"] is True and body["name"] == "Half done"
    assert not store.versions

    # The builder agent's origin is not the public create's to claim.
    response = await client.post("/workflows/u1", json={"spec": unfinished, "origin": "agent"},
                                 headers=internal_headers)
    assert response.status_code == 422


@pytest.mark.asyncio
async def test_an_oversized_draft_is_refused(client, internal_headers, wf, store):
    huge = {"version": 1, "name": "Big", "description": "x" * (300 * 1024)}
    response = await client.post("/workflows/u1", json={"spec": huge}, headers=internal_headers)
    assert response.status_code == 422
    assert response.json()["detail"]["errors"][0]["path"] == "$"
    assert not store.rows


@pytest.mark.asyncio
async def test_draft_save_is_a_compare_and_set_and_never_versions(client, internal_headers, wf, store):
    versions = _three_versions(wf)
    store.seed(WORKFLOW_ID, "u1", versions)
    base = f"/workflows/u1/{WORKFLOW_ID}"
    edited = copy.deepcopy(versions[-1])
    edited["nodes"][1]["config"]["url"] = "https://api.example.com/jobs"  # a placeholder: still saved

    response = await client.put(f"{base}/draft", json={"spec": edited, "draft_rev": 0}, headers=internal_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["draft_rev"] == 1
    [issue] = body["issues"]
    assert issue == {"nodeId": "poll", "path": "nodes[1].config.url",
                     "message": "Poll the job: `url` looks like a placeholder.", "severity": "error"}

    # The same revision again lost the race: 409 with the current revision.
    response = await client.put(f"{base}/draft", json={"spec": edited, "draft_rev": 0}, headers=internal_headers)
    assert response.status_code == 409
    assert response.json()["detail"] == {
        "code": "stale_draft", "draftRev": 1,
        "message": "This workflow was changed somewhere else. Reload to see the latest draft.",
    }

    # No version, live untouched; the GET shows draft vs live apart.
    assert len(store.versions) == 3 and store.rows[WORKFLOW_ID]["live_version_no"] == 3
    got = (await client.get(base, headers=internal_headers)).json()
    assert got["draft"]["nodes"][1]["config"]["url"] == "https://api.example.com/jobs"
    assert got["spec"] == versions[-1] and got["draft_rev"] == 1 and got["unpublished_changes"] is True


@pytest.mark.asyncio
async def test_an_invalid_draft_is_kept_with_its_issues(client, internal_headers, wf, store):
    store.seed(WORKFLOW_ID, "u1", _three_versions(wf))
    broken = {"version": 1, "name": "Broken", "nodes": [{"id": "start", "kind": "nope", "config": {}}]}
    response = await client.put(f"/workflows/u1/{WORKFLOW_ID}/draft", json={"spec": broken, "draft_rev": 0},
                                headers=internal_headers)
    assert response.status_code == 200
    assert response.json()["issues"] and all(i["severity"] == "error" for i in response.json()["issues"])
    assert store.rows[WORKFLOW_ID]["draft"] == broken


@pytest.mark.asyncio
async def test_publish_is_strict_then_appends_the_live_version(client, internal_headers, wf, store):
    created = (await client.post("/workflows/u1", json={"spec": _example()}, headers=internal_headers)).json()
    base = f"/workflows/u1/{created['id']}"
    placeholder = _example()
    placeholder["nodes"][1]["config"]["url"] = "https://YOUR_HOST/jobs"
    await client.put(f"{base}/draft", json={"spec": placeholder, "draft_rev": 0}, headers=internal_headers)

    response = await client.post(f"{base}/publish", json={"draft_rev": 1}, headers=internal_headers)
    assert response.status_code == 422
    detail = response.json()["detail"]
    assert detail["code"] == "publish_invalid" and detail["message"] == "Fix these issues before publishing."
    assert detail["errors"][0]["nodeId"] == "poll" and detail["errors"][0]["severity"] == "error"
    assert not store.versions

    await client.put(f"{base}/draft", json={"spec": _example(), "draft_rev": 1}, headers=internal_headers)
    response = await client.post(f"{base}/publish", json={"draft_rev": 1}, headers=internal_headers)
    assert response.status_code == 409 and response.json()["detail"]["draftRev"] == 2

    response = await client.post(f"{base}/publish", json={"draft_rev": 2}, headers=internal_headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["live_version_no"] == 1 and body["latest_version_no"] == 1
    assert body["spec"] == _normalized(wf, _example()) and body["unpublished_changes"] is False
    # The draft keeps its revision: an autosave in flight is not invalidated by a publish.
    assert body["draft_rev"] == 2

    # Unchanged draft: no second version.
    response = await client.post(f"{base}/publish", json={"draft_rev": 2}, headers=internal_headers)
    assert response.status_code == 200 and response.json()["live_version_no"] == 1
    assert list(store.versions) == [(created["id"], 1)]


@pytest.mark.asyncio
async def test_a_warning_never_blocks_publish(client, internal_headers, wf, store):
    raw = _example()
    raw["nodes"][1]["config"].update(method="POST", body={"ping": True})
    store.seed(WORKFLOW_ID, "u1", [_normalized(wf, _example())], draft=raw)
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/publish", json={"draft_rev": 0},
                                 headers=internal_headers)
    assert response.status_code == 200, response.text
    assert response.json()["live_version_no"] == 2


@pytest.mark.asyncio
async def test_validate_route_has_a_strict_mode(client, internal_headers):
    raw = _example()
    raw["nodes"][1]["config"]["url"] = "https://YOUR_HOST/jobs"
    loose = (await client.post("/workflows/validate", json={"spec": raw}, headers=internal_headers)).json()
    assert loose == {"ok": True, "errors": []}
    strict = (await client.post("/workflows/validate?strict=1", json={"spec": raw}, headers=internal_headers)).json()
    assert strict["ok"] is False and strict["errors"][0]["severity"] == "error"

    raw = _example()
    raw["nodes"][1]["config"].update(method="POST", body={"ping": True})
    warned = (await client.post("/workflows/validate?strict=true", json={"spec": raw}, headers=internal_headers)).json()
    assert warned["ok"] is True and [e["severity"] for e in warned["errors"]] == ["warning"]


# -- history -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_is_newest_first_paged_and_summarised(client, internal_headers, wf, store):
    store.seed(WORKFLOW_ID, "u1", _three_versions(wf))
    response = await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions?limit=2", headers=internal_headers)
    assert response.status_code == 200
    body = response.json()
    assert [v["version_no"] for v in body["items"]] == [3, 2]
    assert body["next_before"] == 2
    top = body["items"][0]
    assert top["name"] == "Renamed" and top["description"] == "A third take."
    assert top["node_count"] == len(_example()["nodes"]) and top["edge_count"] == len(_example()["edges"])
    assert top["created_by"] == "u1" and top["restored_from"] is None
    assert "spec" not in top

    response = await client.get(
        f"/workflows/u1/{WORKFLOW_ID}/versions?limit=2&before=2", headers=internal_headers
    )
    body = response.json()
    assert [v["version_no"] for v in body["items"]] == [1]
    assert body["next_before"] is None


@pytest.mark.asyncio
async def test_one_version_carries_its_whole_spec(client, internal_headers, wf, store):
    versions = _three_versions(wf)
    store.seed(WORKFLOW_ID, "u1", versions)
    response = await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions/1", headers=internal_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["version_no"] == 1 and body["spec"] == versions[0]


@pytest.mark.asyncio
async def test_a_legacy_spec_comes_back_normalized(client, internal_headers, wf, store):
    # Stored by an older engine: declared state (persist) and an assign block.
    legacy = _normalized(wf, _example())
    legacy["state"] = [{"name": "last_status", "type": "string", "reducer": "overwrite", "persist": True}]
    legacy["nodes"][1]["config"]["assign"] = {"last_status": "{{output.body.status}}"}
    store.seed(WORKFLOW_ID, "u1", [legacy])
    expected = _normalized(wf, legacy)
    assert "state" not in expected and "assign" not in expected["nodes"][1]["config"]

    body = (await client.get(f"/workflows/u1/{WORKFLOW_ID}", headers=internal_headers)).json()
    assert body["spec"] == expected and body["draft"] == expected
    assert body["unpublished_changes"] is False
    body = (await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions/1", headers=internal_headers)).json()
    assert body["spec"] == expected


@pytest.mark.asyncio
async def test_restore_copies_a_version_into_the_draft_only(client, internal_headers, wf, store):
    versions = _three_versions(wf)
    store.seed(WORKFLOW_ID, "u1", versions)
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/versions/1/restore", headers=internal_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["draft"] == versions[0] and body["draft_rev"] == 1
    assert body["spec"] == versions[2] and body["live_version_no"] == 3 and body["latest_version_no"] == 3
    assert body["unpublished_changes"] is True
    assert len(store.versions) == 3

    # Publishing the restored draft is what makes it live, as a new version.
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/publish", json={"draft_rev": 1},
                                 headers=internal_headers)
    assert response.json()["live_version_no"] == 4
    assert store.versions[(WORKFLOW_ID, 4)]["spec"] == versions[0]


@pytest.mark.asyncio
async def test_discarding_changes_puts_the_live_version_back_in_the_draft(client, internal_headers, wf, store):
    """"Discard changes": the draft the owner saw goes back to the live version;
    nothing live moves and no version is written."""
    versions = _three_versions(wf)
    edited = copy.deepcopy(versions[2])
    edited["name"] = "Edited by the agent"
    store.seed(WORKFLOW_ID, "u1", versions, draft=edited)
    store.rows[WORKFLOW_ID]["draft_rev"] = 4
    base = f"/workflows/u1/{WORKFLOW_ID}/draft/reset"
    # The draft moved on since it was shown: refused, nothing lost.
    response = await client.post(base, json={"draft_rev": 3}, headers=internal_headers)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "stale_draft"
    assert response.json()["detail"]["draftRev"] == 4 and store.rows[WORKFLOW_ID]["draft"] == edited

    response = await client.post(base, json={"draft_rev": 4}, headers=internal_headers)
    assert response.status_code == 200
    body = response.json()
    assert body["draft"] == versions[2] and body["draft_rev"] == 5 and body["unpublished_changes"] is False
    assert body["live_version_no"] == 3 and len(store.versions) == 3


@pytest.mark.asyncio
async def test_discarding_changes_needs_a_live_version_and_the_owner(client, internal_headers, wf, store):
    never = await store.create("u1", _example())
    response = await client.post(f"/workflows/u1/{never}/draft/reset", json={"draft_rev": 0},
                                 headers=internal_headers)
    assert response.status_code == 409 and response.json()["detail"]["code"] == "nothing_live"
    store.seed(WORKFLOW_ID, "u1", _three_versions(wf))
    response = await client.post(f"/workflows/u2/{WORKFLOW_ID}/draft/reset", json={"draft_rev": 0},
                                 headers=internal_headers)
    assert response.status_code == 404
    assert (await client.post(f"/workflows/u1/{WORKFLOW_ID}/draft/reset", json={"draft_rev": 0})).status_code == 403


@pytest.mark.asyncio
async def test_a_version_that_no_longer_validates_still_restores_into_the_draft(client, internal_headers, wf, store):
    versions = _three_versions(wf)
    broken = copy.deepcopy(versions[0])
    broken["nodes"][1]["config"]["url"] = "{{input.nope}}"
    store.seed(WORKFLOW_ID, "u1", [broken, *versions[1:]])
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/versions/1/restore", headers=internal_headers)
    assert response.status_code == 200 and response.json()["draft"] == broken
    # …and Publish is where today's rules refuse it.
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/publish", json={"draft_rev": 1},
                                 headers=internal_headers)
    assert response.status_code == 422 and response.json()["detail"]["errors"][0]["nodeId"] == "poll"
    assert store.rows[WORKFLOW_ID]["live_version_no"] == 3


NOTES = [
    {"id": "n1", "text": "**Why:** the job API is slow.", "position": {"x": -40.0, "y": -200.0}, "width": 260.0},
    {"id": "n2", "text": "Pages on-call only after approval.", "position": {"x": 900.0, "y": 300.0}, "width": None},
]


@pytest.mark.asyncio
async def test_notes_and_orientation_survive_restore_and_publish(client, internal_headers, wf, store):
    first = _normalized(wf, {**_example(), "notes": NOTES, "layout": {"direction": "TB"}})
    assert first["notes"] == NOTES and first["layout"] == {"direction": "TB"}
    second = {**copy.deepcopy(first), "notes": [], "layout": {"direction": "LR"}}
    store.seed(WORKFLOW_ID, "u1", [first, second])

    body = (await client.get(f"/workflows/u1/{WORKFLOW_ID}/versions/1", headers=internal_headers)).json()
    assert body["spec"]["notes"] == NOTES and body["spec"]["layout"] == {"direction": "TB"}
    await client.post(f"/workflows/u1/{WORKFLOW_ID}/versions/1/restore", headers=internal_headers)
    published = (await client.post(f"/workflows/u1/{WORKFLOW_ID}/publish", json={"draft_rev": 1},
                                   headers=internal_headers)).json()
    assert published["live_version_no"] == 3
    assert published["spec"]["notes"] == NOTES and published["spec"]["layout"] == {"direction": "TB"}


@pytest.mark.asyncio
async def test_a_spec_saved_before_notes_publishes_as_unchanged(client, internal_headers, wf, store):
    # Live before notes / layout existed: neither key; the draft is the same in today's shape.
    old = _normalized(wf, _example())
    old.pop("notes")
    old.pop("layout")
    store.seed(WORKFLOW_ID, "u1", [old], draft=_normalized(wf, old))
    body = (await client.get(f"/workflows/u1/{WORKFLOW_ID}", headers=internal_headers)).json()
    assert body["spec"]["notes"] == [] and body["spec"]["layout"] == {"direction": "LR"}
    assert body["unpublished_changes"] is False
    response = await client.post(f"/workflows/u1/{WORKFLOW_ID}/publish", json={"draft_rev": 0},
                                 headers=internal_headers)
    assert response.status_code == 200 and response.json()["live_version_no"] == 1
    assert (WORKFLOW_ID, 2) not in store.versions


# -- notify --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_notify_is_stored_and_validated(client, internal_headers, wf, store):
    store.seed(WORKFLOW_ID, "u1", _three_versions(wf))
    base = f"/workflows/u1/{WORKFLOW_ID}"
    choice = {"mode": "needs_me", "email": True}
    response = await client.put(f"{base}/notify", json=choice, headers=internal_headers)
    assert response.status_code == 200 and response.json() == choice
    assert (await client.get(base, headers=internal_headers)).json()["notify"] == choice
    for bad in ({"mode": "sometimes", "email": False}, {"mode": "never", "email": "yes"}, {**choice, "extra": 1}):
        assert (await client.put(f"{base}/notify", json=bad, headers=internal_headers)).status_code == 422
    assert store.rows[WORKFLOW_ID]["notify"] == choice


# -- runs use the live version -------------------------------------------------------


@pytest.mark.asyncio
async def test_a_run_uses_the_live_version_and_a_draft_never_runs(client, internal_headers, wf, store):
    wf.checkpointer_store.set_checkpointer(InMemorySaver())
    created = (await client.post("/workflows/u1", json={"spec": _example()}, headers=internal_headers)).json()
    body = {
        "run_id": "r-1", "thread_id": "th-1", "owner_user_id": "u1", "workflow_id": created["id"],
        "version_no": None, "inputs": {"job_url": "https://jobs.acme.test/1"}, "resume": None,
    }
    try:
        response = await client.post("/workflows/runs/stream", json=body, headers=internal_headers)
        assert response.status_code == 409
        assert response.json()["detail"]["message"] == "This workflow has not been published yet."
        # Another owner's id is still a 404, never a hint that it exists.
        response = await client.post("/workflows/runs/stream", json={**body, "owner_user_id": "u2"},
                                     headers=internal_headers)
        assert response.status_code == 404
    finally:
        wf.checkpointer_store.set_checkpointer(None)

    # Published, then edited: an unpinned run resolves to the live version, not the draft.
    await client.post(f"/workflows/u1/{created['id']}/publish", json={"draft_rev": 0}, headers=internal_headers)
    edited = _example()
    edited["name"] = "Edited, not published"
    await client.put(f"/workflows/u1/{created['id']}/draft", json={"spec": edited, "draft_rev": 0},
                     headers=internal_headers)
    number, spec = await store.get_version("u1", created["id"], None)
    assert number == 1 and spec["name"] == _example()["name"]


# -- the store's SQL, against Postgres ---------------------------------------------


@pytest.fixture(scope="module")
def event_loop_policy():
    """psycopg's async mode cannot run on Windows' default Proactor loop."""
    if sys.platform == "win32":
        return asyncio.WindowsSelectorEventLoopPolicy()
    return asyncio.DefaultEventLoopPolicy()


@pytest_asyncio.fixture
async def pg(agents_service):
    """A throwaway database with the store's tables: ``(store, pool)``."""
    if not DSN or psycopg is None:
        pytest.skip("WORKFLOW_STORE_TEST_DSN is not set (or psycopg is missing)")

    database = f"workflow_store_test_{uuid.uuid4().hex[:8]}"
    async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
        await admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    pool = AsyncConnectionPool(
        conninfo.make_conninfo(DSN, dbname=database), min_size=1, max_size=4, open=False,
        kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None},
    )
    await pool.open()
    try:
        store = importlib.import_module("harness.workflows.store").WorkflowStore(pool)
        await store.setup()
        await store.setup()  # the DDL is idempotent
        yield store, pool
    finally:
        await pool.close()
        async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
            await admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(database)))


@pytest.fixture
def pg_store(pg):
    return pg[0]


async def _published(store, wf, specs: list[dict]) -> str:
    """A workflow whose versions are ``specs``, each published in turn."""
    workflow_id = await store.create("u1", specs[0])
    rev = 0
    for index, spec in enumerate(specs):
        if index:
            rev = (await store.save_draft("u1", workflow_id, spec, expected_rev=rev))["draft_rev"]
        await store.publish("u1", workflow_id, _normalized(wf, spec), expected_rev=rev)
    return workflow_id


@pytest.mark.asyncio
async def test_store_draft_is_a_compare_and_set_against_postgres(pg_store, wf):
    workflow_id = await pg_store.create("u1", {"name": "  Draft one  ", "nodes": []})
    row = await pg_store.get("u1", workflow_id)
    assert row["name"] == "Draft one" and row["draft_rev"] == 0 and row["live_version_no"] is None
    assert row["latest_version_no"] == 0 and row["spec"] is None and row["notify"] == NEVER
    assert row["origin"] == "user" and row["status"] == "active"

    saved = await pg_store.save_draft("u1", workflow_id, {"name": "Draft two"}, expected_rev=0)
    assert saved["draft_rev"] == 1
    with pytest.raises(wf.store.StaleDraft) as stale:
        await pg_store.save_draft("u1", workflow_id, {"name": "Lost"}, expected_rev=0)
    assert stale.value.current_rev == 1
    assert await pg_store.save_draft("u2", workflow_id, {"name": "Not mine"}, expected_rev=1) is None
    # A draft without a usable name keeps the row's.
    await pg_store.save_draft("u1", workflow_id, {"name": "   "}, expected_rev=1)
    row = await pg_store.get("u1", workflow_id)
    assert row["name"] == "Draft two" and row["draft"] == {"name": "   "} and row["draft_rev"] == 2
    assert await pg_store.list_versions("u1", workflow_id, limit=10) == []


@pytest.mark.asyncio
async def test_store_publish_and_live_resolution_against_postgres(pg_store, wf):
    versions = _three_versions(wf)
    workflow_id = await pg_store.create("u1", versions[0])
    assert await pg_store.get_version("u1", workflow_id, None) is None  # nothing live yet

    published = await pg_store.publish("u1", workflow_id, versions[0], expected_rev=0)
    assert (published.version_no, published.created) == (1, True)
    again = await pg_store.publish("u1", workflow_id, versions[0], expected_rev=0)
    assert (again.version_no, again.created) == (1, False)
    with pytest.raises(wf.store.StaleDraft):
        await pg_store.publish("u1", workflow_id, versions[1], expected_rev=5)
    assert await pg_store.publish("u2", workflow_id, versions[1], expected_rev=0) is None

    # A draft edit leaves the live version alone.
    await pg_store.save_draft("u1", workflow_id, versions[1], expected_rev=0)
    assert (await pg_store.get_version("u1", workflow_id, None))[0] == 1
    row = await pg_store.get("u1", workflow_id)
    assert row["spec"] == versions[0] and row["draft"] == versions[1]

    published = await pg_store.publish("u1", workflow_id, versions[1], expected_rev=1)
    assert published.version_no == 2
    number, spec = await pg_store.get_version("u1", workflow_id, None)
    assert number == 2 and spec == versions[1]
    assert (await pg_store.get_version("u1", workflow_id, 1))[1] == versions[0]  # a pinned old run resumes on it
    row = await pg_store.get("u1", workflow_id)
    assert row["live_version_no"] == 2 and row["latest_version_no"] == 2 and row["name"] == "Renamed"
    assert row["draft_rev"] == 1  # publish never touches the draft revision


@pytest.mark.asyncio
async def test_store_list_flags_unpublished_changes_against_postgres(pg_store, wf):
    """The list's flag matches the single GET's: never live → changes; a draft
    equal to live (as stored, or only once both are normalized) → none; an edit → changes."""
    raw = _example()  # as the builder sends it: not the validator's dump
    workflow_id = await pg_store.create("u1", raw)
    other = await pg_store.create("u2", raw)

    def flags(rows):
        return {row["id"]: row["unpublished_changes"] for row in rows}

    assert flags(await pg_store.list("u1", limit=10, offset=0)) == {workflow_id: True}
    await pg_store.publish("u1", workflow_id, _normalized(wf, raw), expected_rev=0)
    # The stored draft differs from the stored live spec, but not once normalized.
    assert flags(await pg_store.list("u1", limit=10, offset=0)) == {workflow_id: False}
    edited = copy.deepcopy(raw)
    edited["name"] = "Edited"
    await pg_store.save_draft("u1", workflow_id, edited, expected_rev=0)
    assert flags(await pg_store.list("u1", limit=10, offset=0)) == {workflow_id: True}
    await pg_store.save_draft("u1", workflow_id, _normalized(wf, raw), expected_rev=1)
    assert flags(await pg_store.list("u1", limit=10, offset=0)) == {workflow_id: False}  # equal as stored
    assert flags(await pg_store.list("u2", limit=10, offset=0)) == {other: True}


@pytest.mark.asyncio
async def test_store_history_and_restore_against_postgres(pg_store, wf):
    versions = _three_versions(wf)
    workflow_id = await _published(pg_store, wf, versions)

    page = await pg_store.list_versions("u1", workflow_id, limit=2)
    assert [r["version_no"] for r in page] == [3, 2]
    assert page[0]["name"] == "Renamed" and page[0]["description"] == "A third take."
    assert page[0]["node_count"] == len(versions[0]["nodes"]) and page[0]["edge_count"] == len(versions[0]["edges"])
    assert page[0]["created_by"] == "u1" and page[0]["restored_from"] is None
    assert [r["version_no"] for r in await pg_store.list_versions("u1", workflow_id, limit=2, before=2)] == [1]
    assert await pg_store.list_versions("u2", workflow_id, limit=10) is None

    detail = await pg_store.get_version_detail("u1", workflow_id, 1)
    assert detail["spec"] == versions[0] and detail["version_no"] == 1
    assert await pg_store.get_version_detail("u2", workflow_id, 1) is None
    assert await pg_store.get_version_detail("u1", workflow_id, 9) is None

    rev = (await pg_store.get("u1", workflow_id))["draft_rev"]
    assert await pg_store.restore_to_draft("u1", workflow_id, 1) == rev + 1
    row = await pg_store.get("u1", workflow_id)
    assert row["draft"] == versions[0] and row["name"] == versions[0]["name"]
    assert row["live_version_no"] == 3 and row["spec"] == versions[2]
    assert [r["version_no"] for r in await pg_store.list_versions("u1", workflow_id, limit=10)] == [3, 2, 1]
    assert await pg_store.restore_to_draft("u1", workflow_id, 9) is None
    assert await pg_store.restore_to_draft("u2", workflow_id, 1) is None


@pytest.mark.asyncio
async def test_store_treats_a_pre_notes_live_spec_as_unchanged(pg_store, wf):
    old = _normalized(wf, _example())
    old.pop("notes")
    old.pop("layout")
    workflow_id = await pg_store.create("u1", old)
    assert (await pg_store.publish("u1", workflow_id, old, expected_rev=0)).version_no == 1
    # The same spec in today's shape (defaults filled) is no change.
    assert (await pg_store.publish("u1", workflow_id, _normalized(wf, old), expected_rev=0)).created is False
    with_notes = _normalized(wf, {**old, "notes": NOTES, "layout": {"direction": "TB"}})
    assert (await pg_store.publish("u1", workflow_id, with_notes, expected_rev=0)).version_no == 2
    detail = await pg_store.get_version_detail("u1", workflow_id, 2)
    assert detail["spec"]["notes"] == NOTES and detail["spec"]["layout"] == {"direction": "TB"}


@pytest.mark.asyncio
async def test_store_notify_and_checks_against_postgres(pg, wf):
    store, pool = pg
    workflow_id = await store.create("u1", {"name": "Flow"}, origin="agent", status="draft",
                                     source_conversation_id="conv-1")
    row = await store.get("u1", workflow_id)
    assert (row["origin"], row["status"], row["source_conversation_id"]) == ("agent", "draft", "conv-1")
    assert await store.set_notify("u1", workflow_id, {"mode": "every_run", "email": True}) is True
    assert (await store.get("u1", workflow_id))["notify"] == {"mode": "every_run", "email": True}
    assert await store.set_notify("u2", workflow_id, NEVER) is False

    # The CHECKs hold even against a caller that skipped validation.
    for statement in (
        "UPDATE workflow_definitions SET origin = 'robot' WHERE id = %s",
        "UPDATE workflow_definitions SET status = 'live' WHERE id = %s",
        "UPDATE workflow_definitions SET notify = '{\"mode\": \"loud\", \"email\": false}' WHERE id = %s",
        "UPDATE workflow_definitions SET notify = '{\"mode\": \"never\"}' WHERE id = %s",
    ):
        async with pool.connection() as conn:
            with pytest.raises(psycopg.errors.CheckViolation):
                await conn.execute(statement, (workflow_id,))

    # Publishing keeps the row: an agent draft becomes active.
    await store.publish("u1", workflow_id, _normalized(wf, _example()), expected_rev=0)
    assert (await store.get("u1", workflow_id))["status"] == "active"
    [exported] = await store.page_workflows("u1", "", 10)
    assert exported["live_version_no"] == 1 and exported["notify"] == {"mode": "every_run", "email": True}
    assert exported["origin"] == "agent" and exported["draft"] == {"name": "Flow"}


@pytest.mark.asyncio
async def test_rows_from_before_plan_50_are_backfilled_live_idempotently(pg, wf):
    store, pool = pg
    spec = _normalized(wf, _example())
    legacy_id, fresh_id = str(uuid.uuid4()), await store.create("u1", spec)
    async with pool.connection() as conn:
        # A row as the old engine wrote it: two versions, the newest = what ran, no live pointer.
        await conn.execute(
            "INSERT INTO workflow_definitions (id, owner_user_id, name, draft, latest_version_no, live_version_no) "
            "VALUES (%s, 'u1', 'Old', %s, 2, NULL)", (legacy_id, Jsonb(spec)),
        )
        for number in (1, 2):
            await conn.execute(
                "INSERT INTO workflow_versions (workflow_id, version_no, spec, created_by) VALUES (%s, %s, %s, 'u1')",
                (legacy_id, number, Jsonb(spec)),
            )
    await store.setup()
    await store.setup()
    legacy = await store.get("u1", legacy_id)
    assert legacy["live_version_no"] == 2 and legacy["spec"] == spec and legacy["draft_rev"] == 0
    assert (await store.get_version("u1", legacy_id, None))[0] == 2
    # A never-published draft is not "backfilled" into running.
    assert (await store.get("u1", fresh_id))["live_version_no"] is None


@pytest.mark.asyncio
async def test_kept_values_round_trip_through_postgres(pg_store, wf):
    """jsonb comes back decoded: a kept string must not be parsed a second time."""
    workflow_id = await pg_store.create("u1", _example())
    kept = {"last_status": "healthy", "checks": 2, "last_rates": {"USD": 1.1}, "seen": ["a", "b"], "none": None}
    await pg_store.save_persisted("u1", workflow_id, kept)
    assert await pg_store.load_persisted("u1", workflow_id) == kept


@pytest.mark.asyncio
async def test_store_reset_draft_is_a_compare_and_set_against_postgres(pg_store, wf):
    """"Discard changes": the live version back into the draft, only at the
    revision the owner saw; never for a workflow nothing was published of."""
    versions = _three_versions(wf)
    never = await pg_store.create("u1", versions[0])
    with pytest.raises(wf.store.NothingLive):
        await pg_store.reset_draft("u1", never, expected_rev=0)

    workflow_id = await _published(pg_store, wf, versions[:2])
    rev = (await pg_store.get("u1", workflow_id))["draft_rev"]
    rev = (await pg_store.save_draft("u1", workflow_id, versions[2], expected_rev=rev))["draft_rev"]
    with pytest.raises(wf.store.StaleDraft) as stale:
        await pg_store.reset_draft("u1", workflow_id, expected_rev=rev - 1)
    assert stale.value.current_rev == rev
    assert await pg_store.reset_draft("u2", workflow_id, expected_rev=rev) is None
    assert (await pg_store.get("u1", workflow_id))["draft"] == versions[2]  # nothing lost

    assert await pg_store.reset_draft("u1", workflow_id, expected_rev=rev) == rev + 1
    row = await pg_store.get("u1", workflow_id)
    assert row["draft"] == versions[1] and row["spec"] == versions[1] and row["name"] == versions[1]["name"]
    assert row["live_version_no"] == 2 and row["latest_version_no"] == 2
