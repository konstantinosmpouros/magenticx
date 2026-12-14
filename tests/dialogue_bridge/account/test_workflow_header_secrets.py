"""Workflow fetch steps' secret header values (plan 50 §9, D5) — the bridge side.

The values live in the per-user secrets store (here on the versioned fake KMS
of ``conftest.py``), the specs hold ``[saved secret]``. Pinned, boundary by
boundary:

* autosave moves a literal value into the store; what goes upstream never
  holds it, and a warning issue says so once;
* GET migrates a legacy draft before answering, so the UI never receives a
  value; versions and test snapshots are answered masked;
* ``PUT …/header-secrets`` stores a value write-only (204, no echo), only for a
  secret-looking header of a fetch step of the caller's own draft;
* Publish refuses a reference with no stored value and prunes values nothing
  refers to; delete removes every value of the workflow;
* a run leg opens exactly the values its spec refers to, for its owner only;
  the purpose is the store's ``workflow_header:`` scope.
"""
from __future__ import annotations

import base64
import json
from typing import Any

import httpx
import pytest

import engine.account.user_secrets as user_secrets
import engine.automation.workflow_header_secrets as header_secrets
import engine.automation.workflow_schedules as workflow_schedules
from core.database import UserTable

WF_ID = "wf-hs-1"
REF = header_secrets.SECRET_REF
TOKEN = "Bearer sk-live-0123456789abcdef"


def _spec(headers: dict[str, str] | None = None) -> dict[str, Any]:
    return {
        "version": 1, "name": "Flow", "inputs": [],
        "nodes": [
            {"id": "start", "kind": "trigger.manual", "config": {}},
            {"id": "get", "kind": "fetch", "config": {"url": "https://api.acme.test/v1", "headers": headers or {}}},
            {"id": "done", "kind": "end", "config": {}},
        ],
        "edges": [{"id": "e1", "source": "start", "target": "get"}, {"id": "e2", "source": "get", "target": "done"}],
    }


def _body(*, draft: dict[str, Any], spec: dict[str, Any] | None = None, draft_rev: int = 0,
          live: int | None = None) -> dict[str, Any]:
    return {
        "id": WF_ID, "name": "Flow", "description": "", "spec": spec, "draft": draft, "draft_rev": draft_rev,
        "latest_version_no": live or 0, "live_version_no": live, "unpublished_changes": spec != draft,
        "origin": "user", "status": "active", "source_conversation_id": None,
        "notify": {"mode": "never", "email": False},
        "created_at": "2026-12-01T10:00:00", "updated_at": "2026-12-02T10:00:00",
    }


class Upstream:
    """A stateful agents service for one workflow: GET / PUT draft / publish."""

    def __init__(self, fake, uid: str, draft: dict[str, Any], spec: dict[str, Any] | None = None, rev: int = 0):
        self.draft, self.spec, self.rev, self.live = draft, spec, rev, None
        base = f"/workflows/{uid}/{WF_ID}"
        fake.on("GET", base, lambda _r: httpx.Response(200, json=self.body()))
        fake.on("PUT", f"{base}/draft", self.put_draft)
        fake.on("POST", f"{base}/publish", self.publish)
        fake.on("DELETE", base, httpx.Response(204))

    def body(self) -> dict[str, Any]:
        return _body(draft=self.draft, spec=self.spec, draft_rev=self.rev, live=self.live)

    def put_draft(self, request: httpx.Request) -> httpx.Response:
        sent = json.loads(request.content)
        if sent["draft_rev"] != self.rev:
            return httpx.Response(409, json={"detail": {"code": "stale_draft", "message": "x", "draftRev": self.rev}})
        self.draft, self.rev = sent["spec"], self.rev + 1
        return httpx.Response(200, json={"draft_rev": self.rev, "updated_at": "2026-12-02T10:00:00", "issues": []})

    def publish(self, request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content) == {"draft_rev": self.rev}
        self.spec, self.live = self.draft, (self.live or 0) + 1
        return httpx.Response(200, json=self.body())


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory, secrets_env):
    monkeypatch.setattr(workflow_schedules, "SessionLocal", session_factory)
    monkeypatch.setattr(header_secrets, "SessionLocal", session_factory)


async def _stored(session_factory, uid: str) -> dict[str, str]:
    """Every workflow_header value of ``uid``, opened, by purpose."""
    async with session_factory() as db:
        metas = await user_secrets.list_meta(db, user_id=uid, purpose_prefix=header_secrets.workflow_prefix(WF_ID))
        return {m.purpose: await user_secrets.read_for_call(db, user_id=uid, purpose=m.purpose, reason="test")
                for m in metas}


def _purpose(header: str = "Authorization") -> str:
    return header_secrets.purpose(WF_ID, "get", header)


def _no_literal(request: httpx.Request) -> bool:
    return TOKEN.encode() not in request.content and b"sk-live" not in request.content


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------
def test_secret_key_matches_the_agents_service_rule():
    assert header_secrets.secret_key("get", "Authorization") == "get:authorization"
    hashed = header_secrets.secret_key("get", "X-Weird#Key")
    assert hashed.startswith("get:h-") and len(hashed) == len("get:h-") + 24
    assert header_secrets.purpose(WF_ID, "get", "X-Api-Key") == f"workflow_header:{WF_ID}:get:x-api-key"
    user_secrets.check_purpose(header_secrets.purpose(WF_ID, "a" * 64, "x-" + "k" * 62))


def test_only_literal_secret_values_move():
    spec = _spec({"Authorization": TOKEN, "Accept": "application/json", "X-Api-Key": REF,
                  "X-Token": "Bearer {{input.token}}", "Cookie": "  "})
    assert [(r.node_id, r.header) for r in header_secrets.literal_secrets(spec)] == [("get", "Authorization")]
    assert [r.header for r in header_secrets.references(spec)] == ["X-Api-Key"]
    masked = header_secrets.mask_spec(spec)["nodes"][1]["config"]["headers"]
    assert masked["Authorization"] == header_secrets.MASK and masked["X-Token"] == "Bearer {{input.token}}"
    assert spec["nodes"][1]["config"]["headers"]["Authorization"] == TOKEN  # not mutated


# ---------------------------------------------------------------------------
# Autosave, GET, versions, snapshots
# ---------------------------------------------------------------------------
async def test_autosave_moves_a_literal_into_the_store_and_warns_once(
    client, agents_service, seeded_user, session_factory
):
    up = Upstream(agents_service, seeded_user.id, _spec(), rev=3)
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft",
                            json={"spec": _spec({"Authorization": TOKEN}), "draftRev": 3})
    assert resp.status_code == 200, resp.text
    [warning] = resp.json()["issues"]
    assert warning["severity"] == "warning" and warning["nodeId"] == "get"
    assert warning["path"] == "nodes[1].config.headers.Authorization" and "sk-live" not in resp.text
    assert up.draft["nodes"][1]["config"]["headers"] == {"Authorization": REF}
    assert all(_no_literal(call) for call in agents_service.calls)
    assert await _stored(session_factory, seeded_user.id) == {_purpose(): TOKEN}

    # The next save sends the reference: nothing moves, no warning, no error.
    again = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft",
                             json={"spec": up.draft, "draftRev": up.rev})
    assert again.status_code == 200 and again.json()["issues"] == []


async def test_a_reference_without_a_value_is_an_error_issue(client, agents_service, seeded_user):
    Upstream(agents_service, seeded_user.id, _spec())
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft",
                            json={"spec": _spec({"X-Api-Key": REF}), "draftRev": 0})
    [issue] = resp.json()["issues"]
    assert issue["severity"] == "error" and "no saved value" in issue["message"]


async def test_get_migrates_a_legacy_draft_and_masks_the_live_spec(
    client, agents_service, seeded_user, session_factory
):
    legacy = _spec({"Authorization": TOKEN})
    up = Upstream(agents_service, seeded_user.id, legacy, spec=legacy, rev=5)
    up.live = 1
    resp = await client.get(f"/v1/workflows/{seeded_user.id}/{WF_ID}")
    assert resp.status_code == 200 and "sk-live" not in resp.text
    body = resp.json()
    assert body["draft"]["nodes"][1]["config"]["headers"] == {"Authorization": REF}
    assert body["draftRev"] == 6 == up.rev
    assert body["spec"]["nodes"][1]["config"]["headers"] == {"Authorization": header_secrets.MASK}
    assert await _stored(session_factory, seeded_user.id) == {_purpose(): TOKEN}


async def test_versions_and_snapshots_are_answered_masked(client, agents_service, seeded_user):
    uid = seeded_user.id
    legacy = _spec({"Authorization": TOKEN})
    agents_service.on("GET", f"/workflows/{uid}/{WF_ID}/versions/1", httpx.Response(200, json={
        "version_no": 1, "created_at": "2026-11-01T10:00:00", "created_by": "u", "restored_from": None,
        "spec": legacy,
    }))
    snapshot_id = "0b9f6a1e-1111-4222-8333-444455556666"
    agents_service.on("GET", f"/workflows/{uid}/{WF_ID}/test-snapshots/{snapshot_id}", httpx.Response(200, json={
        "id": snapshot_id, "workflow_id": WF_ID, "spec": legacy, "spec_hash": "h", "created_at": "2026-11-01T10:00:00",
    }))
    version = await client.get(f"/v1/workflows/{uid}/{WF_ID}/versions/1")
    snapshot = await client.get(f"/v1/workflows/{uid}/{WF_ID}/test-snapshots/{snapshot_id}")
    for resp in (version, snapshot):
        assert resp.status_code == 200 and "sk-live" not in resp.text
        assert resp.json()["spec"]["nodes"][1]["config"]["headers"]["Authorization"] == header_secrets.MASK


# ---------------------------------------------------------------------------
# The write-only route
# ---------------------------------------------------------------------------
async def test_put_stores_write_only_and_delete_removes(client, agents_service, seeded_user, session_factory):
    Upstream(agents_service, seeded_user.id, _spec({"Authorization": REF}))
    url = f"/v1/workflows/{seeded_user.id}/{WF_ID}/header-secrets"
    resp = await client.put(url, json={"nodeId": "get", "header": "Authorization", "value": f"  {TOKEN} "})
    assert resp.status_code == 204 and resp.content == b""
    assert await _stored(session_factory, seeded_user.id) == {_purpose(): TOKEN}
    assert all(_no_literal(call) for call in agents_service.calls)

    resp = await client.delete(url, params={"nodeId": "get", "header": "Authorization"})
    assert resp.status_code == 204
    assert await _stored(session_factory, seeded_user.id) == {}


@pytest.mark.parametrize("body, code", [
    ({"nodeId": "get", "header": "Accept", "value": "x"}, "not_secret_header"),
    ({"nodeId": "nope", "header": "Authorization", "value": "x"}, "unknown_step"),
    ({"nodeId": "start", "header": "Authorization", "value": "x"}, "unknown_step"),
])
async def test_put_refuses_other_headers_and_steps(client, agents_service, seeded_user, body, code):
    Upstream(agents_service, seeded_user.id, _spec())
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/header-secrets", json=body)
    assert resp.status_code == 422 and resp.json()["detail"]["code"] == code


@pytest.mark.parametrize("value", ["", "a\nb", "Bearer {{input.token}}", "x" * 4097])
async def test_put_refuses_bad_values_before_anything(client, agents_service, seeded_user, value):
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/header-secrets",
                            json={"nodeId": "get", "header": "Authorization", "value": value})
    assert resp.status_code == 422 and not agents_service.calls


async def test_put_on_someone_elses_workflow_is_a_404_and_stores_nothing(
    client, agents_service, seeded_user, session_factory
):
    agents_service.on("GET", f"/workflows/{seeded_user.id}/{WF_ID}", httpx.Response(404, json={"detail": "Unknown workflow."}))
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/header-secrets",
                            json={"nodeId": "get", "header": "Authorization", "value": TOKEN})
    assert resp.status_code == 404
    assert await _stored(session_factory, seeded_user.id) == {}


# ---------------------------------------------------------------------------
# Publish, delete
# ---------------------------------------------------------------------------
async def test_publish_refuses_a_reference_without_a_value(client, agents_service, seeded_user):
    up = Upstream(agents_service, seeded_user.id, _spec({"Authorization": REF}))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 0})
    assert resp.status_code == 422 and resp.json()["detail"]["code"] == "publish_invalid"
    [error] = resp.json()["detail"]["errors"]
    assert error["path"] == "nodes[1].config.headers.Authorization"
    assert up.live is None


async def test_publish_migrates_a_legacy_literal_and_prunes_unused_values(
    client, agents_service, seeded_user, session_factory
):
    uid = seeded_user.id
    up = Upstream(agents_service, uid, _spec({"Authorization": TOKEN}), rev=2)
    async with session_factory() as db:  # a value no spec refers to any more
        await header_secrets.store_value(db, user_id=uid, workflow_id=WF_ID, node_id="old", header="X-Api-Key",
                                         value="stale-key-123")
        await db.commit()
    resp = await client.post(f"/v1/workflows/{uid}/{WF_ID}/publish", json={"draftRev": 2})
    assert resp.status_code == 200, resp.text
    assert "sk-live" not in resp.text and up.live == 1
    assert up.spec["nodes"][1]["config"]["headers"] == {"Authorization": REF}
    assert all(_no_literal(call) for call in agents_service.calls if call.url.path.endswith(("/draft", "/publish")))
    assert await _stored(session_factory, uid) == {_purpose(): TOKEN}


async def test_deleting_the_workflow_deletes_its_values(client, agents_service, seeded_user, session_factory):
    uid = seeded_user.id
    Upstream(agents_service, uid, _spec({"Authorization": REF}))
    async with session_factory() as db:
        await header_secrets.store_value(db, user_id=uid, workflow_id=WF_ID, node_id="get", header="Authorization",
                                         value=TOKEN)
        await header_secrets.store_value(db, user_id=uid, workflow_id="wf-other", node_id="get",
                                         header="Authorization", value="other-token-1")
        await db.commit()
    assert (await client.delete(f"/v1/workflows/{uid}/{WF_ID}")).status_code == 204
    assert await _stored(session_factory, uid) == {}
    async with session_factory() as db:  # another workflow's value is untouched
        assert await user_secrets.read_for_call(
            db, user_id=uid, purpose=header_secrets.purpose("wf-other", "get", "Authorization"), reason="test",
        ) == "other-token-1"


# ---------------------------------------------------------------------------
# Run legs
# ---------------------------------------------------------------------------
def _decode(headers: dict[str, str]) -> dict[str, str]:
    raw = headers[header_secrets.HEADER]
    return json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))


async def test_a_run_leg_resolves_its_references_for_the_owner_only(seeded_user, session_factory):
    uid = seeded_user.id
    async with session_factory() as db:
        await header_secrets.store_value(db, user_id=uid, workflow_id=WF_ID, node_id="get", header="Authorization",
                                         value=TOKEN)
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.commit()
        other_id = other.id
    spec = _spec({"Authorization": REF, "X-Api-Key": REF, "Accept": "text/plain"})
    headers = await header_secrets.leg_header(uid, WF_ID, spec, "run-1")
    # The missing X-Api-Key is left out; its step fails on its own.
    assert _decode(headers) == {"get:authorization": TOKEN}
    # The same workflow id under another user opens nothing.
    assert await header_secrets.leg_header(other_id, WF_ID, spec, "run-2") == {}
    # A spec without references opens nothing at all.
    assert await header_secrets.leg_header(uid, WF_ID, _spec({"Accept": "x"}), "run-3") == {}


async def test_the_store_refuses_a_purpose_outside_the_scopes(session_factory):
    with pytest.raises(user_secrets.InvalidSecretError):
        user_secrets.check_purpose(f"workflow_headers:{WF_ID}:get:authorization")
