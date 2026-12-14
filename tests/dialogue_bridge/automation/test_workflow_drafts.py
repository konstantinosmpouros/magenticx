"""Draft vs live (plan 50 §3.4) — the bridge's proxy routes.

Real schema on SQLite, the agents service as ``FakeAgentsService``. Pinned:

* ``PUT …/draft`` forwards ``{spec, draft_rev}`` as the **session's** user and
  answers camelCased (``draftRev``, ``updatedAt``, ``issues`` with
  ``severity``); the agents service's 409 ``stale_draft`` comes back as is;
* ``POST …/publish`` reads the draft, refuses a stale ``draftRev`` itself
  (same 409 body) before asking upstream, checks the draft's models, publishes
  and then — only then — syncs the schedule from the live spec; a 422
  ``publish_invalid`` is forwarded with every issue and syncs nothing;
* ``GET …/{id}`` carries ``draft, draftRev, liveVersionNo, latestVersionNo,
  unpublishedChanges, origin, status, notify``; the list carries the owner's
  unsaved agent drafts and every row's ``unpublishedChanges``, and another
  user's list is refused before anything goes upstream;
* ``PUT …/notify`` is validated both ways;
* another user's workflow is the upstream's 404; mutations need CSRF; each
  route sits on its rate-limit bucket (draft: builder; publish / notify:
  mutate); bounds are checked before anything goes upstream.
"""
from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

import core.security.rate_limit as rate_limit
import engine.automation.workflow_schedules as workflow_schedules
from core.auth.session import require_csrf_protection, require_current_user
from core.database import WorkflowScheduleTable
from core.settings import settings
from utils.validators import validate_userId

WF_ID = "wf-draft-1"
NEVER = {"mode": "never", "email": False}


def _spec(trigger_kind: str = "trigger.schedule") -> dict[str, Any]:
    config: dict[str, Any] = {}
    if trigger_kind == "trigger.schedule":
        config = {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": 3600}}
    return {
        "version": 1, "name": "Flow", "inputs": [],
        "nodes": [{"id": "start", "kind": trigger_kind, "config": config}, {"id": "done", "kind": "end", "config": {}}],
        "edges": [{"id": "e1", "source": "start", "target": "done"}],
    }


def _body(*, spec: dict[str, Any] | None, draft: dict[str, Any], draft_rev: int = 0,
          live: int | None = None, **over: Any) -> dict[str, Any]:
    body = {
        "id": WF_ID, "name": "Flow", "description": "", "spec": spec, "draft": draft, "draft_rev": draft_rev,
        "latest_version_no": live or 0, "live_version_no": live, "unpublished_changes": spec != draft,
        "origin": "user", "status": "active", "source_conversation_id": None, "notify": NEVER,
        "created_at": "2026-12-01T10:00:00", "updated_at": "2026-12-02T10:00:00",
    }
    body.update(over)
    return body


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory):
    monkeypatch.setattr(workflow_schedules, "SessionLocal", session_factory)


async def _schedule_row(session_factory) -> WorkflowScheduleTable | None:
    async with session_factory() as db:
        return await db.get(WorkflowScheduleTable, WF_ID)


# ---------------------------------------------------------------------------
# Draft
# ---------------------------------------------------------------------------
async def test_draft_save_is_proxied_as_the_session_user(client, agents_service, seeded_user):
    path = f"/workflows/{seeded_user.id}/{WF_ID}/draft"
    issues = [{"nodeId": "get", "path": "nodes[1].config.url", "message": "HTTP request: `url` looks like a placeholder.",
               "severity": "error"},
              {"nodeId": "post", "path": "nodes[2]", "message": "No approval before it.", "severity": "warning"}]
    agents_service.on("PUT", path, httpx.Response(200, json={
        "draft_rev": 5, "updated_at": "2026-12-02T10:00:00", "issues": issues,
    }))
    draft = {"version": 1, "name": "Half done", "nodes": []}  # a draft may be anything bounded
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft", json={"spec": draft, "draftRev": 4})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"draftRev": 5, "updatedAt": "2026-12-02T10:00:00Z", "issues": issues}
    [sent] = agents_service.called("PUT", path)
    assert json.loads(sent.content) == {"spec": draft, "draft_rev": 4}


async def test_a_stale_draft_is_a_409_with_the_current_revision(client, agents_service, seeded_user):
    detail = {"code": "stale_draft", "message": "This workflow was changed somewhere else. Reload to see the latest draft.",
              "draftRev": 9}
    agents_service.on("PUT", f"/workflows/{seeded_user.id}/{WF_ID}/draft", httpx.Response(409, json={"detail": detail}))
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft", json={"spec": _spec(), "draftRev": 3})
    assert resp.status_code == 409 and resp.json()["detail"] == detail


async def test_draft_bounds_are_checked_before_upstream(client, agents_service, seeded_user, monkeypatch):
    base = f"/v1/workflows/{seeded_user.id}/{WF_ID}/draft"
    assert (await client.put(base, json={"spec": _spec(), "draftRev": -1})).status_code == 422
    assert (await client.put(base, json={"spec": _spec()})).status_code == 422
    assert (await client.put(base, json={"spec": "nope", "draftRev": 0})).status_code == 422
    monkeypatch.setattr(settings.workflows, "max_spec_bytes", 64)
    assert (await client.put(base, json={"spec": _spec(), "draftRev": 0})).status_code == 422
    assert (await client.put(f"/v1/workflows/{seeded_user.id}/bad%20id/draft",
                             json={"spec": {}, "draftRev": 0})).status_code == 422
    assert not agents_service.calls


# ---------------------------------------------------------------------------
# Publish
# ---------------------------------------------------------------------------
async def test_publish_makes_the_draft_live_and_only_then_syncs_the_schedule(
    client, agents_service, seeded_user, session_factory
):
    base = f"/workflows/{seeded_user.id}/{WF_ID}"
    agents_service.on("GET", base, httpx.Response(200, json=_body(spec=None, draft=_spec(), draft_rev=2)))
    agents_service.on("POST", f"{base}/publish", httpx.Response(200, json=_body(
        spec=_spec(), draft=_spec(), draft_rev=2, live=1,
    )))
    assert await _schedule_row(session_factory) is None

    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 2})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["liveVersionNo"] == 1 and body["latestVersionNo"] == 1 and body["unpublishedChanges"] is False
    assert body["schedule"]["kind"] == "interval" and body["schedule"]["status"] == "active"
    assert body["lastRun"] is None
    [sent] = agents_service.called("POST", f"{base}/publish")
    assert json.loads(sent.content) == {"draft_rev": 2}
    assert (await _schedule_row(session_factory)).user_id == seeded_user.id


async def test_publish_refuses_a_stale_revision_before_upstream(client, agents_service, seeded_user):
    base = f"/workflows/{seeded_user.id}/{WF_ID}"
    agents_service.on("GET", base, httpx.Response(200, json=_body(spec=None, draft=_spec(), draft_rev=6)))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 5})
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "stale_draft" and resp.json()["detail"]["draftRev"] == 6
    assert not agents_service.called("POST", f"{base}/publish")


async def test_publish_issues_are_forwarded_and_nothing_is_scheduled(
    client, agents_service, seeded_user, session_factory
):
    base = f"/workflows/{seeded_user.id}/{WF_ID}"
    agents_service.on("GET", base, httpx.Response(200, json=_body(spec=None, draft=_spec(), draft_rev=0)))
    detail = {"code": "publish_invalid", "message": "Fix these issues before publishing.", "errors": [
        {"nodeId": "start", "path": "nodes[0]", "message": "The 'x' branch is not connected to a step.",
         "severity": "error"},
    ]}
    agents_service.on("POST", f"{base}/publish", httpx.Response(422, json={"detail": detail}))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 0})
    assert resp.status_code == 422 and resp.json()["detail"] == detail
    assert await _schedule_row(session_factory) is None


async def test_republishing_a_manual_start_drops_the_schedule(client, agents_service, seeded_user, session_factory):
    base = f"/workflows/{seeded_user.id}/{WF_ID}"
    agents_service.on("GET", base, httpx.Response(200, json=_body(spec=None, draft=_spec(), draft_rev=0)))
    agents_service.on("POST", f"{base}/publish", httpx.Response(200, json=_body(spec=_spec(), draft=_spec(), live=1)))
    await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 0})
    assert await _schedule_row(session_factory) is not None

    manual = _spec("trigger.manual")
    agents_service.on("GET", base, httpx.Response(200, json=_body(spec=_spec(), draft=manual, draft_rev=1, live=1)))
    agents_service.on("POST", f"{base}/publish", httpx.Response(200, json=_body(spec=manual, draft=manual, live=2)))
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/{WF_ID}/publish", json={"draftRev": 1})
    assert resp.status_code == 200 and resp.json()["schedule"] is None
    assert await _schedule_row(session_factory) is None


async def test_another_users_workflow_is_the_upstream_404(client, agents_service, seeded_user):
    base = f"/workflows/{seeded_user.id}/{WF_ID}"
    gone = httpx.Response(404, json={"detail": "Unknown workflow."})
    agents_service.on("GET", base, gone)
    agents_service.on("PUT", f"{base}/draft", gone)
    agents_service.on("PUT", f"{base}/notify", gone)
    v1 = f"/v1/workflows/{seeded_user.id}/{WF_ID}"
    assert (await client.get(v1)).status_code == 404
    assert (await client.put(f"{v1}/draft", json={"spec": {}, "draftRev": 0})).status_code == 404
    assert (await client.post(f"{v1}/publish", json={"draftRev": 0})).status_code == 404
    assert (await client.put(f"{v1}/notify", json=NEVER)).status_code == 404
    # Every upstream call named the session's own user as the owner.
    assert all(call.url.path.startswith(f"/workflows/{seeded_user.id}/") for call in agents_service.calls)


# ---------------------------------------------------------------------------
# GET, notify
# ---------------------------------------------------------------------------
async def test_get_carries_the_draft_and_live_pointers(client, agents_service, seeded_user):
    draft = _spec("trigger.manual")
    agents_service.on("GET", f"/workflows/{seeded_user.id}/{WF_ID}", httpx.Response(200, json=_body(
        spec=_spec(), draft=draft, draft_rev=7, live=3, latest_version_no=4, origin="template",
        notify={"mode": "needs_me", "email": True},
    )))
    body = (await client.get(f"/v1/workflows/{seeded_user.id}/{WF_ID}")).json()
    assert body["draft"] == draft and body["spec"] == _spec()
    assert (body["draftRev"], body["liveVersionNo"], body["latestVersionNo"]) == (7, 3, 4)
    assert body["unpublishedChanges"] is True and body["origin"] == "template" and body["status"] == "active"
    assert body["notify"] == {"mode": "needs_me", "email": True} and body["sourceConversationId"] is None


async def test_the_list_carries_agent_drafts_and_the_unpublished_flag(client, agents_service, seeded_user):
    agents_service.on("GET", f"/workflows/{seeded_user.id}", httpx.Response(200, json=[
        {**_body(spec=None, draft=_spec(), origin="agent", status="draft", source_conversation_id="c-9"),
         "id": "wf-agent-draft", "unpublished_changes": True},
        {**_body(spec=None, draft=_spec(), live=2), "id": "wf-edited", "unpublished_changes": True},
        {**_body(spec=None, draft=_spec(), live=1), "id": "wf-clean", "unpublished_changes": False},
    ]))
    listed = {w["id"]: w for w in (await client.get(f"/v1/workflows/{seeded_user.id}")).json()}
    assert set(listed) == {"wf-agent-draft", "wf-edited", "wf-clean"}
    draft = listed["wf-agent-draft"]
    assert (draft["origin"], draft["status"], draft["sourceConversationId"]) == ("agent", "draft", "c-9")
    assert draft["liveVersionNo"] is None and draft["unpublishedChanges"] is True
    assert listed["wf-edited"]["unpublishedChanges"] is True and listed["wf-clean"]["unpublishedChanges"] is False
    # Asked upstream as the session's own user, and only that.
    assert [call.url.path for call in agents_service.calls] == [f"/workflows/{seeded_user.id}"]


async def test_another_users_list_is_refused_before_upstream(app, client, agents_service, sso_login):
    app.dependency_overrides.pop(validate_userId, None)  # the suite stubs the path-user check
    assert (await sso_login("alice", email="alice@example.com")).status_code == 302
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    assert (await sso_login("bob", email="bob@example.com")).status_code == 302
    assert (await client.get(f"/v1/workflows/{alice}")).status_code == 403
    assert not agents_service.calls


async def test_notify_is_validated_both_ways(client, agents_service, seeded_user):
    path = f"/workflows/{seeded_user.id}/{WF_ID}/notify"
    choice = {"mode": "every_run", "email": True}
    agents_service.on("PUT", path, httpx.Response(200, json=choice))
    resp = await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/notify", json=choice)
    assert resp.status_code == 200 and resp.json() == choice
    assert json.loads(agents_service.called("PUT", path)[0].content) == choice

    for bad in ({"mode": "loud", "email": False}, {"mode": "never", "email": "yes"}, {**choice, "extra": 1}):
        assert (await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/notify", json=bad)).status_code == 422
    assert len(agents_service.called("PUT", path)) == 1

    agents_service.on("PUT", path, httpx.Response(200, json={"mode": "sometimes"}))
    assert (await client.put(f"/v1/workflows/{seeded_user.id}/{WF_ID}/notify", json=choice)).status_code == 502


async def test_validate_forwards_strict(client, app, agents_service, seeded_user):
    async def current_user():
        return seeded_user

    app.dependency_overrides[require_current_user] = current_user
    agents_service.on("POST", "/workflows/validate", httpx.Response(200, json={"ok": True, "errors": [
        {"nodeId": "post", "path": "nodes[2]", "message": "No approval before it.", "severity": "warning"},
    ]}))
    resp = await client.post("/v1/workflows/validate?strict=true", json={"spec": _spec()})
    assert resp.status_code == 200 and resp.json()["errors"][0]["severity"] == "warning"
    assert agents_service.called("POST", "/workflows/validate")[0].url.params["strict"] == "true"


# ---------------------------------------------------------------------------
# Guards
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(("method", "suffix", "body"), [
    ("PUT", "/draft", {"spec": {}, "draftRev": 0}),
    ("POST", "/publish", {"draftRev": 0}),
    ("PUT", "/notify", NEVER),
])
async def test_mutations_need_csrf(client, app, agents_service, seeded_user, method, suffix, body):
    app.dependency_overrides.pop(require_csrf_protection)
    resp = await client.request(method, f"/v1/workflows/{seeded_user.id}/{WF_ID}{suffix}", json=body)
    assert resp.status_code == 403
    assert not agents_service.calls


def test_each_route_sits_on_its_rate_limit_bucket(app):
    expected = {
        ("PUT", "/v1/workflows/{user_id}/{workflow_id}/draft"): rate_limit.workflow_builder_rate_limit,
        ("POST", "/v1/workflows/{user_id}/{workflow_id}/publish"): rate_limit.workflow_mutate_rate_limit,
        ("PUT", "/v1/workflows/{user_id}/{workflow_id}/notify"): rate_limit.workflow_mutate_rate_limit,
        ("POST", "/v1/workflows/{user_id}"): rate_limit.workflow_mutate_rate_limit,
        ("POST", "/v1/workflows/{user_id}/{workflow_id}/runs"): rate_limit.workflow_run_rate_limit,
    }
    found = {}
    for route in app.routes:
        for method in getattr(route, "methods", ()) or ():
            if (method, route.path) in expected:
                found[(method, route.path)] = [d.call for d in route.dependant.dependencies]
    assert set(found) == set(expected)
    for key, limiter in expected.items():
        assert limiter in found[key], key
        if key[0] != "GET":
            assert require_csrf_protection in found[key], key
    # The old "save = version" route is gone.
    assert not [r for r in app.routes if getattr(r, "path", "") == "/v1/workflows/{user_id}/{workflow_id}"
                and "PUT" in (getattr(r, "methods", ()) or ())]
