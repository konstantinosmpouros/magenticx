"""An agent's test of one step (``workflow-test``), on the bridge's own test runs.

The agents service is the suite's ``FakeAgentsService``. Pinned:

* the run is of the spec the agent sends, entered at the step and ended after
  it, fed by its examples and by the earlier tests it names and nothing else;
* the answer waits for the step: what it gave, or why it failed, also when the
  workflow would go on after the error;
* one that takes too long or asks for an approval is stopped and failed;
* an approval step is refused, and a refusal before the run leaves none behind.
"""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select

import engine.automation.workflow_builds as workflow_builds
import engine.automation.workflow_step_tests as step_tests
from core.database import ConversationTable, MessageTable, WorkflowRunTable
from core.settings import settings
from engine.automation.workflow_runs import manager as run_manager
from engine.automation.workflow_runs import transitions as run_transitions
from engine.automation.workflow_runs import upstream as run_upstream

WF = "wf-1"
SNAPSHOT_ID = "0d9f6f1e-4b8a-4c55-9a43-1f8e2d7c6b5a"
SPEC = {"name": "Ferries", "nodes": [
    {"id": "get", "kind": "fetch", "config": {"url": "https://api.acme.test"}},
    {"id": "ok", "kind": "approval", "config": {}},
], "edges": []}


def _gave(**value: Any) -> dict[str, Any]:
    return {"type": "CUSTOM", "name": "workflow.node_output", "workflow": {"nodeId": "get"},
            "value": {"output": None, "durationMs": 12, "error": None, **value}}


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory):
    for module in (run_transitions, run_manager, run_upstream):
        monkeypatch.setattr(module, "SessionLocal", session_factory)
    monkeypatch.setattr(settings.workflows, "persist_interval_ms", 10)


@pytest.fixture
def engine(agents_service, seeded_user):
    """The agents service's part of a test run; ``events`` are what the step sends."""
    agents_service.events, agents_service.sent, agents_service.hangs = [_gave(output={"price": 40})], {}, False
    agents_service.check_reply = httpx.Response(204)

    def snapshot(request: httpx.Request) -> httpx.Response:
        agents_service.sent["snapshot"] = json.loads(request.content)
        return httpx.Response(201, json={"id": SNAPSHOT_ID, "workflow_id": WF, "spec": SPEC, "spec_hash": "h" * 64,
                                         "created_at": "2027-01-02T10:00:00", "draft_rev": 1})

    def check(request: httpx.Request) -> httpx.Response:
        agents_service.sent["check"] = json.loads(request.content)
        return agents_service.check_reply

    async def frames(body: dict[str, Any]):
        for event in agents_service.events:
            yield f"data: {json.dumps(event)}\n\n".encode()
        if agents_service.hangs:
            await asyncio.sleep(30)
        yield f"data: {json.dumps({'type': 'RUN_FINISHED', 'threadId': body['thread_id'], 'runId': body['run_id']})}\n\n".encode()

    def stream(request: httpx.Request) -> httpx.Response:
        body = agents_service.sent["stream"] = json.loads(request.content)
        return httpx.Response(200, content=frames(body), headers={"content-type": "text/event-stream"})

    agents_service.on("POST", f"/workflows/{seeded_user.id}/{WF}/test-snapshots", snapshot)
    agents_service.on("POST", "/workflows/runs/check", check)
    agents_service.on("POST", "/workflows/runs/stream", stream)
    return agents_service


@pytest.fixture
async def try_step(client, engine, session_factory, seeded_user, seeded_agent, monkeypatch):
    """Ask for a test as the deep agent of a conversation whose answer is being written."""
    seeded_agent.type = "deep agent"

    async def agent_by_id(_agent_id):
        return seeded_agent

    monkeypatch.setattr(workflow_builds, "get_agent_by_id", agent_by_id)
    async with session_factory() as db:
        conversation = ConversationTable(user_id=seeded_user.id, agent_id=seeded_agent.id,
                                         agent_name=seeded_agent.name, title="Chat", is_private=False)
        db.add(conversation)
        await db.flush()
        run = MessageTable(conversation_id=conversation.id, sender="ai", content="", agent_id=seeded_agent.id,
                           streaming_status="running")
        db.add(run)
        await db.commit()
        where, run_id = conversation.id, run.id

    async def _try(expect: int = 200, **body: Any) -> dict[str, Any]:
        response = await client.post(
            f"/v1/internal/conversations/{where}/workflow-test",
            json={"user_id": seeded_user.id, "run_id": run_id, "workflow_id": WF, "spec": SPEC, "step_id": "get", **body},
            headers={settings.proxy.header_name: settings.proxy.internal_secret.get_secret_value()},
        )
        assert response.status_code == expect, response.text
        return response.json()
    return _try


async def _run(session_factory, user_id: str, **over: Any) -> WorkflowRunTable:
    now = datetime.now(UTC).replace(tzinfo=None)
    async with session_factory() as db:
        run = WorkflowRunTable(**{
            "user_id": user_id, "workflow_id": WF, "workflow_name": "Ferries", "status": "succeeded", "mode": "test",
            "trigger_kind": "manual", "inputs": {}, "thread_id": f"thread-{over}", "event_count": 0, "started_at": now,
            "created_at": now, "updated_at": now, **over})
        db.add(run)
        await db.commit()
        await db.refresh(run)
        return run


async def test_the_step_runs_on_what_the_agent_names(try_step, engine, session_factory, seeded_user):
    first = await _run(session_factory, seeded_user.id, thread_id="t-first")
    last = await _run(session_factory, seeded_user.id, thread_id="t-last", status="failed")
    live = await _run(session_factory, seeded_user.id, mode="live", version_no=1)
    other = await _run(session_factory, seeded_user.id, workflow_id="wf-2")
    out = await try_step(inputs={"from": "Piraeus"}, samples={"before": {"day": "Friday"}},
                         upstream_run_ids=[last.id, live.id, other.id, first.id, "nobody"])
    assert (out["status"], out["output"], out["error"], out["durationMs"]) == ("passed", {"price": 40}, None, 12)
    assert engine.sent["snapshot"]["spec"] == SPEC
    for sent in (engine.sent["check"], engine.sent["stream"]):
        assert (sent["mode"], sent["start_at"], sent["stop_at"]) == ("test", "get", "get")
        assert sent["inputs"] == {"from": "Piraeus"} and sent["samples"] == {"before": {"day": "Friday"}}
        assert sent["upstream_thread_ids"] == ["t-last", "t-first"]
        assert (sent["run_id"], sent["thread_id"]) == (out["runId"], out["threadId"])


async def test_nothing_named_sends_nothing_of_the_workflows_other_runs(try_step, engine, session_factory, seeded_user):
    await _run(session_factory, seeded_user.id)
    await try_step()
    assert engine.sent["stream"]["upstream_thread_ids"] == [] and engine.sent["stream"]["samples"] == {}


@pytest.mark.parametrize(("events", "error"), [
    ([_gave(error={"code": "http", "message": "The server answered 500."}, handled="continue")], "The server answered 500."),
    ([{"type": "RUN_ERROR", "message": "No model."}], "No model."),
])
async def test_a_step_that_fails_says_why(try_step, engine, events, error):
    engine.events = events
    out = await try_step()
    assert (out["status"], out["error"]) == ("failed", error) and out["runId"]


async def test_one_that_never_ends_is_stopped(try_step, engine, session_factory, monkeypatch):
    engine.hangs = True
    monkeypatch.setattr(step_tests, "MAX_SECONDS", 0.2)
    out = await try_step()
    assert out["status"] == "failed" and "did not finish" in out["error"]
    async with session_factory() as db:
        assert (await db.get(WorkflowRunTable, out["runId"])).status == "cancelled"


async def test_one_that_asks_for_an_approval_is_stopped(try_step, engine, session_factory):
    engine.events = [{"type": "CUSTOM", "name": run_manager.HITL_INTERRUPT, "value": {}}]
    out = await try_step()
    assert out["status"] == "failed" and "approval" in out["error"]
    async with session_factory() as db:
        assert (await db.get(WorkflowRunTable, out["runId"])).status == "cancelled"


async def test_what_cannot_run_is_refused_and_leaves_no_run(try_step, engine, session_factory):
    assert "approval" in (await try_step(422, step_id="ok"))["detail"]
    await try_step(422, step_id="../get")
    assert not engine.calls
    detail = {"code": "missing_upstream", "message": "Nothing to read yet.", "nodeIds": ["before"]}
    engine.check_reply = httpx.Response(409, json={"detail": detail})
    assert (await try_step(409))["detail"] == detail
    async with session_factory() as db:
        assert await db.scalar(select(func.count()).select_from(WorkflowRunTable)) == 0
