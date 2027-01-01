"""Paths into a step's output: what each kind declares, and what strict validation says.

Pinned:

* the exact live failure: ``nodes.weather.output.current.temperature_2m`` on a
  Fetch step is an error that names the step, the field, the fields there are
  and the ``.body`` path meant;
* each kind's declared output is the output its ``run`` really builds (one run
  through every kind), so the declaration cannot drift from the engine;
* every path reported as an error is one the engine fails on, in that same run;
* what cannot be known stays silent: a fetched body, a tool's or a script's
  result, a schema using ``$ref`` / ``anyOf``, a turned-off step, variables;
* ``exists`` / ``empty`` rules and fields an open LLM schema does not name are
  warnings, never blockers;
* only the strict rules report it: ``validate_spec`` (what a run start and a
  test run check) accepts the same spec, so a live workflow keeps running.
"""
from __future__ import annotations

import contextlib
import importlib
import json
from itertools import pairwise
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from langchain_core.messages import AIMessageChunk
from langgraph.checkpoint.memory import InMemorySaver

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "workflows"
MODEL = "openai:gpt-4o-mini"
CLOSED = {"type": "object", "properties": {"urgent": {"type": "boolean"}, "who": {"type": "object"}},
          "additionalProperties": False}


@pytest.fixture
def wf(agents_service, monkeypatch):
    filesystem = agents_service.settings_module.settings.filesystem
    monkeypatch.setattr(filesystem, "sandbox_execution_enabled", True)
    monkeypatch.setattr(filesystem, "sandbox_runner_url", "http://sandbox_runner:8090")
    names = ("strict", "validator", "compiler", "runner", "nodes", "catalog", "templating", "errors",
             "output_shape", "ssrf")
    kinds = ("fetch", "llm", "tool", "code_step", "agent_step", "approval", "wait", "base")
    return SimpleNamespace(
        **{name: importlib.import_module(f"harness.workflows.{name}") for name in names},
        **{f"{name}_node": importlib.import_module(f"harness.workflows.nodes.{name}") for name in kinds},
        examples=importlib.import_module("harness.tools.workflow_builder.examples"),
    )


# -- helpers -----------------------------------------------------------------------


def _node(node_id: str, kind: str, config: dict | None = None, **extra) -> dict:
    return {"id": node_id, "kind": kind, "config": config or {}, **extra}


def _llm(node_id: str = "sort", **config) -> dict:
    return _node(node_id, "llm", {"model": MODEL, "prompt": "Sort it", **config})


def _fetch(node_id: str = "weather", **config) -> dict:
    return _node(node_id, "fetch", {"url": "https://api.acme.test/now", **config})


def _flow(*steps: dict, outputs: dict | None = None, trigger: dict | None = None, inputs: list | None = None) -> dict:
    """Trigger → steps in order → end returning ``outputs``."""
    nodes = [trigger or _node("start", "trigger.manual"), *steps, _node("done", "end", {"outputs": outputs or {}})]
    edges = [{"id": f"e{i}", "source": a["id"], "target": b["id"]} for i, (a, b) in enumerate(pairwise(nodes))]
    return {"version": 1, "name": "Flow", "inputs": inputs or [], "nodes": nodes, "edges": edges}


def _reading(path: str, *steps: dict, **kwargs) -> dict:
    return _flow(*steps, outputs={"value": "{{" + path + "}}"}, **kwargs)


def _issues(wf, raw: dict, severity: str) -> list:
    """The strict issues of one severity, on a spec the base validator accepts."""
    spec, base = wf.validator.validate_spec(raw)
    assert spec is not None, [i.as_dict() for i in base]
    return [i for i in wf.strict.strict_issues(spec) if i.severity == severity]


def _rule_flow(path: str, op: str, *steps: dict) -> dict:
    """The steps, then a condition on ``path`` whose two branches end the run."""
    raw = _flow(*steps, _node("check", "condition", {"rules": [{"path": path, "op": op, "value": 1}]}))
    raw["edges"][-1]["branch"] = "true"
    raw["nodes"].append(_node("other", "end"))
    raw["edges"].append({"id": "no", "source": "check", "target": "other", "branch": "false"})
    return raw


# -- the live failure -----------------------------------------------------------------


def test_a_fetch_field_read_without_body_is_an_error_that_says_where_it_is(wf):
    raw = _reading("nodes.weather.output.current.temperature_2m", _fetch())
    spec, issues = wf.strict.validate_strict(raw)
    assert spec is None
    [issue] = issues
    assert (issue.node_id, issue.path, issue.severity) == ("done", "nodes[2].config", "error")
    assert issue.message == (
        "'nodes.weather.output.current.temperature_2m' does not exist: 'nodes.weather.output' (HTTP request) has no "
        "field 'current'. Its fields are: status, ok, url, contentType, body. "
        "Did you mean 'nodes.weather.output.body.current.temperature_2m'?"
    )
    fixed = _reading("nodes.weather.output.body.current.temperature_2m", _fetch())
    spec, issues = wf.strict.validate_strict(fixed)
    assert spec is not None and issues == []


def test_a_saved_or_running_workflow_with_such_a_path_is_still_accepted(wf):
    """Run start and test runs use the base validator: a live version is not refused."""
    raw = _reading("nodes.weather.output.current", _fetch())
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is not None and issues == []


# -- each shape ------------------------------------------------------------------------


SCHEDULE = _node("start", "trigger.schedule", {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": 600}})
AFTER = _node("start", "trigger.workflow", {"workflow_id": "w-2"})
TOPIC = [{"name": "topic", "type": "string", "default": "x"}]
TOOL = _node("call", "tool", {"tool": {"source": "mcp", "name": "srv_get"}})
CODE = _node("calc", "code", {"code": "print(1)"})
AGENT = _node("helper", "agent", {"agent_id": "a-1", "prompt": "Go"})


@pytest.mark.parametrize("path, steps, kwargs, parts", [
    ("nodes.start.output.nope", [], {"inputs": TOPIC}, ["(Manual trigger)", "Its fields are: topic."]),
    ("nodes.start.output.nope", [], {}, ["It has no fields."]),
    ("nodes.start.output.topic", [], {"trigger": SCHEDULE, "inputs": TOPIC},
     ["trigger, firedAt, inputs.", "Did you mean 'nodes.start.output.inputs.topic'?"]),
    ("nodes.start.output.inputs.nope", [], {"trigger": SCHEDULE, "inputs": TOPIC}, ["Its fields are: topic."]),
    ("nodes.start.output.source.result", [], {"trigger": AFTER}, ["workflowId, runId, status, output."]),
    ("nodes.weather.output.status.code", [_fetch()], {}, ["'nodes.weather.output.status' is a single value"]),
    ("nodes.weather.output.body.now", [_fetch(response_type="text")], {}, ["'nodes.weather.output.body' is a single value"]),
    ("nodes.call.output.items.0", [TOOL], {}, ["Did you mean 'nodes.call.output.result.items.0'?"]),
    ("nodes.calc.output.total", [CODE], {},
     ["result, stdout, stderr, exitCode, durationMs.", "Did you mean 'nodes.calc.output.result.total'?"]),
    ("nodes.helper.output.answer", [AGENT], {}, ["Its fields are: text, agentId, agent."]),
    ("nodes.sort.output.summary", [_llm()], {}, ["Its fields are: text, model, messages."]),
    ("nodes.sort.output.text", [_llm(output="json", json_schema=CLOSED)], {}, ["Its fields are: data, model, messages."]),
    ("nodes.sort.output.urgent", [_llm(output="json", json_schema=CLOSED)], {},
     ["Did you mean 'nodes.sort.output.data.urgent'?"]),
    ("nodes.sort.output.data.nope", [_llm(output="json", json_schema=CLOSED)], {}, ["Its fields are: urgent, who."]),
    ("nodes.sort.output.messages.last", [_llm()], {}, ["'nodes.sort.output.messages' is a list."]),
    ("nodes.sort.outputs.0.messages", [_llm()], {}, ["'nodes.sort.outputs.0' (LLM) has no field 'messages'", "text, model."]),
    ("nodes.keep.output.b", [_node("keep", "set", {"values": {"a": 1}})], {}, ["Its fields are: a."]),
    ("nodes.rest.output.seconds", [_node("rest", "wait", {"seconds": 1})], {}, ["Its fields are: waitedSeconds."]),
    ("nodes.weather.outputs.body", [_fetch()], {}, ["is the list of every run's output", "nodes.weather.outputs.0"]),
    ("nodes.weather.outputs.0.now", [_fetch()], {}, ["Did you mean 'nodes.weather.outputs.0.body.now'?"]),
])
def test_each_fixed_shape_is_held_to(wf, path, steps, kwargs, parts):
    [issue] = _issues(wf, _reading(path, *steps, **kwargs), "error")
    assert issue.node_id == "done" and issue.message.startswith(f"'{path}' does not exist: ")
    for part in parts:
        assert part in issue.message


@pytest.mark.parametrize("kind, config, branch, fields", [
    ("condition", {"rules": [{"path": "input.topic", "op": "exists"}]}, "true", "result"),
    ("router", {"cases": [{"name": "a", "rules": [{"path": "input.topic", "op": "exists"}]}]}, "a", "case"),
    ("loop", {"max_iterations": 2}, "done", "iteration, continue"),
    ("approval", {"message": "Go?"}, "approved", "decision, comment"),
])
def test_the_branching_kinds_are_held_to_theirs(wf, kind, config, branch, fields):
    raw = _reading("nodes.pick.output.nope", _node("pick", kind, config), inputs=TOPIC)
    raw["edges"][-1]["branch"] = branch
    if kind == "loop":
        raw["nodes"].append(_node("body", "wait", {"seconds": 1}))
        raw["edges"] += [{"id": "in", "source": "pick", "target": "body", "branch": "continue"},
                         {"id": "back", "source": "body", "target": "pick"}]
    messages = [i.message for i in _issues(wf, raw, "error")]
    assert any(f"has no field 'nope'. Its fields are: {fields}." in message for message in messages)


def _forked(path: str, *paths: dict) -> dict:
    """Trigger → every step of ``paths`` at once → join ``all`` → end reading ``path``."""
    nodes = [_node("start", "trigger.manual"), *paths, _node("all", "join"),
             _node("done", "end", {"outputs": {"v": "{{" + path + "}}"}})]
    edges = [{"id": f"a{i}", "source": "start", "target": p["id"]} for i, p in enumerate(paths)]
    edges += [{"id": f"b{i}", "source": p["id"], "target": "all"} for i, p in enumerate(paths)]
    edges.append({"id": "c", "source": "all", "target": "done"})
    return {"version": 1, "name": "Forked", "inputs": [], "nodes": nodes, "edges": edges}


@pytest.mark.parametrize("path, part", [
    ("nodes.all.output.nope", "Its fields are: weather, sort."),
    ("nodes.all.output.weather.current", "Its fields are: status, ok, url, contentType, body."),
    ("nodes.all.output.sort.text", "'nodes.all.output.sort' is a single value"),  # a join passes on the answer itself
])
def test_a_join_is_held_to_what_its_paths_pass_on(wf, path, part):
    [issue] = _issues(wf, _forked(path, _fetch(), _llm()), "error")
    assert part in issue.message


# -- what must stay silent ---------------------------------------------------------------


REF_SCHEMA = {"type": "object", "properties": {"item": {"$ref": "#/$defs/item"}},
              "$defs": {"item": {"type": "object", "properties": {"id": {}}, "additionalProperties": False}}}
ANY_SCHEMA = {"type": "object", "anyOf": [{"properties": {"a": {}}}, {"properties": {"b": {}}}]}


@pytest.mark.parametrize("path, steps", [
    ("nodes.weather.output", [_fetch()]),
    ("nodes.weather.output.body.anything.0.deeper", [_fetch()]),
    ("nodes.weather.output.body", [_fetch(response_type="text")]),
    ("nodes.weather.outputs", [_fetch()]),
    ("nodes.weather.outputs.0.status", [_fetch()]),
    ("nodes.weather.error.message", [_fetch()]),
    ("nodes.call.output.result.anything.0", [TOOL]),
    ("nodes.calc.output.result.anything", [CODE]),
    ("nodes.sort.output.data.who.name", [_llm(output="json", json_schema=CLOSED)]),
    ("nodes.sort.output.data.item.whatever", [_llm(output="json", json_schema=REF_SCHEMA)]),
    ("nodes.sort.output.data.whatever", [_llm(output="json", json_schema=ANY_SCHEMA)]),
    ("nodes.sort.output.messages.0.content", [_llm()]),
    ("nodes.keep.output.a.deep", [_node("keep", "set", {"values": {"a": "{{input.topic}}"}})]),
    ("state.a.deep", [_node("keep", "set", {"values": {"a": "{{input.topic}}"}})]),
])
def test_what_cannot_be_known_is_not_reported(wf, path, steps):
    raw = _reading(path, *steps, inputs=TOPIC)
    found = [i.message for severity in ("error", "warning") for i in _issues(wf, raw, severity) if path in i.message]
    assert found == []


def test_a_turned_off_step_passes_on_anything_and_reads_nothing(wf):
    off = {"disabled": True}
    source_off = _reading("nodes.weather.output.topic", _fetch() | {"settings": off}, inputs=TOPIC)
    assert _issues(wf, source_off, "error") == []
    joined = _forked("nodes.all.output.weather.topic", _fetch() | {"settings": off}, _llm())
    assert _issues(wf, joined, "error") == []
    reader = _node("keep", "set", {"values": {"t": "{{nodes.weather.output.current}}"}}, settings=off)
    assert _issues(wf, _flow(_fetch(), reader), "error") == []


def test_a_rule_fails_on_a_missing_path_unless_its_operator_answers_for_one(wf):
    path = "nodes.weather.output.current"
    [issue] = _issues(wf, _rule_flow(path, "eq", _fetch()), "error")
    assert issue.node_id == "check" and "Did you mean 'nodes.weather.output.body.current'?" in issue.message
    for op in ("exists", "empty"):
        raw = _rule_flow(path, op, _fetch())
        assert _issues(wf, raw, "error") == []
        [warning] = _issues(wf, raw, "warning")
        assert warning.node_id == "check" and path in warning.message
    assert _issues(wf, _rule_flow("nodes.weather.output.body.current", "eq", _fetch()), "error") == []


def test_a_field_an_open_llm_schema_does_not_name_is_only_a_warning(wf):
    """The schema allows extra fields, so the model may still return it."""
    step = _llm(output="json", json_schema={"type": "object", "properties": {"urgent": {"type": "boolean"}}})
    path = "nodes.sort.output.data.summary"
    spec, issues = wf.strict.validate_strict(_reading(path, step))
    assert spec is not None
    assert [(i.severity, i.message) for i in issues] == [(
        "warning",
        f"'{path}' may be missing: the schema of 'nodes.sort.output.data' does not name 'summary'. "
        "Its fields are: urgent.",
    )]
    assert _issues(wf, _rule_flow(path, "exists", step), "warning") == []


def test_the_example_workflows_have_no_such_issue(wf):
    files = sorted(FIXTURES.glob("*.json"))
    assert files
    for file in files:
        spec, issues = wf.strict.validate_strict(json.loads(file.read_text(encoding="utf-8")))
        assert spec is not None and issues == [], file.name


# -- what the builder reads ----------------------------------------------------------------


def test_the_catalogue_says_what_every_kind_returns(wf):
    catalog = {entry["kind"]: entry["output"] for entry in wf.catalog.node_catalog()}
    for kind, output in catalog.items():
        assert output["fields"] or output["note"], kind
        assert output["resultField"] is None or output["resultField"] in output["fields"], kind
    assert list(catalog["fetch"]["fields"]) == ["status", "ok", "url", "contentType", "body"]
    assert catalog["fetch"]["resultField"] == "body"


def test_the_builders_examples_read_paths_that_exist(wf):
    """The model copies an example's paths, so each must be one the named kind has."""
    configs = {"tool": TOOL["config"], "fetch": _fetch()["config"], "llm": _llm()["config"]}
    steps = [_node(name, kind, configs[kind]) for name, kind in wf.examples.EXAMPLE_STEPS.items()]
    spec = wf.validator.WorkflowSpec.model_validate(_flow(*steps, inputs=TOPIC))
    sources = {node.id: wf.nodes.NODE_KINDS[node.kind](node, spec) for node in spec.nodes}
    read = set()
    for kind, example in wf.examples.NODE_EXAMPLES.items():
        node = spec.nodes[0].model_copy(update={"id": "reader", "kind": kind, "config": example})
        reader = wf.nodes.NODE_KINDS[kind](node, spec)
        for ref in reader.references():
            if ref.root == "nodes":
                read.add(ref.node_id)
                assert ref.node_id in wf.examples.EXAMPLE_STEPS, kind
        assert wf.strict._output_path_issues("reader", "", reader, sources) == [], kind
    assert read == set(wf.examples.EXAMPLE_STEPS)


# -- the declarations against real runs ------------------------------------------------------


class _Model:
    """Answers every text call with "Hi" and every JSON call with one object."""

    async def astream(self, _messages):
        yield AIMessageChunk(content="Hi")

    def with_structured_output(self, _schema, *, method):
        async def ainvoke(_messages):
            return {"urgent": True, "who": {}}

        return SimpleNamespace(ainvoke=ainvoke)


class _Agent:
    """An agent whose thread already holds its finished answer."""

    run_config: dict = {}  # noqa: RUF012

    def __init__(self):
        self.compiled = SimpleNamespace(aget_state=self._state)

    async def _state(self, _config):
        return SimpleNamespace(values={"messages": [{"content": "Done."}]}, next=(), interrupts=[])

    def required_providers(self):
        return set()

    def attach_tools(self, _tools):
        return None

    async def ensure_built(self):
        return None


def _every_kind() -> dict:
    """One workflow through every kind but the two other triggers."""
    nodes = [
        _node("start", "trigger.manual"), _fetch(), TOOL, _node("all", "join"), _llm(),
        _llm("judge", output="json", json_schema=CLOSED), AGENT, CODE, _node("keep", "set", {"values": {"a": 1}}),
        _node("rest", "wait", {"seconds": 1}), _node("again", "loop", {"max_iterations": 1}),
        _node("body", "set", {"values": {"b": 2}}),
        _node("check", "condition", {"rules": [{"path": "nodes.weather.output.ok", "op": "eq", "value": True}]}),
        _node("route", "router", {"cases": [{"name": "a", "rules": [{"path": "state.a", "op": "eq", "value": 1}]}]}),
        _node("ask", "approval", {"message": "Go?"}), _node("done", "end"),
    ]
    links = [("start", "weather"), ("start", "call"), ("weather", "all"), ("call", "all"), ("all", "sort"),
             ("sort", "judge"), ("judge", "helper"), ("helper", "calc"), ("calc", "keep"), ("keep", "rest"),
             ("rest", "again"), ("again", "body", "continue"), ("body", "again"), ("again", "check", "done"),
             ("check", "route", "true"), ("route", "ask", "a"), ("ask", "done", "approved")]
    edges = [{"id": f"e{i}", "source": s, "target": t, "branch": b[0] if b else None}
             for i, (s, t, *b) in enumerate(links)]
    return {"version": 1, "name": "All", "inputs": TOPIC, "nodes": nodes, "edges": edges}


@pytest.fixture
async def finished(wf, monkeypatch):
    """``(node instances, final state)`` of a real run of :func:`_every_kind`, the outside world faked."""
    async def target(_url):
        return wf.ssrf.Target(scheme="https", host="api.acme.test", port=443, addresses=("93.184.216.34",))

    async def mcp_call(_name, _args, _ctx):
        return '{"items": [1]}'

    async def execute(*_args):
        return wf.code_step_node._ExecResult(exit_code=0, stdout='{"n": 1}')

    async def no_sleep(_seconds):
        return None

    async def build(_target, _run, _config):
        return _Agent()

    @contextlib.asynccontextmanager
    async def no_mcp(_run):
        yield SimpleNamespace(tools=[])

    async def release(_agent, _run_id):
        return None

    monkeypatch.setattr(wf.ssrf, "resolve_target", target)
    monkeypatch.setattr(wf.fetch_node, "make_client", lambda _timeout: httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _request: httpx.Response(200, json={"current": {"temperature_2m": 21}}))))
    monkeypatch.setattr(wf.tool_node.ToolNode, "_call_mcp", staticmethod(mcp_call))
    monkeypatch.setattr(wf.code_step_node.CodeNode, "_exec", staticmethod(execute))
    monkeypatch.setattr(wf.wait_node, "asyncio", SimpleNamespace(sleep=no_sleep))
    monkeypatch.setattr(wf.llm_node, "make_chat_model", lambda *_args: _Model())
    monkeypatch.setattr(wf.agent_step_node, "build_agent", build)
    monkeypatch.setattr(wf.agent_step_node, "mcp_tools_for", no_mcp)
    monkeypatch.setattr(wf.agent_step_node, "release_checkpoint_unless_paused", release)
    monkeypatch.setattr(wf.approval_node, "interrupt", lambda _value: {"decision": "approve"})

    spec, issues = wf.validator.validate_spec(_every_kind())
    assert issues == [], [i.as_dict() for i in issues]
    compiled = wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver())
    prepared = await wf.runner.prepare_run(
        compiled, run_id="run-1", thread_id="t1", owner_user_id="u1", workflow_id="w1", version_no=1,
        inputs={}, resume=None, store=None, agent_steps={"a-1": {"slug": "s", "kind": "platform", "name": "S"}},
    )
    frames = [frame async for frame in prepared.stream()]
    assert b"RUN_FINISHED" in frames[-1], frames[-1]
    state = (await compiled.graph.aget_state({"configurable": {"thread_id": "t1"}})).values
    return wf.validator.build_node_instances(spec), state


@pytest.mark.asyncio
async def test_every_kind_returns_exactly_what_it_declares(wf, finished):
    instances, state = finished
    assert {i.kind for i in instances.values()} == set(wf.nodes.NODE_KINDS) - {"trigger.schedule", "trigger.workflow"}
    for node_id, instance in instances.items():
        record = state["nodes"][node_id]
        if instance.kind != "end":
            assert set(record["output"]) == set(instance.output_schema()["properties"]), node_id
            assert set(record["outputs"][-1]) == set(instance.history_schema()["properties"]), node_id
    joined, passed = state["nodes"]["all"]["output"], instances["all"].output_schema()["properties"]
    for source, value in joined.items():
        assert set(value) == set(passed[source]["properties"]), source


@pytest.mark.asyncio
async def test_a_path_is_reported_exactly_when_the_engine_fails_on_it(wf, finished):
    instances, state = finished
    paths = {
        "nodes.weather.output.current.temperature_2m": False, "nodes.weather.output.body.current.temperature_2m": True,
        "nodes.weather.output.status.x": False, "nodes.weather.outputs.body": False, "nodes.weather.outputs.0.ok": True,
        "nodes.call.output.items": False, "nodes.call.output.result.items.0": True,
        "nodes.calc.output.n": False, "nodes.calc.output.result.n": True,
        "nodes.sort.output.data": False, "nodes.sort.output.text": True, "nodes.sort.outputs.0.messages": False,
        "nodes.judge.output.urgent": False, "nodes.judge.output.data.urgent": True,
        "nodes.helper.output.answer": False, "nodes.helper.output.text": True,
        "nodes.all.output.weather.current": False, "nodes.all.output.weather.body.current": True,
        "nodes.start.output.nope": False, "nodes.start.output.topic": True, "nodes.ask.output.comment": True,
    }
    for path, resolves in paths.items():
        ref = wf.templating.parse_path(path)
        assert (wf.strict._output_path_problem(ref, instances[ref.node_id]) is None) is resolves, path
        if resolves:
            wf.templating.lookup(ref, {"nodes": state["nodes"]})
        else:
            with pytest.raises(wf.errors.TemplateError):
                wf.templating.lookup(ref, {"nodes": state["nodes"]})


@pytest.mark.asyncio
@pytest.mark.parametrize("trigger", [SCHEDULE, AFTER])
async def test_the_other_triggers_return_what_they_declare(wf, trigger):
    spec, _ = wf.validator.validate_spec(_flow(trigger=trigger, inputs=TOPIC))
    node = wf.validator.build_node_instances(spec)["start"]
    source = {"workflowId": "w-2", "runId": "r", "status": "succeeded", "output": {"a": 1}}
    run = SimpleNamespace(trigger_kind=trigger["kind"].split(".")[1], trigger_source=source, fired_at=None)
    output = (await node.run({"input": {"topic": "x"}}, SimpleNamespace(run=run))).output
    declared = node.output_schema()["properties"]
    assert set(output) == set(declared) and set(output["inputs"]) == set(declared["inputs"]["properties"])
    if "source" in output:
        assert set(output["source"]) == set(declared["source"]["properties"])


# -- the walk ----------------------------------------------------------------------------------


def test_the_walk_judges_only_what_the_schema_settles(wf):
    miss = wf.output_shape.find_miss
    closed = wf.output_shape.closed_object
    assert miss({}, ["a", "b"]) is None and miss(True, ["a"]) is None
    assert miss(closed({"a": {}}), ["b"]).fields == ("a",)
    assert miss({"properties": {"a": {}}, "additionalProperties": False}, ["b"]) is None  # no type: may be a list
    assert miss({"type": "object"}, ["b"]) is None  # names nothing, so there is nothing to hold it to
    assert miss({"type": "object", "additionalProperties": {"type": "string"}}, ["b", "c"]).reason == "value"
    assert miss({"type": ["object", "null"], "properties": {"a": {}}, "additionalProperties": False}, ["b"]).certain
    assert miss({"type": ["object", "array"]}, ["b"]) is None
    assert miss({"type": "array", "items": closed({"a": {}})}, ["0", "b"]).depth == 1
    assert miss({"type": "array"}, ["x"]).reason == "index"
