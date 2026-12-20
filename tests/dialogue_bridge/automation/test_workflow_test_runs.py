"""Test runs and pinned outputs (plan 50 §3.4, R7) — the bridge side.

Run against the real schema on SQLite, the agents service played by the
suite's ``FakeAgentsService``. What is pinned:

* a test run snapshots the draft (with the snapshots still referenced as
  ``keep_ids``), dry-runs the exact request, then streams it as
  ``mode: test`` on the snapshot — no published version needed, ``versionNo``
  null, never the workflow's ``lastRun``;
* Execute step / from a step sends the newest finished runs' threads; Run
  from here sends the forked run's thread and spec instead;
* the engine's refusals (``missing_upstream``, ``upstream_changed``,
  ``draft_invalid``) are the request's answer and leave no run behind; a fork
  of an unfinished / someone else's run is refused before any upstream call;
* test runs have their own one-in-flight slot (a live run still starts), the
  per-user active cap counts both, and pruning is per mode;
* pins: proxied with the session's owner id, 64 KiB cap checked before the
  upstream, engine refusals forwarded, CSRF on mutations, the right buckets;
* runs expose ``mode`` / ``testSnapshotId`` / ``startAt`` / ``stopAt`` /
  ``forkedFromRunId`` and filter on ``?mode=``.
"""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

import httpx
import pytest
from engine.automation.workflow_runs import live_stream as run_live_stream
from engine.automation.workflow_runs import manager as run_manager
from engine.automation.workflow_runs import transitions as run_transitions
from engine.automation.workflow_runs import upstream as run_upstream
from engine.automation.workflow_runs import watchdog as run_watchdog
from engine.automation.workflow_runs.manager import workflow_run_manager
from sqlalchemy import func, select

from core.auth.session import require_csrf_protection
from core.database import UserTable, WorkflowRunTable
from core.security import rate_limit
from core.settings import settings

WF_ID = "wf-1"
SNAPSHOT_ID = "0d9f6f1e-4b8a-4c55-9a43-1f8e2d7c6b5a"
DRAFT = {"name": "Draft flow", "nodes": [], "edges": []}


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _sse(*events: dict[str, Any]) -> bytes:
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events).encode("utf-8")


def _workflow_body(**over: Any) -> dict[str, Any]:
    body = {
        "id": WF_ID, "name": "My flow", "description": "d", "spec": {"nodes": []},
        "latest_version_no": 3, "live_version_no": 3, "draft_rev": 1, "draft": DRAFT,
        "created_at": "2026-11-01T10:00:00", "updated_at": "2026-11-02T10:00:00",
    }
    body.update(over)
    return body


@pytest.fixture(autouse=True)
def _wf_env(monkeypatch, session_factory):
    """The module's own sessions on the test DB; small, fast batches."""
    for run_module in (run_transitions, run_manager, run_upstream, run_live_stream, run_watchdog):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)
    cfg = settings.workflows
    monkeypatch.setattr(cfg, "persist_batch_size", 3)
    monkeypatch.setattr(cfg, "persist_interval_ms", 10)
    monkeypatch.setattr(settings.redis, "read_block_ms", 50)


@pytest.fixture
def upstream(agents_service, seeded_user):
    """Snapshot create, the dry-run check, the workflow GET and the run stream,
    each recording the body it got."""
    uid = seeded_user.id
    agents_service.snapshot_bodies = []
    agents_service.check_bodies = []
    agents_service.stream_bodies = []
    agents_service.check_reply = httpx.Response(204)

    def snapshot(request: httpx.Request) -> httpx.Response:
        agents_service.snapshot_bodies.append(json.loads(request.content))
        return httpx.Response(201, json={
            "id": SNAPSHOT_ID, "workflow_id": WF_ID, "spec": DRAFT, "spec_hash": "h" * 64,
            "created_at": "2026-12-14T10:00:00", "draft_rev": 1,
        })

    def check(request: httpx.Request) -> httpx.Response:
        agents_service.check_bodies.append(json.loads(request.content))
        return agents_service.check_reply

    def stream(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        agents_service.stream_bodies.append(body)
        events = [
            {"type": "RUN_STARTED", "threadId": body["thread_id"], "runId": body["run_id"]},
            {"type": "RUN_FINISHED", "threadId": body["thread_id"], "runId": body["run_id"]},
        ]
        return httpx.Response(200, content=_sse(*events), headers={"content-type": "text/event-stream"})

    agents_service.on("POST", f"/workflows/{uid}/{WF_ID}/test-snapshots", snapshot)
    agents_service.on("POST", "/workflows/runs/check", check)
    agents_service.on("POST", "/workflows/runs/stream", stream)
    agents_service.on("GET", f"/workflows/{uid}/{WF_ID}", httpx.Response(200, json=_workflow_body()))
    return agents_service


async def _settle(run_id: str) -> None:
    task = workflow_run_manager._tasks.get(run_id)
    if task is not None:
        await asyncio.wait_for(asyncio.shield(task), timeout=10)


async def _test_run(client, uid: str, body: dict[str, Any] | None = None) -> httpx.Response:
    return await client.post(f"/v1/workflows/{uid}/{WF_ID}/test-runs", json=body or {"inputs": {}})


async def _started(client, uid: str, body: dict[str, Any] | None = None) -> str:
    resp = await _test_run(client, uid, body)
    assert resp.status_code == 202, resp.text
    run_id = resp.json()["runId"]
    await _settle(run_id)
    return run_id


async def _add_run(session_factory, user_id: str, *, mode: str = "live", status: str = "succeeded",
                   version_no: int | None = 3, snapshot_id: str | None = None,
                   created_at: datetime | None = None, workflow_id: str = WF_ID) -> WorkflowRunTable:
    created = created_at or _now()
    async with session_factory() as db:
        run = WorkflowRunTable(
            user_id=user_id, workflow_id=workflow_id, workflow_name="My flow", status=status, mode=mode,
            version_no=version_no if mode == "live" else None, test_snapshot_id=snapshot_id,
            trigger_kind="manual", inputs={}, thread_id=f"thread-{uuid4()}", event_count=0,
            started_at=created, created_at=created, updated_at=created,
        )
        db.add(run)
        await db.commit()
        await db.refresh(run)
        return run


async def _count(session_factory, **where: Any) -> int:
    async with session_factory() as db:
        query = select(func.count()).select_from(WorkflowRunTable)
        for key, value in where.items():
            query = query.where(getattr(WorkflowRunTable, key) == value)
        return (await db.execute(query)).scalar_one()


# ---------------------------------------------------------------------------
# Starting a test run
# ---------------------------------------------------------------------------
async def test_a_test_run_runs_a_snapshot_of_the_draft(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    # Plan 50: a draft-only workflow can be tested; nothing reads the live version.
    upstream.on("GET", f"/workflows/{uid}/{WF_ID}",
                httpx.Response(200, json=_workflow_body(spec=None, live_version_no=None, latest_version_no=0)))
    run_id = await _started(client, uid, {"inputs": {"topic": "x"}})

    assert upstream.snapshot_bodies == [{"keep_ids": []}]
    check = upstream.check_bodies[0]
    leg = upstream.stream_bodies[0]
    for body in (check, leg):
        assert body["run_id"] == run_id
        assert body["mode"] == "test"
        assert body["snapshot_id"] == SNAPSHOT_ID
        assert body["version_no"] is None
        assert body["trigger_kind"] == "manual"
        assert body["inputs"] == {"topic": "x"}
        assert body["start_at"] is None and body["stop_at"] is None
        assert "fork_from_thread_id" not in body and "upstream_thread_ids" not in body
    assert check["thread_id"] == leg["thread_id"]

    detail = (await client.get(f"/v1/workflow-runs/{uid}/{run_id}")).json()
    run = detail["run"]
    assert run["status"] == "succeeded"
    assert run["mode"] == "test"
    assert run["testSnapshotId"] == SNAPSHOT_ID
    assert run["versionNo"] is None
    assert run["workflowName"] == "Draft flow"
    assert (run["startAt"], run["stopAt"], run["forkedFromRunId"]) == (None, None, None)

    # A test run is never the workflow's lastRun.
    got = await client.get(f"/v1/workflows/{uid}/{WF_ID}")
    assert got.status_code == 200 and got.json()["lastRun"] is None

    # The snapshot the run ran is now one the next test must keep.
    await _started(client, uid)
    assert upstream.snapshot_bodies[1] == {"keep_ids": [SNAPSHOT_ID]}


async def test_execute_step_sends_the_newest_finished_runs(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    old = await _add_run(session_factory, uid, created_at=_now() - timedelta(hours=2))
    new = await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID,
                         created_at=_now() - timedelta(hours=1), status="failed")
    await _add_run(session_factory, uid, status="waiting")  # not finished: never a source
    await _add_run(session_factory, uid, workflow_id="wf-other")  # another workflow

    run_id = await _started(client, uid, {"inputs": {}, "startAt": "call", "stopAt": "call"})

    for body in (upstream.check_bodies[0], upstream.stream_bodies[0]):
        assert body["start_at"] == "call" and body["stop_at"] == "call"
        assert body["upstream_thread_ids"] == [new.thread_id, old.thread_id]
        assert "fork_from_thread_id" not in body
    run = (await client.get(f"/v1/workflow-runs/{uid}/{run_id}")).json()["run"]
    assert (run["startAt"], run["stopAt"]) == ("call", "call")


async def test_missing_upstream_is_the_answer_and_leaves_no_run(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    refusal = {"code": "missing_upstream", "nodeIds": ["fetch"], "errors": [],
               "message": "'Fetch' has no output to use yet. Run it first (or pin its output), then try again."}
    upstream.check_reply = httpx.Response(409, json={"detail": refusal})

    resp = await _test_run(client, uid, {"inputs": {}, "startAt": "call", "stopAt": "call"})
    assert resp.status_code == 409
    assert resp.json()["detail"] == refusal
    assert await _count(session_factory) == 0
    assert not upstream.stream_bodies


async def test_draft_invalid_is_forwarded(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    invalid = {"code": "draft_invalid", "message": "Fix these issues before a test run.",
               "errors": [{"nodeId": "call", "path": "config.url", "message": "Required.", "severity": "error"}]}
    upstream.on("POST", f"/workflows/{uid}/{WF_ID}/test-snapshots", httpx.Response(422, json={"detail": invalid}))
    resp = await _test_run(client, uid)
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "draft_invalid"
    assert await _count(session_factory) == 0
    assert not upstream.check_bodies


# ---------------------------------------------------------------------------
# Run from here
# ---------------------------------------------------------------------------
async def test_run_from_here_forks_a_finished_run(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    live = await _add_run(session_factory, uid)
    test = await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID, status="cancelled")

    run_id = await _started(client, uid, {"inputs": {}, "startAt": "write", "forkFromRunId": live.id})
    for body in (upstream.check_bodies[0], upstream.stream_bodies[0]):
        assert body["fork_from_thread_id"] == live.thread_id
        assert body["fork_from_version_no"] == 3
        assert "fork_from_snapshot_id" not in body and "upstream_thread_ids" not in body
        assert body["start_at"] == "write"
    run = (await client.get(f"/v1/workflow-runs/{uid}/{run_id}")).json()["run"]
    assert run["forkedFromRunId"] == live.id
    assert "threadId" not in run  # the thread itself is never exposed

    await _started(client, uid, {"inputs": {}, "startAt": "write", "forkFromRunId": test.id})
    body = upstream.check_bodies[1]
    assert body["fork_from_thread_id"] == test.thread_id
    assert body["fork_from_snapshot_id"] == SNAPSHOT_ID
    assert "fork_from_version_no" not in body


async def test_changed_upstream_is_refused_with_the_engines_code(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    source = await _add_run(session_factory, uid)
    refusal = {"code": "upstream_changed", "nodeIds": ["fetch"], "errors": [],
               "message": "Steps before this one changed since that run (Fetch), so it can't continue from there. "
                          "Use Execute step, or run the whole test again."}
    upstream.check_reply = httpx.Response(409, json={"detail": refusal})
    resp = await _test_run(client, uid, {"inputs": {}, "startAt": "write", "forkFromRunId": source.id})
    assert resp.status_code == 409 and resp.json()["detail"] == refusal
    assert await _count(session_factory, mode="test") == 0


async def test_a_fork_needs_a_finished_run_of_this_workflow(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    running = await _add_run(session_factory, uid, status="running")
    elsewhere = await _add_run(session_factory, uid, workflow_id="wf-other")
    async with session_factory() as db:
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.commit()
        other_id = other.id
    theirs = await _add_run(session_factory, other_id)

    resp = await _test_run(client, uid, {"inputs": {}, "startAt": "write", "forkFromRunId": running.id})
    assert resp.status_code == 409 and resp.json()["detail"]["code"] == "run_not_finished"
    for run in (elsewhere, theirs):
        resp = await _test_run(client, uid, {"inputs": {}, "startAt": "write", "forkFromRunId": run.id})
        assert resp.status_code == 404
    # Run from here names the step it starts at.
    resp = await _test_run(client, uid, {"inputs": {}, "forkFromRunId": running.id})
    assert resp.status_code == 422
    assert not upstream.snapshot_bodies and not upstream.check_bodies


async def test_body_is_validated(client, upstream, seeded_user):
    uid = seeded_user.id
    for body in (
        {"inputs": {}, "startAt": "1bad"},
        {"inputs": {}, "forkFromRunId": "not-a-uuid", "startAt": "a"},
        {"inputs": {}, "versionNo": 3},
    ):
        assert (await _test_run(client, uid, body)).status_code == 422, body
    assert not upstream.calls


# ---------------------------------------------------------------------------
# Caps and slots
# ---------------------------------------------------------------------------
async def test_test_runs_have_their_own_slot(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID, status="waiting")
    resp = await _test_run(client, uid)
    assert resp.status_code == 409
    assert resp.json()["detail"]["code"] == "test_run_in_progress"
    assert not upstream.snapshot_bodies

    # A test in flight never blocks a live run (schedules included)...
    live = await client.post(f"/v1/workflows/{uid}/{WF_ID}/runs", json={"inputs": {}})
    assert live.status_code == 202, live.text
    await _settle(live.json()["runId"])
    live_body = upstream.stream_bodies[-1]
    assert "mode" not in live_body and "snapshot_id" not in live_body and live_body["version_no"] == 3


async def test_a_live_run_never_blocks_a_test(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    await _add_run(session_factory, uid, status="waiting")
    await _started(client, uid)
    assert await _count(session_factory, mode="test") == 1


async def test_the_active_cap_counts_test_runs(client, upstream, seeded_user, session_factory, monkeypatch):
    uid = seeded_user.id
    monkeypatch.setattr(settings.workflows, "max_active_runs_per_user", 1)
    await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID, status="running",
                   workflow_id="wf-other")
    assert (await _test_run(client, uid)).status_code == 429
    assert (await client.post(f"/v1/workflows/{uid}/{WF_ID}/runs", json={"inputs": {}})).status_code == 429


async def test_test_runs_are_pruned_apart_from_live_ones(client, upstream, seeded_user, session_factory,
                                                         monkeypatch):
    uid = seeded_user.id
    monkeypatch.setattr(settings.workflows, "max_runs_per_workflow", 2)
    base = _now() - timedelta(days=1)
    for i in range(2):
        await _add_run(session_factory, uid, created_at=base + timedelta(minutes=i))
    for i in range(3):
        await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID,
                       created_at=base + timedelta(minutes=10 + i))
    await _started(client, uid)
    assert await _count(session_factory, mode="live") == 2
    assert await _count(session_factory, mode="test") == 2


async def test_the_live_run_route_stays_live_only(client, upstream, seeded_user):
    uid = seeded_user.id
    upstream.on("GET", f"/workflows/{uid}/{WF_ID}",
                httpx.Response(200, json=_workflow_body(spec=None, live_version_no=None, latest_version_no=0)))
    resp = await client.post(f"/v1/workflows/{uid}/{WF_ID}/runs", json={"inputs": {}})
    assert resp.status_code == 409 and resp.json()["detail"]["code"] == "not_live"
    assert not upstream.snapshot_bodies


# ---------------------------------------------------------------------------
# Runs expose their mode
# ---------------------------------------------------------------------------
async def test_run_list_exposes_and_filters_mode(client, upstream, seeded_user, session_factory):
    uid = seeded_user.id
    live = await _add_run(session_factory, uid, created_at=_now() - timedelta(minutes=5))
    test = await _add_run(session_factory, uid, mode="test", snapshot_id=SNAPSHOT_ID)

    items = (await client.get(f"/v1/workflows/{uid}/{WF_ID}/runs")).json()["items"]
    assert [(r["id"], r["mode"]) for r in items] == [(test.id, "test"), (live.id, "live")]
    assert items[0]["testSnapshotId"] == SNAPSHOT_ID and items[1]["testSnapshotId"] is None
    only_test = (await client.get(f"/v1/workflows/{uid}/{WF_ID}/runs?mode=test")).json()["items"]
    assert [r["id"] for r in only_test] == [test.id]
    only_live = (await client.get(f"/v1/workflows/{uid}/{WF_ID}/runs?mode=live")).json()["items"]
    assert [r["id"] for r in only_live] == [live.id]
    assert (await client.get(f"/v1/workflows/{uid}/{WF_ID}/runs?mode=other")).status_code == 422

    # lastRun is the newest *live* run.
    got = (await client.get(f"/v1/workflows/{uid}/{WF_ID}")).json()
    assert got["lastRun"]["id"] == live.id


async def test_test_snapshot_is_proxied(client, agents_service, seeded_user):
    uid = seeded_user.id
    agents_service.on("GET", f"/workflows/{uid}/{WF_ID}/test-snapshots/{SNAPSHOT_ID}", httpx.Response(200, json={
        "id": SNAPSHOT_ID, "workflow_id": WF_ID, "spec": DRAFT, "spec_hash": "h" * 64,
        "created_at": "2026-12-14T10:00:00",
    }))
    resp = await client.get(f"/v1/workflows/{uid}/{WF_ID}/test-snapshots/{SNAPSHOT_ID}")
    assert resp.status_code == 200
    assert resp.json() == {"id": SNAPSHOT_ID, "workflowId": WF_ID, "spec": DRAFT, "specHash": "h" * 64,
                           "createdAt": "2026-12-14T10:00:00Z"}
    assert (await client.get(f"/v1/workflows/{uid}/{WF_ID}/test-snapshots/nope")).status_code == 422


# ---------------------------------------------------------------------------
# Pins
# ---------------------------------------------------------------------------
def _pin(node_id: str = "call", output: Any = None) -> dict[str, Any]:
    return {"node_id": node_id, "output": output if output is not None else {"ok": True},
            "source_run_id": None, "updated_at": "2026-12-14T10:00:00"}


async def test_pins_are_proxied_for_the_session_owner(client, agents_service, seeded_user):
    uid = seeded_user.id
    base = f"/workflows/{uid}/{WF_ID}/pins"
    put_bodies: list[dict[str, Any]] = []

    def put(request: httpx.Request) -> httpx.Response:
        put_bodies.append(json.loads(request.content))
        return httpx.Response(200, json=_pin(output=put_bodies[-1]["output"]))

    agents_service.on("GET", base, httpx.Response(200, json={"items": [_pin()]}))
    agents_service.on("GET", f"{base}/call", httpx.Response(200, json=_pin()))
    agents_service.on("PUT", f"{base}/call", put)
    agents_service.on("DELETE", f"{base}/call", httpx.Response(204))

    listed = await client.get(f"/v1/workflows/{uid}/{WF_ID}/pins")
    assert listed.status_code == 200
    assert listed.json() == {"items": [{"nodeId": "call", "output": {"ok": True}, "sourceRunId": None,
                                        "updatedAt": "2026-12-14T10:00:00Z"}]}
    assert (await client.get(f"/v1/workflows/{uid}/{WF_ID}/pins/call")).json()["nodeId"] == "call"

    run_id = str(uuid4())
    resp = await client.put(f"/v1/workflows/{uid}/{WF_ID}/pins/call",
                            json={"output": [1, "two", None], "sourceRunId": run_id})
    assert resp.status_code == 200 and resp.json()["output"] == [1, "two", None]
    assert put_bodies == [{"output": [1, "two", None], "source_run_id": run_id}]

    # A null output is a real pin value, not a missing one.
    assert (await client.put(f"/v1/workflows/{uid}/{WF_ID}/pins/call", json={"output": None})).status_code == 200
    assert put_bodies[-1] == {"output": None, "source_run_id": None}

    assert (await client.delete(f"/v1/workflows/{uid}/{WF_ID}/pins/call")).status_code == 204


async def test_pin_size_and_shape_are_checked_before_the_upstream(client, agents_service, seeded_user):
    uid = seeded_user.id
    url = f"/v1/workflows/{uid}/{WF_ID}/pins/call"
    assert (await client.put(url, json={"output": "x" * (64 * 1024)})).status_code == 422
    assert (await client.put(url, json={})).status_code == 422  # output is required
    assert (await client.put(url, json={"output": 1, "extra": 2})).status_code == 422
    assert (await client.put(url, json={"output": 1, "sourceRunId": "nope"})).status_code == 422
    assert (await client.put(f"/v1/workflows/{uid}/{WF_ID}/pins/9bad", json={"output": 1})).status_code == 422
    assert not agents_service.calls
    # Just under the cap is fine (the quotes count).
    agents_service.on("PUT", f"/workflows/{uid}/{WF_ID}/pins/call", httpx.Response(200, json=_pin()))
    assert (await client.put(url, json={"output": "x" * (64 * 1024 - 2)})).status_code == 200


async def test_pin_refusals_and_not_found_are_forwarded(client, agents_service, seeded_user):
    uid = seeded_user.id
    base = f"/workflows/{uid}/{WF_ID}/pins"
    refusal = {"code": "pin_unsupported", "message": "This step picks a path, so its output can't be pinned."}
    agents_service.on("PUT", f"{base}/route", httpx.Response(422, json={"detail": refusal}))
    agents_service.on("GET", f"{base}/call", httpx.Response(404, json={"detail": "This step has no pinned output."}))
    agents_service.on("GET", base, httpx.Response(404, json={"detail": "Workflow not found."}))

    resp = await client.put(f"/v1/workflows/{uid}/{WF_ID}/pins/route", json={"output": 1})
    assert resp.status_code == 422 and resp.json()["detail"] == refusal
    assert (await client.get(f"/v1/workflows/{uid}/{WF_ID}/pins/call")).status_code == 404
    # Someone else's (or a missing) workflow is the upstream's 404.
    assert (await client.get(f"/v1/workflows/{uid}/{WF_ID}/pins")).status_code == 404


@pytest.mark.parametrize(("method", "suffix", "body"), [
    ("POST", "/test-runs", {"inputs": {}}),
    ("PUT", "/pins/call", {"output": 1}),
    ("DELETE", "/pins/call", None),
])
async def test_mutations_need_csrf(client, app, agents_service, seeded_user, method, suffix, body):
    app.dependency_overrides.pop(require_csrf_protection)
    resp = await client.request(method, f"/v1/workflows/{seeded_user.id}/{WF_ID}{suffix}", json=body)
    assert resp.status_code == 403
    assert not agents_service.calls


def test_each_route_sits_on_its_rate_limit_bucket(app):
    expected = {
        ("POST", "/v1/workflows/{user_id}/{workflow_id}/test-runs"): rate_limit.workflow_run_rate_limit,
        ("GET", "/v1/workflows/{user_id}/{workflow_id}/test-snapshots/{snapshot_id}"):
            rate_limit.workflow_read_rate_limit,
        ("GET", "/v1/workflows/{user_id}/{workflow_id}/pins"): rate_limit.workflow_read_rate_limit,
        ("GET", "/v1/workflows/{user_id}/{workflow_id}/pins/{node_id}"): rate_limit.workflow_read_rate_limit,
        ("PUT", "/v1/workflows/{user_id}/{workflow_id}/pins/{node_id}"): rate_limit.workflow_mutate_rate_limit,
        ("DELETE", "/v1/workflows/{user_id}/{workflow_id}/pins/{node_id}"): rate_limit.workflow_mutate_rate_limit,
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
