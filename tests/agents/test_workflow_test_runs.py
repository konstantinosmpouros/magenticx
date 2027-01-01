"""Workflow test runs and pinned outputs (agents service, plan 50 §3.4, phase R7).

Pinned here:

* pins are honoured **only** in a test run: the step is not run, its bracket
  says ``pinned: true`` and carries the pin; a live run given the same pins
  runs the step; a branching kind never takes one;
* a test run never saves kept variables (a live run does);
* ``start_at`` / ``stop_at`` enter and leave the graph at a step;
* Execute step takes upstream data from pins, else the newest run where the
  step ran; a step it names with neither is refused (409
  ``missing_upstream`` naming it) before anything runs;
* Run from here forks a finished run at the checkpoint before the step and
  continues on the draft snapshot (the upstream steps are not run again);
  a changed upstream step is refused (409 ``upstream_changed``); a step the
  run never reached is refused (``step_not_reached``);
* the request model keeps test-only fields out of live runs; the compile
  cache keeps snapshots and versions apart;
* the routes: snapshot the draft (422 ``draft_invalid``), the pins CRUD with
  its size cap and step checks, owner 404, internal only;
* the store's SQL against real Postgres when ``WORKFLOW_STORE_TEST_DSN`` (or
  ``CONVERSATION_FILES_TEST_DSN``) is set: snapshots immutable, owner-guarded
  and pruned after 14 days unless kept; pins owner-scoped; purge counts.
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
from types import SimpleNamespace

import pytest
import pytest_asyncio
from langgraph.checkpoint.memory import InMemorySaver

try:
    import psycopg
    from psycopg import conninfo, sql
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool
except ImportError:  # the in-memory half runs without a driver
    psycopg = None

DSN = os.environ.get("WORKFLOW_STORE_TEST_DSN") or os.environ.get("CONVERSATION_FILES_TEST_DSN")
NOW = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)
NEVER = {"mode": "never", "email": False}
CALL = {"url": "https://api.example/x"}


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        spec=importlib.import_module("harness.workflows.spec"),
        validator=importlib.import_module("harness.workflows.validator"),
        compiler=importlib.import_module("harness.workflows.compiler"),
        runner=importlib.import_module("harness.workflows.runner"),
        base=importlib.import_module("harness.workflows.nodes.base"),
        fetch=importlib.import_module("harness.workflows.nodes.fetch"),
        testrun=importlib.import_module("harness.workflows.testrun"),
        snapshots=importlib.import_module("harness.workflows.snapshots"),
        store=importlib.import_module("harness.workflows.store"),
        utils=importlib.import_module("utils.workflows"),
        schema=importlib.import_module("schema.workflows"),
        checkpointer_store=importlib.import_module("harness.checkpointer.store"),
    )


# -- specs and helpers -----------------------------------------------------------------


def _node(node_id: str, kind: str, config: dict | None = None, **settings) -> dict:
    node = {"id": node_id, "kind": kind, "config": config or {}}
    if settings:
        node["settings"] = settings
    return node


def _edge(source: str, target: str, branch: str | None = None) -> dict:
    edge = {"id": f"{source}-{target}-{branch or ''}", "source": source, "target": target}
    if branch:
        edge["branch"] = branch
    return edge


def _flow(*, after_config: dict | None = None, call_config: dict | None = None) -> dict:
    """start → call (fetch) → after (set ``seen`` from call) → done (keeps ``seen``)."""
    return {
        "version": 1, "name": "test runs", "inputs": [{"name": "who", "type": "string", "default": "ann"}],
        "nodes": [
            _node("start", "trigger.manual"),
            _node("call", "fetch", call_config or CALL),
            _node("after", "set", after_config or {"values": {"seen": "{{nodes.call.output.try}}"}}),
            _node("done", "end", {"keep": ["seen"]}),
        ],
        "edges": [_edge("start", "call"), _edge("call", "after"), _edge("after", "done")],
    }


def _normalized(wf, raw: dict) -> dict:
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is not None, [i.as_dict() for i in issues]
    return spec.model_dump(mode="json")


def _fake_exchange(wf, monkeypatch) -> list[int]:
    """``call``'s HTTP work, faked: each try answers ``{try: n}``; returns the tries."""
    tries: list[int] = []

    async def exchange(self, cfg, timeout_seconds):
        tries.append(len(tries) + 1)
        return wf.base.NodeResult(output={"status": 200, "ok": True, "try": len(tries)})

    monkeypatch.setattr(wf.fetch.FetchNode, "_exchange", exchange)
    return tries


def _parse(frames: list[bytes]) -> list[dict]:
    events = []
    for frame in frames:
        for line in frame.decode("utf-8").splitlines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
    return events


def _ran(events: list[dict]) -> list[str]:
    return [e["stepName"] for e in events if e["type"] == "STEP_STARTED"]


def _named(events: list[dict], node_id: str, name: str) -> list[dict]:
    return [e["value"] for e in events if (e.get("workflow") or {}).get("nodeId") == node_id and e.get("name") == name]


class PersistedOnly:
    """The runner's persisted-state half of the store, recording saves."""

    def __init__(self, persisted=None):
        self.persisted = dict(persisted or {})
        self.saves: list[dict] = []

    async def load_persisted(self, owner, workflow_id):
        return dict(self.persisted)

    async def save_persisted(self, owner, workflow_id, values):
        self.saves.append(dict(values))
        self.persisted.update(values)


async def _direct(wf, raw: dict, *, mode="live", pins=None, store=None, start_at=None, stop_at=None, seed=None):
    spec, issues = wf.validator.validate_spec(raw)
    assert issues == [], [i.as_dict() for i in issues]
    compiled = wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver(), start_at=start_at, stop_at=stop_at)
    prepared = await wf.runner.prepare_run(
        compiled, run_id="run-1", thread_id="t1", owner_user_id="u1", workflow_id="w1",
        version_no=None if mode == "test" else 1, inputs={}, resume=None, store=store,
        mode=mode, pins=pins, snapshot_id="s" if mode == "test" else None, start_at=start_at, stop_at=stop_at,
        seed=seed,
    )
    return _parse([frame async for frame in prepared.stream()])


# -- the engine: pins, kept variables, start / stop --------------------------------------


@pytest.mark.asyncio
async def test_pins_are_used_only_in_a_test_run(wf, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    pins = {"call": {"try": 42, "pinned": True}}

    live = await _direct(wf, _flow(), mode="live", pins=pins)
    assert tries == [1]  # the live run ran the step, whatever pins it was handed
    live_output = _named(live, "call", "workflow.node_output")[-1]
    assert live_output["pinned"] is False and live_output["output"]["try"] == 1

    test = await _direct(wf, _flow(), mode="test", pins=pins)
    assert tries == [1]  # not run again: the pin stood in for it
    assert _named(test, "call", "workflow.node_input") == [{"config": None, "iteration": 1, "pinned": True}]
    out = _named(test, "call", "workflow.node_output")[-1]
    assert out["pinned"] is True and out["output"] == pins["call"] and out["attempt"] is None
    # The next step read the pin as the step's output.
    assert [
        e["delta"] for e in test if e["type"] == "STATE_DELTA" and e["workflow"]["nodeId"] == "after"
    ] == [[{"op": "add", "path": "/seen", "value": 42}]]
    assert test[1]["value"]["mode"] == "test" and test[1]["value"]["snapshotId"] == "s"


@pytest.mark.asyncio
async def test_a_branching_step_never_takes_a_pin(wf, monkeypatch):
    _fake_exchange(wf, monkeypatch)
    raw = _flow()
    raw["nodes"].insert(2, _node("check", "condition", {"rules": [{"path": "nodes.call.output.ok", "op": "exists"}]}))
    raw["edges"] = [_edge("start", "call"), _edge("call", "check"), _edge("check", "after", "true"),
                    _edge("check", "done", "false"), _edge("after", "done")]
    events = await _direct(wf, raw, mode="test", pins={"check": {"x": 1}})
    assert _named(events, "check", "workflow.node_output")[-1]["pinned"] is False
    assert wf.base.WorkflowNode.pinnable() is True
    assert importlib.import_module("harness.workflows.nodes").NODE_KINDS["condition"].pinnable() is False


@pytest.mark.asyncio
async def test_a_test_run_never_writes_kept_variables(wf, monkeypatch):
    _fake_exchange(wf, monkeypatch)
    store = PersistedOnly({"seen": 7})
    await _direct(wf, _flow(), mode="test", store=store)
    assert store.saves == [] and store.persisted == {"seen": 7}
    await _direct(wf, _flow(), mode="live", store=store)
    assert store.saves == [{"seen": 2}]  # the live run (the step's second try) kept its value


@pytest.mark.asyncio
async def test_stop_at_ends_the_run_after_that_step(wf, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    events = await _direct(wf, _flow(), mode="test", stop_at="call")
    assert _ran(events) == ["start", "call"] and tries == [1]
    assert events[-1]["type"] == "RUN_FINISHED"
    assert events[1]["value"]["stopAt"] == "call"


@pytest.mark.asyncio
async def test_start_at_enters_the_graph_at_that_step(wf, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    seed = {
        "input": {"who": "ann"}, "vars": {}, "iterations": {}, "conversations": {},
        "nodes": {"call": {"output": {"try": 9}, "outputs": [{"try": 9}], "branch": None,
                           "executionId": "call#1", "error": None, "skipped": False}},
        "trace": {"loops": [], "last": "call#1"}, "history": [{"node": "call", "executionId": "call#1"}],
    }
    events = await _direct(wf, _flow(), mode="test", start_at="after", stop_at="after", seed=seed)
    assert _ran(events) == ["after"] and tries == []
    delta = [e["delta"] for e in events if e["type"] == "STATE_DELTA"]
    assert delta == [[{"op": "add", "path": "/seen", "value": 9}]]


def test_the_compile_cache_keeps_snapshots_and_versions_apart(wf):
    spec = wf.spec.WorkflowSpec.model_validate(_flow())
    saver = InMemorySaver()
    version = wf.compiler.get_compiled("w-r7", 1, spec, checkpointer=saver)
    snap = wf.compiler.get_compiled("w-r7", wf.compiler.snapshot_ref("1"), spec, checkpointer=saver)
    stepped = wf.compiler.get_compiled("w-r7", wf.compiler.snapshot_ref("1"), spec, checkpointer=saver,
                                       start_at="after", stop_at="after")
    assert version is not snap and snap is not stepped
    assert wf.compiler.get_compiled("w-r7", wf.compiler.snapshot_ref("1"), spec, checkpointer=saver) is snap
    wf.compiler.forget_compiled("w-r7")
    assert wf.compiler.get_compiled("w-r7", 1, spec, checkpointer=saver) is not version
    wf.compiler.forget_compiled("w-r7")


def test_test_only_fields_never_reach_a_live_run(wf):
    base = {"run_id": "r", "thread_id": "t", "owner_user_id": "u1", "workflow_id": "w"}
    req = wf.schema.WorkflowRunRequest
    snap = str(uuid.uuid4())
    for bad in (
        {"start_at": "after"}, {"snapshot_id": snap}, {"upstream_thread_ids": ["t0"]},
        {"mode": "test"},  # no snapshot
        {"mode": "test", "snapshot_id": snap, "version_no": 1},
        {"mode": "test", "snapshot_id": snap, "fork_from_thread_id": "t0", "fork_from_version_no": 1},  # no start
        {"mode": "test", "snapshot_id": snap, "start_at": "after", "fork_from_thread_id": "t0"},  # no source spec
        {"mode": "test", "snapshot_id": snap, "fork_from_version_no": 1},
        {"mode": "test", "snapshot_id": snap, "trigger_kind": "schedule"},
        {"samples": {}}, {"mode": "test", "snapshot_id": snap, "samples": {}},  # no step to enter at
    ):
        with pytest.raises(ValueError):
            req.model_validate({**base, **bad})
    ok = req.model_validate({**base, "mode": "test", "snapshot_id": snap, "start_at": "after",
                             "fork_from_thread_id": "t0", "fork_from_snapshot_id": snap})
    assert ok.mode == "test"


# -- through the service: snapshots, Execute step, Run from here ----------------------


class FakeWorkflows:
    """``WorkflowStore``'s read half and persisted state, in memory."""

    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.versions: dict[tuple[str, int], dict] = {}
        self.persisted: dict[str, dict] = {}
        self.saves: list[dict] = []

    def add(self, workflow_id: str, owner: str, draft: dict, *, live: dict | None = None) -> None:
        self.rows[workflow_id] = {
            "id": workflow_id, "owner_user_id": owner, "name": draft.get("name", ""), "description": "",
            "latest_version_no": 1 if live else 0, "live_version_no": 1 if live else None, "draft_rev": 3,
            "origin": "user", "status": "active", "source_conversation_id": None, "notify": dict(NEVER),
            "created_at": NOW, "updated_at": NOW, "draft": draft,
        }
        if live:
            self.versions[(workflow_id, 1)] = live

    async def get(self, owner, workflow_id):
        row = self.rows.get(workflow_id)
        if row is None or row["owner_user_id"] != owner:
            return None
        live = self.versions.get((workflow_id, row["live_version_no"])) if row["live_version_no"] else None
        return {**row, "spec": live}

    async def get_version(self, owner, workflow_id, version_no):
        row = await self.get(owner, workflow_id)
        number = version_no or (row or {}).get("live_version_no")
        spec = self.versions.get((workflow_id, number)) if row is not None and number else None
        return None if spec is None else (number, spec)

    async def load_persisted(self, owner, workflow_id):
        return dict(self.persisted.get(workflow_id, {}))

    async def save_persisted(self, owner, workflow_id, values):
        self.saves.append(dict(values))


class FakeTests:
    """``WorkflowTestStore`` in memory, with the same owner rules."""

    def __init__(self, workflows: FakeWorkflows):
        self.workflows = workflows
        self.snapshots: dict[str, dict] = {}
        self.pins: dict[tuple[str, str], dict] = {}
        self.keep_seen: list[list[str]] = []

    def _owned(self, owner, workflow_id):
        row = self.workflows.rows.get(workflow_id)
        return row is not None and row["owner_user_id"] == owner

    async def create_snapshot(self, owner, workflow_id, spec, spec_hash, *, keep_ids=()):
        if not self._owned(owner, workflow_id):
            return None
        self.keep_seen.append(list(keep_ids))
        snapshot_id = str(uuid.uuid4())
        self.snapshots[snapshot_id] = {"id": snapshot_id, "workflow_id": workflow_id, "owner": owner,
                                       "spec": copy.deepcopy(spec), "spec_hash": spec_hash, "created_at": NOW}
        return {"id": snapshot_id, "spec_hash": spec_hash, "created_at": NOW, "pruned": 0}

    async def get_snapshot(self, owner, workflow_id, snapshot_id):
        row = self.snapshots.get(snapshot_id)
        if row is None or row["owner"] != owner or row["workflow_id"] != workflow_id:
            return None
        return {k: copy.deepcopy(v) for k, v in row.items() if k != "owner"}

    async def list_pins(self, owner, workflow_id):
        if not self._owned(owner, workflow_id):
            return None
        return [dict(v) for (wid, _), v in sorted(self.pins.items()) if wid == workflow_id]

    async def load_pins(self, owner, workflow_id):
        return {row["node_id"]: row["output"] for row in await self.list_pins(owner, workflow_id) or []}

    async def put_pin(self, owner, workflow_id, node_id, output, *, source_run_id=None):
        if not self._owned(owner, workflow_id):
            return None
        row = {"node_id": node_id, "output": output, "source_run_id": source_run_id, "updated_at": NOW}
        self.pins[(workflow_id, node_id)] = row
        return dict(row)

    async def delete_pin(self, owner, workflow_id, node_id):
        if not self._owned(owner, workflow_id):
            return None
        return self.pins.pop((workflow_id, node_id), None) is not None


WID = "77777777-7777-7777-7777-777777777777"


@pytest.fixture
def stores(wf, monkeypatch):
    workflows = FakeWorkflows()
    tests = FakeTests(workflows)
    monkeypatch.setattr(wf.utils, "workflow_store", lambda: workflows)
    monkeypatch.setattr(wf.utils, "workflow_test_store", lambda: tests)
    saver = InMemorySaver()
    wf.checkpointer_store.set_checkpointer(saver)
    try:
        yield SimpleNamespace(workflows=workflows, tests=tests, saver=saver)
    finally:
        wf.checkpointer_store.set_checkpointer(None)
        wf.compiler.forget_compiled(WID)


async def _snapshot(client, headers, *, keep=()) -> dict:
    response = await client.post(f"/workflows/u1/{WID}/test-snapshots", json={"keep_ids": list(keep)},
                                 headers=headers)
    assert response.status_code == 201, response.text
    return response.json()


def _run_body(snapshot_id: str, thread: str, **extra) -> dict:
    return {"run_id": f"run-{thread}", "thread_id": thread, "owner_user_id": "u1", "workflow_id": WID,
            "mode": "test", "snapshot_id": snapshot_id, **extra}


async def _stream(wf, body: dict) -> list[dict]:
    prepared = await wf.utils.open_workflow_run(wf.schema.WorkflowRunRequest.model_validate(body))
    return _parse([frame async for frame in prepared.stream()])


@pytest.mark.asyncio
async def test_a_snapshot_copies_the_current_draft_and_an_invalid_one_is_refused(client, internal_headers, wf, stores):
    stores.workflows.add(WID, "u1", {"version": 1, "name": "Broken", "nodes": []})
    response = await client.post(f"/workflows/u1/{WID}/test-snapshots", json={}, headers=internal_headers)
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "draft_invalid" and response.json()["detail"]["errors"]
    assert not stores.tests.snapshots

    stores.workflows.add(WID, "u1", _flow())
    keep = [str(uuid.uuid4())]
    body = await _snapshot(client, internal_headers, keep=keep)
    assert body["spec"] == _normalized(wf, _flow()) and body["draft_rev"] == 3 and len(body["spec_hash"]) == 64
    assert stores.tests.keep_seen == [keep]
    # Later draft edits never reach the snapshot; it reads back unchanged.
    stores.workflows.rows[WID]["draft"]["name"] = "Edited"
    got = await client.get(f"/workflows/u1/{WID}/test-snapshots/{body['id']}", headers=internal_headers)
    assert got.status_code == 200 and got.json()["spec"]["name"] == "test runs"
    # Another owner, or a snapshot of another workflow: 404.
    assert (await client.get(f"/workflows/u2/{WID}/test-snapshots/{body['id']}",
                             headers=internal_headers)).status_code == 404
    assert (await client.post(f"/workflows/u2/{WID}/test-snapshots", json={},
                              headers=internal_headers)).status_code == 404
    assert (await client.get(f"/workflows/u1/{WID}/test-snapshots/not-a-uuid",
                             headers=internal_headers)).status_code == 422


@pytest.mark.asyncio
async def test_a_test_run_runs_the_unpublished_draft_with_its_pins(client, internal_headers, wf, stores, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    stores.workflows.add(WID, "u1", _flow())  # never published
    snap = await _snapshot(client, internal_headers)
    await client.put(f"/workflows/u1/{WID}/pins/call", json={"output": {"try": 5}}, headers=internal_headers)
    events = await _stream(wf, _run_body(snap["id"], "t-a"))
    assert _ran(events) == ["start", "call", "after", "done"] and tries == []
    assert _named(events, "call", "workflow.node_output")[-1]["pinned"] is True
    assert events[-1]["type"] == "RUN_FINISHED" and stores.workflows.saves == []
    # A live run of it is refused: nothing was ever published.
    with pytest.raises(wf.runner.RunRefused):
        await wf.utils.open_workflow_run(wf.schema.WorkflowRunRequest.model_validate(
            {"run_id": "r", "thread_id": "t-live", "owner_user_id": "u1", "workflow_id": WID}))


@pytest.mark.asyncio
async def test_execute_step_reports_the_missing_upstream_step(client, internal_headers, wf, stores, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    stores.workflows.add(WID, "u1", _flow())
    snap = await _snapshot(client, internal_headers)
    body = _run_body(snap["id"], "t-x", start_at="after", stop_at="after")

    response = await client.post("/workflows/runs/check", json=body, headers=internal_headers)
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "missing_upstream" and detail["nodeIds"] == ["call"]
    assert "'call'" in detail["message"] and "Run it first" in detail["message"]

    # A full test run gives `call` an output; Execute step then reads it from that run.
    await _stream(wf, _run_body(snap["id"], "t-full"))
    assert tries == [1]
    body["upstream_thread_ids"] = ["t-full"]
    assert (await client.post("/workflows/runs/check", json=body, headers=internal_headers)).status_code == 204
    events = await _stream(wf, body)
    assert _ran(events) == ["after"] and tries == [1]
    assert [e["delta"] for e in events if e["type"] == "STATE_DELTA"] == [[{"op": "add", "path": "/seen", "value": 1}]]

    # A pin wins over the run's data.
    stores.tests.pins[(WID, "call")] = {"node_id": "call", "output": {"try": 99}, "source_run_id": None,
                                        "updated_at": NOW}
    events = await _stream(wf, {**body, "run_id": "run-x2", "thread_id": "t-x2"})
    assert [e["delta"] for e in events if e["type"] == "STATE_DELTA"] == [[{"op": "add", "path": "/seen", "value": 99}]]


@pytest.mark.asyncio
async def test_an_agents_step_test_runs_the_given_spec_and_its_samples_win(client, internal_headers, wf, stores, monkeypatch):
    _fake_exchange(wf, monkeypatch)
    stores.workflows.add(WID, "u1", _flow())
    given = {**_flow(), "name": "Not saved yet"}
    made = await client.post(f"/workflows/u1/{WID}/test-snapshots", json={"spec": given}, headers=internal_headers)
    assert made.status_code == 201 and made.json()["spec"]["name"] == "Not saved yet"
    bad = await client.post(f"/workflows/u1/{WID}/test-snapshots", json={"spec": {"version": 1}}, headers=internal_headers)
    assert bad.status_code == 422

    for step, value in (("call", 99), ("after", 98)):  # the owner's pins
        stores.tests.pins[(WID, step)] = {"node_id": step, "output": {"try": value}, "source_run_id": None, "updated_at": NOW}
    body = _run_body(made.json()["id"], "t-s", start_at="after", stop_at="after", samples={"call": {"try": 5}})
    events = await _stream(wf, body)
    # The sample counts before the pin, and the tested step's own pin does not keep it from running.
    assert [e["delta"] for e in events if e["type"] == "STATE_DELTA"] == [[{"op": "add", "path": "/seen", "value": 5}]]
    too_large = {**body, "run_id": "r2", "thread_id": "t-s2", "samples": {"call": "x" * 70_000}}
    assert (await client.post("/workflows/runs/check", json=too_large, headers=internal_headers)).status_code == 422


@pytest.mark.asyncio
async def test_run_from_here_forks_the_run_and_continues_on_the_draft(client, internal_headers, wf, stores, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch)
    stores.workflows.add(WID, "u1", _flow())
    first = await _snapshot(client, internal_headers)
    source = await _stream(wf, _run_body(first["id"], "t-src"))
    assert _ran(source) == ["start", "call", "after", "done"] and tries == [1]

    # Edit the step to run from (and only it): fork allowed, the new config runs.
    stores.workflows.rows[WID]["draft"] = _flow(after_config={"values": {"seen": "again {{nodes.call.output.try}}"}})
    second = await _snapshot(client, internal_headers)
    body = _run_body(second["id"], "t-fork", start_at="after", fork_from_thread_id="t-src",
                     fork_from_snapshot_id=first["id"])
    assert (await client.post("/workflows/runs/check", json=body, headers=internal_headers)).status_code == 204
    events = await _stream(wf, body)
    assert _ran(events) == ["after", "done"] and tries == [1]  # upstream not run again
    assert [e["delta"] for e in events if e["type"] == "STATE_DELTA" and e["workflow"]["nodeId"] == "after"] == [
        [{"op": "add", "path": "/seen", "value": "again 1"}]
    ]
    assert events[-1]["type"] == "RUN_FINISHED" and events[1]["value"]["startAt"] == "after"
    # The source thread is untouched (copy-on-fork).
    src_state = await stores.saver.aget_tuple({"configurable": {"thread_id": "t-src", "checkpoint_ns": ""}})
    assert src_state.checkpoint["channel_values"]["vars"] == {"seen": 1}

    # An upstream step changed: refused, naming it.
    stores.workflows.rows[WID]["draft"] = _flow(call_config={"url": "https://api.example/y"})
    third = await _snapshot(client, internal_headers)
    refused = await client.post(
        "/workflows/runs/check",
        json=_run_body(third["id"], "t-fork2", start_at="after", fork_from_thread_id="t-src",
                       fork_from_snapshot_id=first["id"]),
        headers=internal_headers,
    )
    assert refused.status_code == 409
    assert refused.json()["detail"]["code"] == "upstream_changed" and refused.json()["detail"]["nodeIds"] == ["call"]


@pytest.mark.asyncio
async def test_run_from_here_needs_a_run_that_reached_the_step(client, internal_headers, wf, stores, monkeypatch):
    _fake_exchange(wf, monkeypatch)
    stores.workflows.add(WID, "u1", _flow())
    snap = await _snapshot(client, internal_headers)
    await _stream(wf, _run_body(snap["id"], "t-short", stop_at="call"))
    refused = await client.post(
        "/workflows/runs/check",
        json=_run_body(snap["id"], "t-f", start_at="done", fork_from_thread_id="t-short",
                       fork_from_snapshot_id=snap["id"]),
        headers=internal_headers,
    )
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "step_not_reached"
    # A step that is not in the snapshot.
    unknown = await client.post("/workflows/runs/check", json=_run_body(snap["id"], "t-u", stop_at="nope"),
                                headers=internal_headers)
    assert unknown.status_code == 409 and unknown.json()["detail"]["code"] == "unknown_step"
    # Another owner's snapshot: 404.
    other = {**_run_body(snap["id"], "t-o"), "owner_user_id": "u2"}
    assert (await client.post("/workflows/runs/check", json=other, headers=internal_headers)).status_code == 404


def test_changed_upstream_ignores_labels_positions_and_downstream(wf):
    source = wf.spec.WorkflowSpec.model_validate(_flow())
    cosmetic = copy.deepcopy(_flow())
    cosmetic["nodes"][1]["label"] = "Renamed"
    cosmetic["nodes"][1]["position"] = {"x": 500, "y": 9}
    cosmetic["nodes"][3]["config"] = {"keep": []}
    draft = wf.spec.WorkflowSpec.model_validate(cosmetic)
    assert wf.testrun.changed_upstream(source, draft, "after") == []
    inputs = copy.deepcopy(_flow())
    inputs["inputs"][0]["default"] = "bob"  # the trigger's output changes
    assert wf.testrun.changed_upstream(source, wf.spec.WorkflowSpec.model_validate(inputs), "after") == ["start"]


# -- pins: routes ------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_pins_crud_with_its_checks(client, internal_headers, wf, stores):
    raw = _flow()
    raw["nodes"].insert(2, _node("check", "condition", {}))
    stores.workflows.add(WID, "u1", raw)  # a draft may be invalid; pins only need the step
    base = f"/workflows/u1/{WID}/pins"

    put = await client.put(f"{base}/call", json={"output": {"rows": [1, 2]}, "source_run_id": "run-9"},
                           headers=internal_headers)
    assert put.status_code == 200 and put.json()["output"] == {"rows": [1, 2]}
    assert put.json()["source_run_id"] == "run-9"
    assert (await client.put(f"{base}/after", json={"output": None}, headers=internal_headers)).status_code == 200
    listed = (await client.get(base, headers=internal_headers)).json()["items"]
    assert [(p["node_id"], p["output"]) for p in listed] == [("after", None), ("call", {"rows": [1, 2]})]
    assert (await client.get(f"{base}/call", headers=internal_headers)).json()["output"] == {"rows": [1, 2]}

    too_big = {"output": "x" * (64 * 1024)}
    refused = await client.put(f"{base}/call", json=too_big, headers=internal_headers)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "pin_too_large"
    refused = await client.put(f"{base}/ghost", json={"output": 1}, headers=internal_headers)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "unknown_step"
    refused = await client.put(f"{base}/check", json={"output": 1}, headers=internal_headers)
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "pin_unsupported"
    assert (await client.put(f"{base}/call", json={}, headers=internal_headers)).status_code == 422  # output required
    assert (await client.put(f"{base}/9bad", json={"output": 1}, headers=internal_headers)).status_code == 422

    assert (await client.delete(f"{base}/call", headers=internal_headers)).status_code == 204
    assert (await client.delete(f"{base}/call", headers=internal_headers)).status_code == 204  # idempotent
    assert (await client.get(f"{base}/call", headers=internal_headers)).status_code == 404

    # Another owner: 404 everywhere, nothing moved.
    other = f"/workflows/u2/{WID}/pins"
    assert (await client.get(other, headers=internal_headers)).status_code == 404
    assert (await client.put(f"{other}/after", json={"output": 1}, headers=internal_headers)).status_code == 404
    assert (await client.delete(f"{other}/after", headers=internal_headers)).status_code == 404
    assert stores.tests.pins[(WID, "after")]["output"] is None


@pytest.mark.asyncio
async def test_test_run_routes_are_internal_only(client):
    base = f"/workflows/u1/{WID}"
    assert (await client.post(f"{base}/test-snapshots", json={})).status_code == 403
    assert (await client.get(f"{base}/pins")).status_code == 403
    assert (await client.put(f"{base}/pins/call", json={"output": 1})).status_code == 403
    assert (await client.delete(f"{base}/pins/call")).status_code == 403
    assert (await client.post("/workflows/runs/check", json={})).status_code == 403


# -- the store's SQL, against Postgres ---------------------------------------------------


@pytest.fixture(scope="module")
def event_loop_policy():
    """psycopg's async mode cannot run on Windows' default Proactor loop."""
    if sys.platform == "win32":
        return asyncio.WindowsSelectorEventLoopPolicy()
    return asyncio.DefaultEventLoopPolicy()


@pytest_asyncio.fixture
async def pg(agents_service):
    """A throwaway database with the workflow tables: ``(definitions, tests, pool)``."""
    if not DSN or psycopg is None:
        pytest.skip("WORKFLOW_STORE_TEST_DSN is not set (or psycopg is missing)")
    database = f"workflow_tests_test_{uuid.uuid4().hex[:8]}"
    async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
        await admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    pool = AsyncConnectionPool(
        conninfo.make_conninfo(DSN, dbname=database), min_size=1, max_size=4, open=False,
        kwargs={"autocommit": True, "row_factory": dict_row, "prepare_threshold": None},
    )
    await pool.open()
    try:
        definitions = importlib.import_module("harness.workflows.store").WorkflowStore(pool)
        tests = importlib.import_module("harness.workflows.snapshots").WorkflowTestStore(pool)
        await definitions.setup()
        await tests.setup()
        await tests.setup()  # the DDL is idempotent
        yield definitions, tests, pool
    finally:
        await pool.close()
        async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
            await admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(database)))


@pytest.mark.asyncio
async def test_store_snapshots_are_immutable_owned_and_pruned(pg, wf):
    definitions, tests, pool = pg
    workflow_id = await definitions.create("u1", _flow())
    spec = _normalized(wf, _flow())
    assert await tests.create_snapshot("u2", workflow_id, spec, "h") is None  # not the owner's

    made = await tests.create_snapshot("u1", workflow_id, spec, "h1")
    got = await tests.get_snapshot("u1", workflow_id, made["id"])
    assert got["spec"] == spec and got["spec_hash"] == "h1"
    assert await tests.get_snapshot("u2", workflow_id, made["id"]) is None
    assert await tests.get_snapshot("u1", workflow_id, "not-a-uuid") is None
    with pytest.raises(psycopg.Error):
        async with pool.connection() as conn:
            await conn.execute("UPDATE workflow_test_snapshots SET spec_hash = 'x' WHERE id = %s", (made["id"],))

    # Two old snapshots: the one a kept run references survives the prune.
    kept, stale = str(uuid.uuid4()), str(uuid.uuid4())
    async with pool.connection() as conn:
        for old in (kept, stale):
            await conn.execute(
                "INSERT INTO workflow_test_snapshots (id, workflow_id, owner_user_id, spec, spec_hash, created_at) "
                "VALUES (%s, %s, 'u1', '{}'::jsonb, 'old', now() - interval '15 days')",
                (old, workflow_id),
            )
    newer = await tests.create_snapshot("u1", workflow_id, spec, "h2", keep_ids=[kept, "junk"])
    assert newer["pruned"] == 1
    assert await tests.get_snapshot("u1", workflow_id, kept) is not None
    assert await tests.get_snapshot("u1", workflow_id, stale) is None
    assert await tests.get_snapshot("u1", workflow_id, made["id"]) is not None  # young: kept

    page = await tests.page_snapshots("u1", "", 10)
    assert {row["id"] for row in page} == {made["id"], kept, newer["id"]}
    assert await tests.page_snapshots("u2", "", 10) == []


@pytest.mark.asyncio
async def test_store_pins_are_owner_scoped_and_go_with_the_workflow(pg, wf):
    definitions, tests, _pool = pg
    workflow_id = await definitions.create("u1", _flow())
    assert await tests.put_pin("u2", workflow_id, "call", {"a": 1}) is None
    saved = await tests.put_pin("u1", workflow_id, "call", {"a": 1}, source_run_id="run-1")
    assert saved["output"] == {"a": 1} and saved["source_run_id"] == "run-1"
    await tests.put_pin("u1", workflow_id, "call", [1, 2])  # re-pin replaces
    await tests.put_pin("u1", workflow_id, "after", None)  # JSON null is a value
    assert await tests.load_pins("u1", workflow_id) == {"after": None, "call": [1, 2]}
    assert await tests.list_pins("u2", workflow_id) is None and await tests.load_pins("u2", workflow_id) == {}
    assert await tests.delete_pin("u2", workflow_id, "call") is None
    assert await tests.delete_pin("u1", workflow_id, "call") is True
    assert await tests.delete_pin("u1", workflow_id, "call") is False
    assert [row["node_id"] for row in await tests.page_pins("u1", ("", ""), 10)] == ["after"]

    await tests.create_snapshot("u1", workflow_id, _normalized(wf, _flow()), "h")
    other = await definitions.create("u1", _flow())
    await tests.put_pin("u1", other, "call", 1)
    assert await definitions.delete("u1", other)
    assert await tests.load_pins("u1", other) == {}  # cascade
    assert await tests.purge_user("u1") == {"workflow_test_snapshots": 1, "workflow_pins": 1}
