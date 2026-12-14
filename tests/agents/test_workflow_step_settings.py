"""Workflow engine — per-step run settings (plan 50 §3.5, phase R6).

``NodeSpec.settings`` (retry, on_error, timeout_seconds, disabled) applied by
the node wrapper around ``run()``: one table of runs per setting, with the
step's work faked through ``FetchNode._exchange`` (no network) and the retry
wait recorded instead of slept. Then the shape rules (bounds, ``extra``
refused), which kinds take which setting, the error path's wiring, the legacy
``config.timeout_seconds`` normalisation and the strict (publish) warning.
"""
from __future__ import annotations

import asyncio
import importlib
import json
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.memory import InMemorySaver


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        spec=importlib.import_module("harness.workflows.spec"),
        validator=importlib.import_module("harness.workflows.validator"),
        strict=importlib.import_module("harness.workflows.strict"),
        catalog=importlib.import_module("harness.workflows.catalog"),
        compiler=importlib.import_module("harness.workflows.compiler"),
        runner=importlib.import_module("harness.workflows.runner"),
        base=importlib.import_module("harness.workflows.nodes.base"),
        fetch=importlib.import_module("harness.workflows.nodes.fetch"),
        errors=importlib.import_module("harness.workflows.errors"),
    )


@pytest.fixture
def waits(wf, monkeypatch) -> list[float]:
    """The retry waits the wrapper asked for (recorded, not slept)."""
    recorded: list[float] = []

    async def fake_sleep(seconds):
        recorded.append(seconds)

    monkeypatch.setattr(wf.base, "asyncio", SimpleNamespace(sleep=fake_sleep, timeout=asyncio.timeout))
    return recorded


def _fake_exchange(wf, monkeypatch, outcomes: list[str]) -> list[int]:
    """``call``'s work: each try takes the next outcome (``fail`` / ``ok`` /
    ``hang``); returns the list of tries made."""
    tries: list[int] = []

    async def exchange(self, cfg, timeout_seconds):
        tries.append(len(tries) + 1)
        outcome = outcomes[min(len(tries), len(outcomes)) - 1]
        if outcome == "fail":
            raise wf.errors.NodeExecutionError("The request failed (ConnectError).", code="fetch_failed")
        if outcome == "hang":
            await asyncio.sleep(30)
        return wf.base.NodeResult(output={"status": 200, "ok": True, "try": len(tries)})

    monkeypatch.setattr(wf.fetch.FetchNode, "_exchange", exchange)
    return tries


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


CALL = {"url": "https://api.example/x"}


def _spec(nodes: list[dict], edges: list[dict], *, inputs: list[dict] | None = None) -> dict:
    return {"version": 1, "name": "settings", "inputs": inputs or [], "nodes": nodes, "edges": edges}


def _call_then_after(**settings) -> dict:
    """start → call (fetch, with ``settings``) → after (set, reads call) → done."""
    return _spec(
        [
            _node("start", "trigger.manual"),
            _node("call", "fetch", CALL, **settings),
            _node("after", "set", {"values": {"seen": "{{nodes.call.output}}"}}),
            _node("done", "end"),
        ],
        [_edge("start", "call"), _edge("call", "after"), _edge("after", "done")],
    )


def _parse(frames: list[bytes]) -> list[dict]:
    events = []
    for frame in frames:
        for line in frame.decode("utf-8").splitlines():
            if line.startswith("data:"):
                events.append(json.loads(line[5:].strip()))
    return events


async def _run(wf, raw: dict, *, inputs=None) -> list[dict]:
    spec, issues = wf.validator.validate_spec(raw)
    assert issues == [], [i.as_dict() for i in issues]
    compiled = wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver())
    prepared = await wf.runner.prepare_run(
        compiled, run_id="run-1", thread_id="t1", owner_user_id="u1", workflow_id="w1", version_no=1,
        inputs=inputs or {}, resume=None, store=None,
    )
    return _parse([frame async for frame in prepared.stream()])


def _named(events: list[dict], node_id: str, name: str) -> list[dict]:
    return [e["value"] for e in events if e["workflow"]["nodeId"] == node_id and e.get("name") == name]


def _output(events: list[dict], node_id: str) -> dict:
    return _named(events, node_id, "workflow.node_output")[-1]


def _ran(events: list[dict]) -> list[str]:
    return [e["stepName"] for e in events if e["type"] == "STEP_STARTED"]


def _issues(wf, raw) -> set[tuple[str | None, str]]:
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is None
    return {(issue.node_id, issue.path) for issue in issues}


# -- retry ---------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("outcomes", "on_error", "attempts", "final"),
    [
        # Succeeds on the 2nd try: one retry event, the output's attempt is 2.
        (["fail", "ok"], "stop", 3, "succeeded"),
        # Every try fails: stop ends the run on the last try …
        (["fail"], "stop", 3, "failed"),
        # … continue passes null on …
        (["fail"], "continue", 3, "continued"),
        # … error_path is exercised below (it needs its own graph).
    ],
)
async def test_retry_table(wf, monkeypatch, waits, outcomes, on_error, attempts, final):
    tries = _fake_exchange(wf, monkeypatch, outcomes)
    retry = {"enabled": True, "max_attempts": attempts, "backoff_seconds": 7}
    events = await _run(wf, _call_then_after(retry=retry, on_error=on_error))

    retries = _named(events, "call", "workflow.node_retry")
    output = _output(events, "call")
    if final == "succeeded":
        assert tries == [1, 2] and waits == [7]
        assert [r["attempt"] for r in retries] == [1] and retries[0]["nextAttempt"] == 2
        assert retries[0]["error"]["code"] == "fetch_failed" and retries[0]["delaySeconds"] == 7
        assert output["attempt"] == 2 and output["error"] is None and output["output"]["try"] == 2
        assert events[-1]["type"] == "RUN_FINISHED"
        return
    assert tries == [1, 2, 3] and waits == [7, 7]
    assert [r["attempt"] for r in retries] == [1, 2]
    assert output["attempt"] == 3 and output["error"]["code"] == "fetch_failed"
    if final == "failed":
        assert output["handled"] is None
        assert events[-1]["type"] == "RUN_ERROR"
        assert "after" not in _ran(events)
    else:
        assert output["handled"] == "continue" and output["output"] is None and output["branch"] is None
        assert events[-1]["type"] == "RUN_FINISHED"
        assert _output(events, "after")["output"] == {"seen": None}


@pytest.mark.asyncio
async def test_retry_off_tries_once(wf, monkeypatch, waits):
    tries = _fake_exchange(wf, monkeypatch, ["fail", "ok"])
    events = await _run(wf, _call_then_after(retry={"enabled": False, "max_attempts": 5}))
    assert tries == [1] and waits == []
    assert _named(events, "call", "workflow.node_retry") == []
    assert events[-1]["type"] == "RUN_ERROR"


@pytest.mark.asyncio
async def test_a_render_error_is_not_retried(wf, monkeypatch, waits):
    tries = _fake_exchange(wf, monkeypatch, ["ok"])
    raw = _call_then_after(retry={"enabled": True, "max_attempts": 3})
    raw["inputs"] = [{"name": "path", "type": "object"}]
    raw["nodes"][1]["config"] = {"url": "https://api.example/{{input.path.missing}}"}
    events = await _run(wf, raw, inputs={"path": {}})
    assert tries == [] and waits == []
    assert _output(events, "call")["error"]["code"] == "template"
    assert events[-1]["type"] == "RUN_ERROR"


# -- error path ----------------------------------------------------------------------


def _error_path_spec(**settings) -> dict:
    """start → call; call (plain) → ok → done; call (error) → handle → done."""
    return _spec(
        [
            _node("start", "trigger.manual"),
            _node("call", "fetch", CALL, on_error="error_path", **settings),
            _node("ok", "set", {"values": {"result": "{{nodes.call.output.status}}"}}),
            _node("handle", "set", {"values": {"why": "{{nodes.call.error.message}}"}}),
            _node("done", "end"),
        ],
        [
            _edge("start", "call"),
            _edge("call", "ok"),
            _edge("call", "handle", "error"),
            _edge("ok", "done"),
            _edge("handle", "done"),
        ],
    )


@pytest.mark.asyncio
async def test_error_path_routes_a_failure_with_the_error_in_state(wf, monkeypatch, waits):
    tries = _fake_exchange(wf, monkeypatch, ["fail"])
    retry = {"enabled": True, "max_attempts": 2, "backoff_seconds": 1}
    events = await _run(wf, _error_path_spec(retry=retry))
    assert tries == [1, 2]  # retries are used up first
    output = _output(events, "call")
    assert (output["branch"], output["handled"], output["attempt"]) == ("error", "error_path", 2)
    assert "ok" not in _ran(events) and "handle" in _ran(events)
    assert _output(events, "handle")["output"] == {"why": "The request failed (ConnectError)."}
    assert events[-1]["type"] == "RUN_FINISHED"


@pytest.mark.asyncio
async def test_error_path_success_keeps_the_plain_edges(wf, monkeypatch, waits):
    _fake_exchange(wf, monkeypatch, ["ok"])
    events = await _run(wf, _error_path_spec())
    output = _output(events, "call")
    assert (output["branch"], output["handled"], output["error"]) == (None, None, None)
    assert "ok" in _ran(events) and "handle" not in _ran(events)
    assert _output(events, "ok")["output"] == {"result": 200}


def test_error_path_requires_a_wired_error_branch(wf):
    raw = _error_path_spec()
    raw["edges"] = [e for e in raw["edges"] if e.get("branch") != "error"]
    raw["nodes"] = [n for n in raw["nodes"] if n["id"] != "handle"]
    assert ("call", "nodes[1].settings.on_error") in _issues(wf, raw)


def test_an_error_edge_needs_an_error_path(wf):
    raw = _error_path_spec()
    raw["nodes"][1]["settings"] = {"on_error": "stop"}
    issues = wf.validator.validate_spec(raw)[1]
    assert any(i.node_id == "call" and "has no error path" in i.message for i in issues)


def test_a_branching_step_gets_error_beside_its_branches(wf):
    raw = _spec(
        [
            _node("start", "trigger.manual", ),
            _node("check", "condition", {"rules": [{"path": "input.n", "op": "gt", "value": 1}]}, on_error="error_path"),
            _node("yes", "end"),
            _node("no", "end"),
            _node("oops", "end"),
        ],
        [_edge("start", "check"), _edge("check", "yes", "true"), _edge("check", "no", "false"),
         _edge("check", "oops", "error")],
        inputs=[{"name": "n", "type": "number"}],
    )
    spec, issues = wf.validator.validate_spec(raw)
    assert issues == [], [i.as_dict() for i in issues]
    wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver())
    # Without the error edge the branching step is refused too.
    raw["edges"] = raw["edges"][:3]
    raw["nodes"] = raw["nodes"][:4]
    assert ("check", "nodes[1].settings.on_error") in _issues(wf, raw)


def test_a_router_case_named_error_blocks_an_error_path(wf):
    raw = _spec(
        [
            _node("start", "trigger.manual"),
            _node("route", "router", {"cases": [{"name": "error", "rules": [{"path": "input.n", "op": "gt", "value": 1}]}]},
                  on_error="error_path"),
            _node("a", "end"),
            _node("b", "end"),
        ],
        [_edge("start", "route"), _edge("route", "a", "error"), _edge("route", "b", "default")],
        inputs=[{"name": "n", "type": "number"}],
    )
    assert ("route", "nodes[1].settings.on_error") in _issues(wf, raw)


def test_no_error_path_on_a_parallel_path(wf):
    raw = _spec(
        [
            _node("start", "trigger.manual"),
            _node("a", "fetch", CALL, on_error="error_path"),
            _node("b", "set", {"values": {"x": 1}}),
            _node("fix", "end"),
            _node("join", "join"),
            _node("done", "end"),
        ],
        [_edge("start", "a"), _edge("start", "b"), _edge("a", "join"), _edge("b", "join"),
         _edge("a", "fix", "error"), _edge("join", "done")],
    )
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is None
    assert any(i.node_id == "a" and "error path" in i.message for i in issues)


# -- timeout -------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_timeout_is_the_kinds_own_limit_from_settings(wf, monkeypatch):
    _fake_exchange(wf, monkeypatch, ["hang"])
    events = await _run(wf, _call_then_after(timeout_seconds=0.05))
    assert _output(events, "call")["error"]["code"] == "fetch_timeout"
    assert events[-1]["type"] == "RUN_ERROR"


@pytest.mark.asyncio
async def test_timeout_is_a_hard_cap_for_a_kind_that_ignores_it(wf, monkeypatch):
    async def stuck(self, state, ctx):
        await asyncio.sleep(30)

    monkeypatch.setattr(wf.fetch.FetchNode, "run", stuck)
    monkeypatch.setattr(wf.fetch.FetchNode, "timeout_grace_seconds", 0.0)
    events = await _run(wf, _call_then_after(timeout_seconds=0.05, on_error="continue"))
    output = _output(events, "call")
    assert output["error"] == {"code": "timeout", "message": "The step did not finish within 0.05 s."}
    assert output["handled"] == "continue" and events[-1]["type"] == "RUN_FINISHED"


@pytest.mark.asyncio
async def test_a_timed_out_try_is_retried(wf, monkeypatch, waits):
    tries = _fake_exchange(wf, monkeypatch, ["hang", "ok"])
    events = await _run(wf, _call_then_after(timeout_seconds=0.05, retry={"enabled": True, "max_attempts": 2}))
    assert tries == [1, 2]
    assert _named(events, "call", "workflow.node_retry")[0]["error"]["code"] == "fetch_timeout"
    assert _output(events, "call")["attempt"] == 2 and events[-1]["type"] == "RUN_FINISHED"


def test_timeout_bounds_follow_the_kind(wf):
    raw = _call_then_after(timeout_seconds=31)
    assert ("call", "nodes[1].settings.timeout_seconds") in _issues(wf, raw)
    raw = _call_then_after(timeout_seconds=30)
    assert wf.validator.validate_spec(raw)[1] == []
    # A kind without a time limit takes none.
    raw["nodes"][2]["settings"] = {"timeout_seconds": 5}
    assert ("after", "nodes[2].settings.timeout_seconds") in _issues(wf, raw)


# -- disabled (pass-through) ---------------------------------------------------------


@pytest.mark.asyncio
async def test_a_turned_off_step_passes_its_input_on(wf, monkeypatch):
    tries = _fake_exchange(wf, monkeypatch, ["ok"])
    raw = _spec(
        [
            _node("start", "trigger.manual"),
            _node("call", "fetch", CALL, disabled=True),
            _node("after", "set", {"values": {"seen": "{{nodes.call.output}}"}}),
            _node("done", "end"),
        ],
        [_edge("start", "call"), _edge("call", "after"), _edge("after", "done")],
        inputs=[{"name": "city", "type": "string"}],
    )
    events = await _run(wf, raw, inputs={"city": "Athens"})
    assert tries == []  # never ran
    assert _named(events, "call", "workflow.node_input") == [{"config": None, "iteration": 1, "skipped": True}]
    output = _output(events, "call")
    assert (output["skipped"], output["attempt"], output["error"]) == (True, None, None)
    # Its input: the trigger's output (the run's inputs); the next step sees it as the step's output.
    assert output["output"] == {"city": "Athens"}
    assert _output(events, "after")["output"] == {"seen": {"city": "Athens"}}
    labels = [e.get("name") or e["type"] for e in events if e["workflow"]["nodeId"] == "call"]
    assert labels == ["STEP_STARTED", "workflow.node_input", "workflow.node_output", "STATE_DELTA", "STEP_FINISHED"]


@pytest.mark.asyncio
async def test_a_turned_off_step_after_a_join_passes_every_path_on(wf):
    raw = _spec(
        [
            _node("start", "trigger.manual"),
            _node("a", "set", {"values": {"x": 1}}),
            _node("b", "set", {"values": {"y": 2}}),
            _node("join", "join"),
            _node("pause", "wait", {"seconds": 600}, disabled=True),
            _node("after", "set", {"values": {"seen": "{{nodes.pause.output}}"}}),
            _node("done", "end"),
        ],
        [_edge("start", "a"), _edge("start", "b"), _edge("a", "join"), _edge("b", "join"),
         _edge("join", "pause"), _edge("pause", "after"), _edge("after", "done")],
    )
    events = await _run(wf, raw)
    assert _output(events, "pause")["output"] == {"a": {"x": 1}, "b": {"y": 2}}
    assert _output(events, "after")["output"] == {"seen": {"a": {"x": 1}, "b": {"y": 2}}}


@pytest.mark.asyncio
async def test_a_turned_off_set_writes_no_variable(wf):
    raw = _spec(
        [
            _node("start", "trigger.manual"),
            _node("write", "set", {"values": {"x": 1}}, disabled=True),
            _node("done", "end"),
        ],
        [_edge("start", "write"), _edge("write", "done")],
    )
    events = await _run(wf, raw)
    deltas = [e["delta"] for e in events if e["type"] == "STATE_DELTA" and e["workflow"]["nodeId"] == "write"]
    assert deltas == [[]]
    assert events[-1]["result"]["output"] == {"x": None}


# -- which kinds take which setting --------------------------------------------------


@pytest.mark.parametrize(
    ("kind", "config", "settings", "path"),
    [
        ("approval", {"message": "ok?"}, {"retry": {"enabled": True}}, "retry"),
        ("approval", {"message": "ok?"}, {"disabled": True}, "disabled"),
        ("approval", {"message": "ok?"}, {"on_error": "continue"}, "on_error"),
        ("set", {"values": {"x": 1}}, {"retry": {"enabled": True}}, "retry"),
        ("condition", {"rules": [{"path": "input.n", "op": "gt", "value": 1}]}, {"on_error": "continue"}, "on_error"),
        ("condition", {"rules": [{"path": "input.n", "op": "gt", "value": 1}]}, {"disabled": True}, "disabled"),
        ("wait", {"seconds": 1}, {"timeout_seconds": 5}, "timeout_seconds"),
        ("end", {}, {"disabled": True}, "disabled"),
    ],
)
def test_a_setting_the_kind_does_not_take_is_refused(wf, kind, config, settings, path):
    raw = _spec(
        [_node("start", "trigger.manual"), _node("step", kind, config, **settings)],
        [_edge("start", "step")],
        inputs=[{"name": "n", "type": "number"}],
    )
    assert ("step", f"nodes[1].settings.{path}") in _issues(wf, raw)


def test_a_trigger_cannot_be_turned_off(wf):
    raw = _spec([_node("start", "trigger.manual", disabled=True), _node("done", "end")], [_edge("start", "done")])
    assert ("start", "nodes[0].settings.disabled") in _issues(wf, raw)


@pytest.mark.parametrize(
    "settings",
    [
        {"retry": {"enabled": True, "max_attempts": 6}},
        {"retry": {"enabled": True, "max_attempts": 0}},
        {"retry": {"enabled": True, "backoff_seconds": 61}},
        {"on_error": "ignore"},
        {"timeout_seconds": 0},
        {"paused": True},
        {"retry": {"enabled": True, "jitter": True}},
    ],
)
def test_settings_shape_is_strict(wf, settings):
    paths = {path for _, path in _issues(wf, _call_then_after(**settings))}
    assert any(path.startswith("nodes[1].settings") for path in paths), paths


def test_catalogue_says_which_settings_each_kind_takes(wf):
    catalog = {entry["kind"]: entry for entry in wf.catalog.node_catalog()}
    assert catalog["llm"]["settings"] == {
        "retry": True, "onError": ["stop", "continue", "error_path"],
        "timeout": {"default": 60.0, "max": 120.0}, "disabled": True,
    }
    assert catalog["code"]["settings"]["timeout"] == {"default": 30, "max": 120}
    assert catalog["tool"]["settings"]["timeout"] == {"default": 60.0, "max": 300.0}
    assert catalog["set"]["settings"] == {
        "retry": False, "onError": ["stop", "continue", "error_path"], "timeout": None, "disabled": True,
    }
    assert catalog["router"]["settings"]["onError"] == ["stop", "error_path"]
    for kind in ("trigger.manual", "trigger.schedule", "end", "approval", "loop", "join"):
        assert catalog[kind]["settings"] == {"retry": False, "onError": ["stop"], "timeout": None, "disabled": False}
    assert {entry["errorBranch"] for entry in catalog.values()} == {"error"}
    for kind in ("llm", "tool", "code", "fetch"):
        assert "timeout_seconds" not in catalog[kind]["configSchema"]["properties"]


# -- legacy timeout + normalisation ---------------------------------------------------


def test_legacy_config_timeout_moves_into_settings(wf):
    node = wf.spec.NodeSpec.model_validate(
        {"id": "call", "kind": "fetch", "config": {"url": "https://a.example", "timeout_seconds": 10}}
    )
    assert node.config == {"url": "https://a.example"}
    assert node.settings.timeout_seconds == 10
    # A setting already there wins; the legacy key is dropped either way.
    node = wf.spec.NodeSpec.model_validate(
        {"id": "call", "kind": "fetch", "config": {"url": "https://a.example", "timeout_seconds": 10},
         "settings": {"timeout_seconds": 20}}
    )
    assert node.config == {"url": "https://a.example"} and node.settings.timeout_seconds == 20


def test_normalized_spec_carries_default_settings(wf):
    raw = _call_then_after()
    raw["nodes"][1]["config"]["timeout_seconds"] = 12
    normalized = wf.spec.normalize_spec(raw)
    call = normalized["nodes"][1]
    assert "timeout_seconds" not in call["config"]
    assert call["settings"] == {
        "retry": {"enabled": False, "max_attempts": 3, "backoff_seconds": 5},
        "on_error": "stop",
        "timeout_seconds": 12.0,
        "disabled": False,
    }
    assert normalized["nodes"][0]["settings"]["disabled"] is False
    # Normalising again changes nothing (what the publish compare relies on).
    assert wf.spec.canonical_json(wf.spec.normalize_spec(normalized)) == wf.spec.canonical_json(normalized)


@pytest.mark.asyncio
async def test_a_legacy_llm_timeout_still_limits_the_call(wf, monkeypatch):
    llm = importlib.import_module("harness.workflows.nodes.llm")
    spec = wf.spec.WorkflowSpec.model_validate(_spec(
        [_node("start", "trigger.manual"), _node("ask", "llm", {"prompt": "x", "timeout_seconds": 7})],
        [_edge("start", "ask")],
    ))
    node = llm.LlmNode(spec.node("ask"), spec)
    assert node.effective_timeout() == 7
    assert llm.LlmNode(wf.spec.NodeSpec(id="b", kind="llm", config={"prompt": "x"}), spec).effective_timeout() == 60.0


# -- strict (publish) ---------------------------------------------------------------


def test_publish_warns_about_a_turned_off_step(wf):
    raw = _call_then_after(disabled=True)
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is not None
    warnings = [i for i in issues if i.path == "nodes[1].settings.disabled"]
    assert len(warnings) == 1 and warnings[0].severity == "warning"
