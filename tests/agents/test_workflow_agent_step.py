"""Workflow engine — plan 50 R9: the ``agent`` step, ``trigger.workflow``, the
schedule's ``missed`` policy, the owner's MCP tools in the Tool step's picker
and the strict rule for agent steps.

The agent is faked at the step's seam (``agent_step.build_agent`` /
``agent_step.mcp_tools_for``): a scripted agent whose first leg streams text
and a tool call and then stops on an approval gate, and whose resume leg
finishes. What is pinned:

* the agent's events come out nested (``executionId <step>#1/agent``,
  ``parentExecutionId <step>#1``), its run-level frames do not;
* an approval gate parks the workflow run on ``workflow.agent_approval``, the
  resume reaches the agent keyed by its interrupt id, and a second pause after
  that is answered with the second decision (not the first one again);
* the agent is built headless on the owner's context (approval mode, tool
  choices, overrides, ``workflow_run_id``), and a provider the run has no key
  for fails the step before it starts;
* an agent id the bridge did not resolve fails closed.
"""
from __future__ import annotations

import contextlib
import importlib
import json
from types import SimpleNamespace

import pytest
from langgraph.checkpoint.memory import InMemorySaver

AGENT_ID = "6f1d2c3b-0000-4000-8000-000000000001"
GATE_1 = "a" * 32
GATE_2 = "b" * 32


@pytest.fixture
def wf(agents_service):
    return SimpleNamespace(
        validator=importlib.import_module("harness.workflows.validator"),
        strict=importlib.import_module("harness.workflows.strict"),
        catalog=importlib.import_module("harness.workflows.catalog"),
        compiler=importlib.import_module("harness.workflows.compiler"),
        runner=importlib.import_module("harness.workflows.runner"),
        step=importlib.import_module("harness.workflows.nodes.agent_step"),
        credentials=importlib.import_module("harness.models.credentials"),
        sessions=importlib.import_module("utils.mcp_sessions"),
        schema=importlib.import_module("schema.workflows"),
    )


def _sse(*events: dict) -> bytes:
    return b"".join(f"data: {json.dumps(e)}\n\n".encode() for e in events)


class FakeAgent:
    """A scripted agent: each leg streams its frames and leaves the state given."""

    def __init__(self, legs: list[dict], required: set[str] | None = None) -> None:
        self.legs = list(legs)
        self.required = required or set()
        self.state = SimpleNamespace(values={}, next=(), interrupts=[])
        self.commands: list = []
        self.payloads: list = []
        self.tools = None
        self.run_config = {"configurable": {"thread_id": "agent-thread"}}
        self.compiled = SimpleNamespace(aget_state=self._aget_state)

    async def _aget_state(self, _config):
        return self.state

    def required_providers(self) -> set[str]:
        return self.required

    def attach_tools(self, tools) -> None:
        self.tools = list(tools)

    async def ensure_built(self) -> None:
        return None

    async def astream(self, payload, *, command=None):
        self.payloads.append(payload)
        self.commands.append(command)
        leg = self.legs.pop(0)
        yield _sse(*leg["frames"])
        self.state = SimpleNamespace(
            values={"messages": leg.get("messages", [])},
            next=("tools",) if leg.get("interrupts") else (),
            interrupts=leg.get("interrupts", []),
        )


def _gate(gate_id: str, tool: str) -> SimpleNamespace:
    return SimpleNamespace(id=gate_id, value={
        "action_requests": [{"name": tool, "args": {"to": "ops"}, "description": "Send it"}],
        "review_configs": [{"action_name": tool, "allowed_decisions": ["approve", "reject"]}],
    })


FIRST_LEG = {
    "frames": [
        {"type": "RUN_STARTED", "threadId": "x", "runId": "y"},
        {"type": "TEXT_MESSAGE_START", "messageId": "m1", "role": "assistant"},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "m1", "delta": "Looking"},
        {"type": "TEXT_MESSAGE_END", "messageId": "m1"},
        {"type": "TOOL_CALL_START", "toolCallId": "c1", "toolCallName": "send_email"},
        {"type": "CUSTOM", "name": "HITL_INTERRUPT", "value": {"thread_id": "x"}},
        {"type": "CUSTOM", "name": "CHECKPOINT_COMMITTED", "value": {}},
    ],
    "interrupts": [_gate(GATE_1, "send_email")],
    "messages": [{"type": "ai", "content": "Looking"}],
}
DONE_LEG = {
    "frames": [
        {"type": "TOOL_CALL_RESULT", "toolCallId": "c1", "messageId": "r1", "content": "sent"},
        {"type": "TEXT_MESSAGE_START", "messageId": "m2", "role": "assistant"},
        {"type": "TEXT_MESSAGE_CONTENT", "messageId": "m2", "delta": "Done."},
        {"type": "TEXT_MESSAGE_END", "messageId": "m2"},
        {"type": "RUN_FINISHED", "threadId": "x", "runId": "y"},
    ],
    "messages": [{"type": "ai", "content": "Looking"}, {"type": "ai", "content": [{"type": "text", "text": "Done."}]}],
}


def _spec(config: dict, *, before: list[dict] | None = None) -> dict:
    nodes = [{"id": "start", "kind": "trigger.manual", "config": {}}, *(before or [])]
    nodes += [{"id": "ask", "kind": "agent", "config": config}, {"id": "done", "kind": "end", "config": {}}]
    chain = [n["id"] for n in nodes]
    edges = [{"id": f"e{i}", "source": a, "target": b} for i, (a, b) in enumerate(zip(chain, chain[1:]))]
    inputs = [{"name": "topic", "type": "string", "required": False, "default": "the inbox"}]
    return {"version": 1, "name": "agent step", "inputs": inputs, "nodes": nodes, "edges": edges}


def _config(**extra) -> dict:
    return {"agent_id": AGENT_ID, "prompt": "Triage {{input.topic}}", "context": {"mode": "none"}, **extra}


TARGETS = {AGENT_ID: {"slug": "triager", "kind": "custom", "name": "Triager",
                      "tool_config": {"approvals": {"srv/send_email": True}},
                      "model_overrides": {"main": "openai:gpt-5"}}}


def _parse(frames: list[bytes]) -> list[dict]:
    return [json.loads(line[5:].strip()) for frame in frames
            for line in frame.decode("utf-8").splitlines() if line.startswith("data:")]


@pytest.fixture
def harness(wf, monkeypatch):
    """The fake agent wired in; ``built`` records each build's target and config."""
    state = SimpleNamespace(agent=None, built=[])

    async def build(target, run, config):
        state.built.append((target, run, config))
        return state.agent

    @contextlib.asynccontextmanager
    async def tools(run):
        yield SimpleNamespace(tools=["mcp-tool"], entries=[], available=True)

    monkeypatch.setattr(wf.step, "build_agent", build)
    monkeypatch.setattr(wf.step, "mcp_tools_for", tools)
    return state


async def _run(wf, compiled, *, run_id="run-1", resume=None, targets=None):
    prepared = await wf.runner.prepare_run(
        compiled, run_id=run_id, thread_id="t1", owner_user_id="u1", workflow_id="w1", version_no=1,
        inputs={}, resume=resume, store=None, agent_steps=TARGETS if targets is None else targets,
    )
    return _parse([frame async for frame in prepared.stream()])


def _compiled(wf, raw: dict):
    spec, issues = wf.validator.validate_spec(raw)
    assert issues == [], [i.as_dict() for i in issues]
    return wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver())


def _of(events: list[dict], name: str) -> list[dict]:
    return [e for e in events if e.get("name") == name]


# -- catalogue + validation ------------------------------------------------------------


def test_catalogue_entry_of_the_agent_step(wf):
    entry = {e["kind"]: e for e in wf.catalog.node_catalog()}["agent"]
    props = entry["configSchema"]["properties"]
    assert entry["group"] == "ai" and entry["available"] is True and entry["pinnable"] is True
    assert props["agent_id"]["x-widget"] == "agent"
    assert props["context"]["x-widget"] == "context"
    assert props["approval_mode"]["enum"] == ["always_ask", "ask_changes", "ask_selected", "autopilot"]
    assert props["approval_mode"]["default"] == "ask_changes"
    assert set(entry["configSchema"]["required"]) == {"agent_id", "prompt"}
    assert entry["settings"] == {"retry": False, "onError": ["stop", "continue", "error_path"],
                                 "timeout": {"default": 300.0, "max": 900.0}, "disabled": True}


def test_agent_step_refuses_retry_and_a_long_timeout(wf):
    raw = _spec(_config())
    raw["nodes"][1]["settings"] = {"timeout_seconds": 900}
    assert wf.validator.validate_spec(raw)[1] == []
    raw["nodes"][1]["settings"] = {"retry": {"enabled": True, "max_attempts": 2, "backoff_seconds": 1}}
    spec, issues = wf.validator.validate_spec(raw)
    assert spec is None and "can't retry" in " ".join(i.message for i in issues)
    # every other kind keeps its own (lower) cap under the spec-wide 900 s bound
    llm = {"id": "x", "kind": "llm", "config": {"prompt": "hi"}, "settings": {"timeout_seconds": 900}}
    spec, issues = wf.validator.validate_spec(_spec(_config(), before=[llm]))
    assert spec is None and "at most 120 s for LLM" in " ".join(i.message for i in issues)


def test_strict_warns_on_an_agent_that_may_act_unasked(wf):
    def warnings(raw):
        spec, _ = wf.validator.validate_spec(raw)
        return [i for i in wf.strict.strict_issues(spec) if i.severity == "warning"]

    assert warnings(_spec(_config())) == []  # ask_changes asks before changes
    assert warnings(_spec(_config(approval_mode="always_ask"))) == []
    found = warnings(_spec(_config(approval_mode="autopilot")))
    assert len(found) == 1 and found[0].node_id == "ask" and "approval mode" in found[0].message
    gated = _spec(_config(approval_mode="autopilot"),
                  before=[{"id": "ok", "kind": "approval", "config": {"message": "Go?"}}])
    gated["edges"][1]["branch"] = "approved"
    gated["nodes"].append({"id": "no", "kind": "end", "config": {}})
    gated["edges"].append({"id": "rej", "source": "ok", "target": "no", "branch": "rejected"})
    assert warnings(gated) == []


# -- running ---------------------------------------------------------------------------


async def test_agent_step_nests_events_parks_on_approval_and_resumes(wf, harness):
    harness.agent = FakeAgent([FIRST_LEG, DONE_LEG])
    compiled = _compiled(wf, _spec(_config(approval_mode="ask_selected")))
    events = await _run(wf, compiled)

    nested = [e for e in events if e["workflow"]["executionId"] == "ask#1/agent"]
    assert [e["type"] for e in nested] == [
        "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END", "TOOL_CALL_START",
    ]
    for event in nested:
        assert event["workflow"]["parentExecutionId"] == "ask#1"
        assert event["workflow"]["nodeId"] == "ask"
        assert event["workflow"]["agent"] == {"agentId": AGENT_ID, "name": "Triager"}
    # the agent's own run-level frames are not forwarded
    assert not [e for e in nested if e["type"].startswith("RUN_")]
    interrupts = _of(events, "HITL_INTERRUPT")
    assert len(interrupts) == 1
    value = interrupts[0]["value"]["interrupt"]["value"]
    assert value["type"] == "workflow.agent_approval"
    assert value["message"] == "Triager wants to use send_email."
    assert value["payload"]["actions"] == [{"name": "send_email", "args": {"to": "ops"}, "description": "Send it"}]
    assert value["agentInterruptIds"] == [GATE_1]
    assert not [e for e in events if e["type"] in ("RUN_FINISHED", "RUN_ERROR")]

    target, run, config = harness.built[0]
    ctx = config["context"]
    assert (target.slug, target.kind) == ("triager", "custom")
    assert ctx["interactive"] is False and ctx["approval_mode"] == "ask_selected"
    assert ctx["agent_owner_id"] == "u1" and ctx["user_id"] == "u1"
    assert ctx["workflow_run_id"] == "run-1" and ctx["model_overrides"] == {"main": "openai:gpt-5"}
    assert ctx["tool_config"] == {"approvals": {"srv/send_email": True}}
    assert config["run_config"]["configurable"]["thread_id"] == "t1:ask:1"
    assert harness.agent.payloads[0]["messages"][0]["content"] == "Triage the inbox"
    assert harness.agent.tools == ["mcp-tool"]

    events = await _run(wf, compiled, run_id="run-1b", resume=wf.runner.ResumeDecision("reject", "not now"))
    command = harness.agent.commands[-1]
    assert command.resume == {GATE_1: {"decisions": [{"type": "reject", "message": "not now"}]}}
    output = _of(events, "workflow.node_output")
    ask = next(o for o in output if o["workflow"]["nodeId"] == "ask")["value"]
    assert ask["output"] == {"text": "Done.", "agentId": AGENT_ID, "agent": "Triager"}
    assert ask["error"] is None
    assert events[-1]["type"] == "RUN_FINISHED"
    # the resumed leg built the agent again but never re-sent the prompt
    assert len(harness.agent.payloads) == 2 and harness.agent.commands[0] is None


async def test_a_second_pause_gets_the_second_answer(wf, harness):
    second_gate = {**DONE_LEG, "frames": DONE_LEG["frames"][:1], "interrupts": [_gate(GATE_2, "delete_row")],
                   "messages": []}
    harness.agent = FakeAgent([FIRST_LEG, second_gate, DONE_LEG])
    compiled = _compiled(wf, _spec(_config()))
    await _run(wf, compiled)
    events = await _run(wf, compiled, run_id="r2", resume=wf.runner.ResumeDecision("approve"))
    interrupt = _of(events, "HITL_INTERRUPT")[0]["value"]["interrupt"]["value"]
    assert interrupt["agentInterruptIds"] == [GATE_2] and "delete_row" in interrupt["message"]
    events = await _run(wf, compiled, run_id="r3", resume=wf.runner.ResumeDecision("reject"))
    first, second = harness.agent.commands[1], harness.agent.commands[2]
    assert first.resume == {GATE_1: {"decisions": [{"type": "approve"}]}}
    assert second.resume == {GATE_2: {"decisions": [{"type": "reject", "message": "User rejected this action."}]}}
    assert events[-1]["type"] == "RUN_FINISHED"


async def test_an_unresolved_agent_fails_closed(wf, harness):
    harness.agent = FakeAgent([DONE_LEG])
    compiled = _compiled(wf, _spec(_config()))
    events = await _run(wf, compiled, targets={})
    ask = next(o for o in _of(events, "workflow.node_output") if o["workflow"]["nodeId"] == "ask")["value"]
    assert ask["error"]["code"] == "agent_unavailable"
    assert harness.built == [] and events[-1]["type"] == "RUN_ERROR"


async def test_a_missing_provider_key_fails_before_the_agent_runs(wf, harness):
    harness.agent = FakeAgent([DONE_LEG], required={"anthropic"})
    compiled = _compiled(wf, _spec(_config()))
    with wf.credentials.credentials_bound(wf.credentials.ProviderCredentials.from_mapping({"openai": "sk-test"})):
        events = await _run(wf, compiled)
    ask = next(o for o in _of(events, "workflow.node_output") if o["workflow"]["nodeId"] == "ask")["value"]
    assert ask["error"]["code"] == "provider_key_missing"
    assert harness.agent.payloads == []


async def test_an_agent_error_fails_the_step(wf, harness):
    failing = {"frames": [{"type": "RUN_ERROR", "message": "boom", "code": "run_failed"}], "messages": []}
    harness.agent = FakeAgent([failing])
    compiled = _compiled(wf, _spec(_config()))
    events = await _run(wf, compiled)
    ask = next(o for o in _of(events, "workflow.node_output") if o["workflow"]["nodeId"] == "ask")["value"]
    assert ask["error"] == {"code": "agent_failed", "message": "The agent failed."}


# -- trigger.workflow ---------------------------------------------------------------------


def _triggered(config: dict, inputs: list[dict] | None = None) -> dict:
    return {
        "version": 1, "name": "after", "inputs": inputs or [],
        "nodes": [{"id": "start", "kind": "trigger.workflow", "config": config},
                  {"id": "done", "kind": "end", "config": {}}],
        "edges": [{"id": "e1", "source": "start", "target": "done"}],
    }


def test_trigger_workflow_catalogue_and_inputs_rule(wf):
    entry = {e["kind"]: e for e in wf.catalog.node_catalog()}["trigger.workflow"]
    props = entry["configSchema"]["properties"]
    assert entry["isTrigger"] is True and entry["group"] == "trigger"
    assert props["workflow_id"]["x-widget"] == "workflow"
    assert props["on"]["enum"] == ["succeeded", "failed", "either"] and props["on"]["default"] == "succeeded"
    required = [{"name": "topic", "type": "string", "required": True}]
    spec, issues = wf.validator.validate_spec(_triggered({"workflow_id": "src-1"}, required))
    assert spec is None and "required input 'topic'" in issues[0].message
    spec, issues = wf.validator.validate_spec(_triggered({"workflow_id": "src-1", "enabled": False}, required))
    assert issues == []


async def test_trigger_workflow_reports_its_source(wf):
    spec, _ = wf.validator.validate_spec(_triggered({"workflow_id": "src-1", "on": "either"}))
    compiled = wf.compiler.compile_workflow(spec, checkpointer=InMemorySaver())
    source = {"workflowId": "src-1", "runId": "run-src", "status": "failed", "output": {"n": 1}}
    prepared = await wf.runner.prepare_run(
        compiled, run_id="r", thread_id="t", owner_user_id="u1", workflow_id="w2", version_no=1,
        inputs={}, resume=None, store=None,
        trigger=wf.runner.RunTrigger(kind="workflow", fired_at="2026-12-14T10:00:00Z", source=source),
    )
    events = _parse([frame async for frame in prepared.stream()])
    out = next(o for o in _of(events, "workflow.node_output") if o["workflow"]["nodeId"] == "start")["value"]
    assert out["output"] == {"trigger": "workflow", "firedAt": "2026-12-14T10:00:00Z", "inputs": {},
                             "source": source}


def test_run_request_takes_a_trigger_source_only_for_a_workflow_fire(wf):
    base = {"run_id": "r1", "thread_id": "t1", "owner_user_id": "u1", "workflow_id": "w1"}
    source = {"workflow_id": "src", "run_id": "run-src", "status": "succeeded", "output": "x" * 70000}
    req = wf.schema.WorkflowRunRequest(**base, trigger_kind="workflow", trigger_source=source)
    assert req.trigger_source.output is None  # too large to pass on
    with pytest.raises(ValueError):
        wf.schema.WorkflowRunRequest(**base, trigger_kind="manual", trigger_source=source)
    with pytest.raises(ValueError):
        wf.schema.WorkflowRunRequest(**base, mode="test", snapshot_id="0" * 8 + "-0000-4000-8000-" + "0" * 12,
                                     trigger_kind="workflow")


# -- the Tool step's picker with the owner's MCP tools --------------------------------------


async def test_tool_catalog_lists_the_owner_s_mcp_tools(wf, monkeypatch):
    seen = {}

    def bound(name, description, schema, read_only=None):
        tool = SimpleNamespace(name=name, description=description,
                               metadata={"readOnlyHint": read_only} if read_only is not None else {})
        return wf.sessions.McpBoundTool(
            tool=tool, definition=SimpleNamespace(description=description, inputSchema=schema),
            key=f"srv/{name}", server_id="srv", kind="remote",
        )

    @contextlib.asynccontextmanager
    async def sessions(bundle, *, owner=None):
        seen["owner"], seen["bundle"] = owner, bundle
        yield wf.sessions.McpRunTools(
            entries=[
                bound("srv_search", "Find\n\nissues  " + "x" * 2000, {"type": "object", "properties": {"q": {}}},
                      read_only=True),
                bound("srv_delete", "Delete", {"type": "object", "properties": {"blob": {"description": "y" * 40000}}}),
            ],
            outcomes={"srv": "ok", "down": "timeout"},
        )

    monkeypatch.setattr(wf.catalog, "open_mcp_sessions", sessions)
    bundle = wf.schema.WorkflowToolsRequest.model_validate({
        "owner_user_id": "u1",
        "mcp_access": {"servers": [{"id": "srv", "kind": "remote", "url": "https://mcp.test/mcp"}]},
    }).mcp_access
    catalog = await wf.catalog.owner_tool_catalog("u1", bundle)
    assert seen["owner"] == "u1"
    assert catalog["mcpAvailable"] is True
    assert catalog["servers"] == [{"id": "srv", "status": "ok"}, {"id": "down", "status": "timeout"}]
    mcp = {t["name"]: t for t in catalog["tools"] if t["source"] == "mcp"}
    assert mcp["srv_search"]["server"] == "srv" and mcp["srv_search"]["category"] == "read"
    assert len(mcp["srv_search"]["description"]) == 1000 and "\n" not in mcp["srv_search"]["description"]
    assert mcp["srv_delete"]["category"] == "destructive"
    assert mcp["srv_delete"]["inputSchema"] == {"type": "object"}  # oversized server schema
    assert [t["name"] for t in catalog["tools"] if t["source"] == "native"] == ["search_past_conversations"]
    wf.schema.WorkflowTools.model_validate(catalog)


async def test_tool_catalog_without_a_bundle_is_native_only(wf):
    catalog = await wf.catalog.owner_tool_catalog("u1", None)
    assert catalog["mcpAvailable"] is False and catalog["servers"] == []
    assert {t["source"] for t in catalog["tools"]} == {"native"}


async def test_tools_route_takes_the_bundle_in_the_body(wf, client, internal_headers, monkeypatch):
    router = importlib.import_module("router.workflows")
    captured = {}

    async def fake(owner, bundle):
        captured["owner"], captured["servers"] = owner, [s.id for s in bundle.servers]
        return {"mcpAvailable": True, "tools": [], "servers": [{"id": "srv", "status": "ok"}]}

    monkeypatch.setattr(router, "owner_tool_catalog", fake)
    body = {
        "owner_user_id": "u1",
        "mcp_access": {"servers": [{"id": "srv", "kind": "remote", "url": "https://mcp.test/mcp",
                                    "headers": {"Authorization": "Bearer secret"}}]},
    }
    assert (await client.post("/workflows/tools", json=body)).status_code == 403
    response = await client.post("/workflows/tools", json=body, headers=internal_headers)
    assert response.status_code == 200, response.text
    assert captured == {"owner": "u1", "servers": ["srv"]}
    assert "secret" not in response.text
