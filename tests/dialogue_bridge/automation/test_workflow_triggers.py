"""Workflow triggers, missed slots and agent steps (plan 50 R9).

Real schema on SQLite, the agents service as ``FakeAgentsService``. What is
pinned:

* Publish syncs ``workflow_triggers`` from the live spec's
  ``trigger.workflow`` (and drops it for another trigger, or with the
  workflow); it refuses — 422 ``publish_invalid`` at the node's
  ``workflow_id`` — a workflow after itself, after one the owner doesn't have,
  a loop of any length, and a source past the fan-out cap;
* a live run that ends fires the dependents whose ``on`` matches — once per
  source run (a second fire is a no-op), never for a test or a cancelled run,
  never another user's, never back into its own chain — each first leg
  carrying the source run as ``trigger_source``;
* ``missed: skip`` skips a slot later than the grace, ``once`` fires it;
  Publish syncs the policy;
* an ``agent`` step's agent is resolved for the owner only (another user's is
  missing → Publish refuses it), with the owner's tool choices and overrides.
"""
from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select

import engine.automation.schedule_fires as schedule_fires
from engine.automation.workflow_runs import manager as run_manager
from engine.automation.workflow_runs import live_stream as run_live_stream
from engine.automation.workflow_runs import watchdog as run_watchdog
from engine.automation.workflow_runs import transitions as run_transitions
from engine.automation.workflow_runs import upstream as run_upstream
import engine.automation.workflow_schedules as workflow_schedules
import engine.automation.workflow_triggers as workflow_triggers
from core.database import (
    AgentTable,
    UserTable,
    WorkflowRunEventTable,
    WorkflowRunTable,
    WorkflowScheduleTable,
    WorkflowTriggerTable,
)
from core.settings import settings
from engine.agents import model_availability
from engine.automation import workflow_agents
from engine.automation.workflow_runs.manager import workflow_run_manager

STREAM_PATH = "/workflows/runs/stream"


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _after(source: str, on: str = "succeeded", enabled: bool = True) -> dict[str, Any]:
    return {"id": "start", "kind": "trigger.workflow", "config": {"workflow_id": source, "on": on, "enabled": enabled}}


def _spec(start: dict[str, Any] | None = None, *extra: dict[str, Any]) -> dict[str, Any]:
    start = start or {"id": "start", "kind": "trigger.manual", "config": {}}
    nodes = [start, *extra, {"id": "done", "kind": "end", "config": {}}]
    edges = [{"id": f"e{i}", "source": a["id"], "target": b["id"]} for i, (a, b) in enumerate(zip(nodes, nodes[1:]))]
    return {"version": 1, "name": "Flow", "inputs": [], "nodes": nodes, "edges": edges}


def _body(workflow_id: str, spec: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "id": workflow_id, "name": f"Flow {workflow_id}", "description": "", "spec": spec, "draft": spec,
        "draft_rev": 0, "latest_version_no": 1, "live_version_no": 1,
        "created_at": "2026-12-01T10:00:00", "updated_at": "2026-12-01T10:00:00",
    }


def _sse(*events: dict[str, Any]) -> bytes:
    return "".join(f"data: {json.dumps(e)}\n\n" for e in events).encode("utf-8")


@pytest.fixture(autouse=True)
def _env(monkeypatch, session_factory):
    for module in (run_transitions, run_manager, run_upstream, run_live_stream, run_watchdog, workflow_schedules, workflow_triggers, schedule_fires):
        monkeypatch.setattr(module, "SessionLocal", session_factory)
    monkeypatch.setattr(settings.workflows, "persist_batch_size", 3)
    monkeypatch.setattr(settings.workflows, "persist_interval_ms", 10)


class Workflows:
    """The owner's workflows upstream: ``specs[id]`` is each one's live spec."""

    def __init__(self, agents_service, user_id: str) -> None:
        self.service = agents_service
        self.user_id = user_id
        self.specs: dict[str, dict[str, Any]] = {}
        self.bodies: list[dict[str, Any]] = []
        agents_service.on("POST", STREAM_PATH, self._stream)

    def add(self, workflow_id: str, spec: dict[str, Any] | None = None) -> None:
        self.specs[workflow_id] = spec or _spec()
        base = f"/workflows/{self.user_id}/{workflow_id}"
        reply = lambda _r, wid=workflow_id: httpx.Response(200, json=_body(wid, self.specs[wid]))  # noqa: E731
        self.service.on("GET", base, reply)
        self.service.on("POST", f"{base}/publish", reply)
        self.service.on("DELETE", base, httpx.Response(204))

    def _stream(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.bodies.append(body)
        events = [{"type": "RUN_STARTED", "threadId": "t", "runId": body["run_id"]},
                  {"type": "RUN_FINISHED", "threadId": "t", "runId": body["run_id"],
                   "result": {"status": "completed", "output": {"done": body["workflow_id"]}}}]
        return httpx.Response(200, content=_sse(*events), headers={"content-type": "text/event-stream"})


@pytest.fixture
def flows(agents_service, seeded_user):
    return Workflows(agents_service, seeded_user.id)


def _publish(client, user, workflow_id: str):
    return client.post(f"/v1/workflows/{user.id}/{workflow_id}/publish", json={"draftRev": 0})


async def _seed_triggers(session_factory, user_id: str, *edges: tuple[str, str, str]) -> None:
    async with session_factory() as db:
        for dependent, source, on in edges:
            db.add(WorkflowTriggerTable(workflow_id=dependent, user_id=user_id, node_id="start",
                                        source_workflow_id=source, on=on, enabled=True))
        await db.commit()


async def _triggers(session_factory) -> dict[str, tuple[str, str, bool]]:
    async with session_factory() as db:
        rows = (await db.execute(select(WorkflowTriggerTable))).scalars().all()
        return {r.workflow_id: (r.source_workflow_id, r.on, r.enabled) for r in rows}


async def _source_run(session_factory, user_id: str, workflow_id: str, *, mode: str = "live",
                      triggered_by: str | None = None, output: Any = None) -> str:
    """A run of ``workflow_id`` that is ``running`` and has finished its stream."""
    async with session_factory() as db:
        run = WorkflowRunTable(user_id=user_id, workflow_id=workflow_id, workflow_name="Flow", status="running",
                               inputs={}, thread_id=f"t-{workflow_id}", event_count=1, mode=mode,
                               version_no=1 if mode == "live" else None, triggered_by_run_id=triggered_by,
                               trigger_kind="workflow" if triggered_by else "manual")
        db.add(run)
        await db.flush()
        db.add(WorkflowRunEventTable(run_id=run.id, seq=1, type="RUN_FINISHED",
                                     payload={"type": "RUN_FINISHED", "result": {"output": output}}))
        await db.commit()
        return run.id


async def _end(run_id: str, new_status: str = "succeeded") -> None:
    """End a run the way a leg does, then wait for the fires and their legs."""
    await run_transitions._transition(run_id, expected=("running",), new_status=new_status)
    await _drain()


async def _drain() -> None:
    for _ in range(5):
        pending = [*workflow_triggers._PENDING, *workflow_run_manager._tasks.values()]
        if not pending:
            return
        await asyncio.wait_for(asyncio.gather(*pending, return_exceptions=True), timeout=10)


async def _runs_of(session_factory, workflow_id: str) -> list[WorkflowRunTable]:
    async with session_factory() as db:
        return list((await db.execute(
            select(WorkflowRunTable).where(WorkflowRunTable.workflow_id == workflow_id)
        )).scalars())


# ---------------------------------------------------------------------------
# Publish: sync and refusals
# ---------------------------------------------------------------------------
async def test_publish_syncs_the_trigger_and_delete_drops_it(client, flows, seeded_user, session_factory):
    flows.add("wf-a")
    flows.add("wf-b", _spec(_after("wf-a", on="either")))
    resp = await _publish(client, seeded_user, "wf-b")
    assert resp.status_code == 200, resp.text
    assert await _triggers(session_factory) == {"wf-b": ("wf-a", "either", True)}

    flows.specs["wf-b"] = _spec(_after("wf-a", enabled=False))
    assert (await _publish(client, seeded_user, "wf-b")).status_code == 200
    assert await _triggers(session_factory) == {"wf-b": ("wf-a", "succeeded", False)}

    flows.specs["wf-b"] = _spec()
    assert (await _publish(client, seeded_user, "wf-b")).status_code == 200
    assert await _triggers(session_factory) == {}

    flows.specs["wf-b"] = _spec(_after("wf-a"))
    await _publish(client, seeded_user, "wf-b")
    assert (await client.delete(f"/v1/workflows/{seeded_user.id}/wf-b")).status_code == 204
    assert await _triggers(session_factory) == {}


def _refusal(resp) -> str:
    assert resp.status_code == 422, resp.text
    detail = resp.json()["detail"]
    assert detail["code"] == "publish_invalid"
    [error] = detail["errors"]
    assert error["nodeId"] == "start" and error["path"] == "nodes[0].config.workflow_id"
    return error["message"]


async def test_publish_refuses_itself_an_unknown_source_and_loops(client, flows, agents_service, seeded_user,
                                                                  session_factory):
    flows.add("wf-a")
    flows.add("wf-c")
    flows.add("wf-b", _spec(_after("wf-b")))
    assert "itself" in _refusal(await _publish(client, seeded_user, "wf-b"))

    # Another user's workflow is a 404 upstream for this owner: unknown.
    agents_service.on("GET", f"/workflows/{seeded_user.id}/wf-theirs", httpx.Response(404, json={"detail": "x"}))
    flows.specs["wf-b"] = _spec(_after("wf-theirs"))
    assert "doesn't exist" in _refusal(await _publish(client, seeded_user, "wf-b"))

    # A → B → A, and a longer one: A after C, C after B, so B after A loops.
    await _seed_triggers(session_factory, seeded_user.id, ("wf-a", "wf-c", "succeeded"),
                         ("wf-c", "wf-b", "succeeded"))
    flows.specs["wf-b"] = _spec(_after("wf-a"))
    assert "loop" in _refusal(await _publish(client, seeded_user, "wf-b"))
    flows.specs["wf-b"] = _spec(_after("wf-c"))
    assert "loop" in _refusal(await _publish(client, seeded_user, "wf-b"))
    # Nothing was published and nothing synced.
    assert agents_service.called("POST", f"/workflows/{seeded_user.id}/wf-b/publish") == []
    assert "wf-b" not in await _triggers(session_factory)


def test_closes_cycle_follows_the_chain():
    edges = {"b": "a", "c": "b"}
    assert workflow_triggers.closes_cycle(edges, "a", "c") is True
    assert workflow_triggers.closes_cycle(edges, "d", "c") is False
    assert workflow_triggers.closes_cycle({"x": "y", "y": "x"}, "z", "x") is False  # a loop elsewhere ends


async def test_publish_caps_the_dependents_of_one_source(client, flows, seeded_user, session_factory):
    flows.add("wf-a")
    cap = settings.workflows.trigger_max_dependents
    await _seed_triggers(session_factory, seeded_user.id, *[(f"wf-d{i}", "wf-a", "either") for i in range(cap)])
    flows.add("wf-new", _spec(_after("wf-a")))
    assert "already starts" in _refusal(await _publish(client, seeded_user, "wf-new"))
    # A dependent re-publishing itself is not a new one.
    flows.add("wf-d0", _spec(_after("wf-a", on="failed")))
    assert (await _publish(client, seeded_user, "wf-d0")).status_code == 200


# ---------------------------------------------------------------------------
# Fire
# ---------------------------------------------------------------------------
async def test_a_finished_run_fires_matching_dependents_once(client, flows, seeded_user, session_factory):
    flows.add("wf-a")
    for dependent, on in (("wf-b", "succeeded"), ("wf-c", "failed"), ("wf-d", "either")):
        flows.add(dependent, _spec(_after("wf-a", on=on)))
        await _seed_triggers(session_factory, seeded_user.id, (dependent, "wf-a", on))

    source = await _source_run(session_factory, seeded_user.id, "wf-a", output={"total": 3})
    await _end(source, "succeeded")

    for dependent, fired in (("wf-b", True), ("wf-c", False), ("wf-d", True)):
        runs = await _runs_of(session_factory, dependent)
        assert len(runs) == (1 if fired else 0), dependent
        if fired:
            assert runs[0].trigger_kind == "workflow" and runs[0].triggered_by_run_id == source
            assert runs[0].status == "succeeded"
    legs = {b["workflow_id"]: b for b in flows.bodies}
    assert legs["wf-b"]["trigger_kind"] == "workflow"
    assert legs["wf-b"]["trigger_source"] == {"workflow_id": "wf-a", "run_id": source, "status": "succeeded",
                                              "output": {"total": 3}}

    # The same source run again: nothing new (the unique index).
    assert await workflow_triggers.fire_dependents(source) == 0
    assert len(await _runs_of(session_factory, "wf-b")) == 1


async def test_a_failed_run_fires_on_failure(client, flows, seeded_user, session_factory):
    flows.add("wf-a")
    flows.add("wf-c", _spec(_after("wf-a", on="failed")))
    await _seed_triggers(session_factory, seeded_user.id, ("wf-c", "wf-a", "failed"))
    source = await _source_run(session_factory, seeded_user.id, "wf-a")
    await _end(source, "failed")
    [run] = await _runs_of(session_factory, "wf-c")
    assert run.triggered_by_run_id == source
    assert flows.bodies[0]["trigger_source"]["status"] == "failed"
    assert flows.bodies[0]["trigger_source"]["output"] is None


async def test_test_and_cancelled_runs_never_fire(client, flows, seeded_user, session_factory):
    flows.add("wf-a")
    flows.add("wf-b", _spec(_after("wf-a", on="either")))
    await _seed_triggers(session_factory, seeded_user.id, ("wf-b", "wf-a", "either"))
    await _end(await _source_run(session_factory, seeded_user.id, "wf-a", mode="test"))
    await _end(await _source_run(session_factory, seeded_user.id, "wf-a"), "cancelled")
    assert await _runs_of(session_factory, "wf-b") == []


async def test_another_users_trigger_never_fires(client, flows, seeded_user, session_factory):
    async with session_factory() as db:
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.commit()
        other_id = other.id
    flows.add("wf-a")
    await _seed_triggers(session_factory, other_id, ("wf-theirs", "wf-a", "either"))
    await _end(await _source_run(session_factory, seeded_user.id, "wf-a"))
    assert await _runs_of(session_factory, "wf-theirs") == []
    assert flows.bodies == []


async def test_a_changed_or_gone_dependent_is_resynced_not_fired(client, flows, agents_service, seeded_user,
                                                                session_factory):
    flows.add("wf-a")
    flows.add("wf-b", _spec())  # its live trigger is manual now: the row is stale
    agents_service.on("GET", f"/workflows/{seeded_user.id}/wf-gone", httpx.Response(404, json={"detail": "x"}))
    await _seed_triggers(session_factory, seeded_user.id, ("wf-b", "wf-a", "either"),
                         ("wf-gone", "wf-a", "either"))
    await _end(await _source_run(session_factory, seeded_user.id, "wf-a"))
    assert await _runs_of(session_factory, "wf-b") == [] and flows.bodies == []
    assert await _triggers(session_factory) == {}


async def test_the_chain_guard_refuses_a_loop_that_slipped_past_publish(client, flows, seeded_user,
                                                                        session_factory):
    flows.add("wf-a", _spec(_after("wf-b")))
    flows.add("wf-b", _spec(_after("wf-a")))
    await _seed_triggers(session_factory, seeded_user.id, ("wf-a", "wf-b", "either"), ("wf-b", "wf-a", "either"))
    first = await _source_run(session_factory, seeded_user.id, "wf-b")
    async with session_factory() as db:
        (await db.get(WorkflowRunTable, first)).status = "succeeded"
        await db.commit()
    # wf-a's run was started by wf-b's: finishing it must not start wf-b again.
    second = await _source_run(session_factory, seeded_user.id, "wf-a", triggered_by=first)
    await _end(second)
    assert len(await _runs_of(session_factory, "wf-b")) == 1  # only the original


# ---------------------------------------------------------------------------
# Missed slots
# ---------------------------------------------------------------------------
async def _schedule(session_factory, user_id: str, workflow_id: str, missed: str, late: timedelta) -> None:
    async with session_factory() as db:
        db.add(WorkflowScheduleTable(
            workflow_id=workflow_id, user_id=user_id, node_id="start", schedule_kind="interval",
            schedule_spec={"interval_seconds": 3600}, inputs={}, status="active", run_count=0,
            next_run_at=_now() - late, missed=missed,
        ))
        await db.commit()


async def test_missed_skip_waits_for_the_next_slot_and_once_fires(seeded_user, session_factory):
    two_hours = timedelta(hours=2)
    await _schedule(session_factory, seeded_user.id, "wf-skip", "skip", two_hours)
    await _schedule(session_factory, seeded_user.id, "wf-once", "once", two_hours)
    await _schedule(session_factory, seeded_user.id, "wf-skip-on-time", "skip", timedelta(seconds=30))
    async with session_factory() as db:
        claims = await workflow_schedules.claim_due_workflow_schedules(db, 10)
    assert sorted(c.schedule_id for c in claims) == ["wf-once", "wf-skip-on-time"]
    async with session_factory() as db:
        skipped = await db.get(WorkflowScheduleTable, "wf-skip")
        assert skipped.last_run_status == "skipped" and skipped.run_count == 0
        assert skipped.next_run_at > _now() and skipped.status == "active"


async def test_publish_syncs_the_missed_policy(client, flows, seeded_user, session_factory):
    trigger = {"id": "start", "kind": "trigger.schedule", "config": {
        "schedule_kind": "interval", "schedule_spec": {"interval_seconds": 3600}, "missed": "skip"}}
    flows.add("wf-s", _spec(trigger))
    resp = await _publish(client, seeded_user, "wf-s")
    assert resp.status_code == 200 and resp.json()["schedule"]["missed"] == "skip"
    trigger["config"]["missed"] = "once"
    resp = await _publish(client, seeded_user, "wf-s")
    assert resp.json()["schedule"]["missed"] == "once"


# ---------------------------------------------------------------------------
# Agent steps
# ---------------------------------------------------------------------------
def _agent_node(agent_id: str) -> dict[str, Any]:
    return {"id": "ask", "kind": "agent", "config": {"agent_id": agent_id, "prompt": "Go"}}


async def test_agent_steps_resolve_for_the_owner_only(client, flows, seeded_user, seeded_agent, session_factory,
                                                      monkeypatch):
    async with session_factory() as db:
        other = UserTable(username="someone-else", oidc_subject="oid-someone-else", is_active=True)
        db.add(other)
        await db.flush()
        mine = AgentTable(slug="mine", name="Mine", description="", icon="bot", owner_user_id=seeded_user.id,
                          is_active=True)
        theirs = AgentTable(slug="theirs", name="Theirs", description="", icon="bot", owner_user_id=other.id,
                            is_active=True)
        db.add_all([mine, theirs])
        await db.commit()
        mine_id, theirs_id = mine.id, theirs.id

    async def slots(db, user_id, agent):
        return [{"slot": "main", "label": "Main", "default_spec": "anthropic:claude-x"}], (
            {"main": "openai:gpt-6"} if agent.slug == "mine" else {})

    monkeypatch.setattr(model_availability, "slots_with_overrides", slots)
    spec = _spec(None, _agent_node(mine_id), {**_agent_node(seeded_agent.id), "id": "ask2"},
                 {**_agent_node(theirs_id), "id": "ask3"})
    async with session_factory() as db:
        steps = await workflow_agents.resolve_agent_steps(db, seeded_user.id, spec)
    assert steps.missing == (theirs_id,), (steps.missing, mine_id, seeded_agent.id)
    assert set(steps.targets) == {mine_id, seeded_agent.id}
    assert steps.targets[mine_id]["kind"] == "custom" and steps.targets[mine_id]["slug"] == "mine"
    assert steps.targets[mine_id]["model_overrides"] == {"main": "openai:gpt-6"}
    assert set(steps.targets[mine_id]["tool_config"]) >= {"enabled", "disabled", "approvals"}
    assert steps.targets[seeded_agent.id]["kind"] == "platform"
    assert set(steps.providers) == {"anthropic", "openai"}

    # Publish refuses the agent the owner can't use, at its node.
    flows.add("wf-agents", spec)
    resp = await _publish(client, seeded_user, "wf-agents")
    assert resp.status_code == 422
    [error] = resp.json()["detail"]["errors"]
    assert error == {"nodeId": "ask3", "path": "nodes[3].config.agent_id",
                     "message": "This agent isn't available. Pick one of your agents.", "severity": "error"}


async def test_a_spec_without_agent_steps_resolves_nothing(session_factory, seeded_user, monkeypatch):
    async def boom(*_a, **_k):
        raise AssertionError("no slots call without an agent step")

    monkeypatch.setattr(model_availability, "slots_with_overrides", boom)
    async with session_factory() as db:
        steps = await workflow_agents.resolve_agent_steps(db, seeded_user.id, _spec())
    assert steps.targets == {} and steps.providers == []


async def test_every_leg_sends_the_resolved_agent_steps(client, flows, seeded_user, session_factory, monkeypatch):
    target = {"slug": "mine", "kind": "custom", "name": "Mine", "tool_config": {}, "model_overrides": {}}

    async def leg_inputs(user_id, workflow_id, version_no, run_id, *, snapshot_id=None):
        return run_upstream.LegInputs(agent_steps={"agent-1": target})

    monkeypatch.setattr(run_upstream, "leg_inputs", leg_inputs)
    flows.add("wf-a")
    resp = await client.post(f"/v1/workflows/{seeded_user.id}/wf-a/runs", json={"inputs": {}})
    assert resp.status_code in (200, 201, 202), resp.text
    await _drain()
    assert flows.bodies[0]["agent_steps"] == {"agent-1": target}
