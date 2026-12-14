"""The Workflow builder agent and ``/workflow`` (agents service, plan 50 R10).

Pinned here:

* an ``agent`` command names its agent (and nothing else), runs only on it,
  and is listed with the agent's name (unavailable when the agent is gone);
* the builder registers as a hidden platform agent with one model slot and no
  default model; its tools are its own nine plus ``ask_user`` — no filesystem,
  no ``execute``, no sub-agents — and no other run can get them;
* the tools are owner-scoped: the owner and conversation come from the run
  context, a follow-up's target is adopted only when it is this
  conversation's agent draft, and a step may only name the owner's agents,
  models, tools and workflows;
* ``draft_patch`` is atomic (one bad operation changes nothing, creates
  nothing), lays the draft out after every patch, keeps the spec's caps and
  creates the draft row once (``origin='agent'``, ``status='draft'``);
* ``draft_finish`` is refused while strict errors remain, until the fix rounds
  are spent (then ``finished_with_issues``);
* the harness enforces the budget: tool calls, ask rounds, wall clock (a
  pause on ``ask_user`` does not count), output tokens, and a hard stop;
* a vague request is asked about, never answered in prose and dropped: a
  first final reply with no draft and no question becomes ``ask_user`` (what
  it does, how it starts, where results go), through a real agent graph on a
  fake model; a build that then ends without a draft reads ``done`` with no
  ``WORKFLOW_DRAFT`` (answered in chat), and only a real error reads ``failed``;
* ``WORKFLOW_BUILD`` / ``WORKFLOW_DRAFT`` go through the normalizer as CUSTOM
  events (unknown or malformed card events are dropped) and the builder's tool
  calls get no tool card;
* the internal save / discard routes and the list (the owner's agent drafts
  listed with ``unpublished_changes``); the store's SQL for them (the flag,
  and the 30-day sweep) against real Postgres when
  ``WORKFLOW_STORE_TEST_DSN`` names a maintenance database, skipped otherwise.
"""
from __future__ import annotations

import copy
import importlib
import json
import os
import uuid
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
import pytest_asyncio
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langgraph.checkpoint.memory import MemorySaver
from langgraph.errors import GraphInterrupt
from langgraph.types import Command

try:
    import psycopg
    from psycopg import conninfo, sql
    from psycopg.rows import dict_row
    from psycopg_pool import AsyncConnectionPool
except ImportError:  # the in-memory half runs without a driver
    psycopg = None

NOW = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)
OWNER = "u-owner"
OTHER = "u-other"
CONV = "c-1"


@pytest.fixture
def m(agents_service):
    """The modules under test, loaded after the service."""
    return SimpleNamespace(
        commands=importlib.import_module("harness.commands"),
        agents=importlib.import_module("utils.agents"),
        session=importlib.import_module("harness.tools.workflow_builder.session"),
        tool=importlib.import_module("harness.tools.workflow_builder.tool"),
        ops=importlib.import_module("harness.tools.workflow_builder.ops"),
        examples=importlib.import_module("harness.tools.workflow_builder.examples"),
        registry=importlib.import_module("harness.tools.registry"),
        budget=importlib.import_module("harness.middlewares.build_budget"),
        cards=importlib.import_module("harness.agui.cards"),
        normalizer=importlib.import_module("harness.agui.normalizer"),
        nodes=importlib.import_module("harness.workflows.nodes"),
        store=importlib.import_module("harness.workflows.store"),
        utils=importlib.import_module("utils.workflows"),
    )


class FakeStore:
    """The ``WorkflowStore`` calls the builder and the save/discard routes make, in memory."""

    def __init__(self, store_module):
        self._stale = store_module.StaleDraft
        self.rows: dict[str, dict] = {}

    def _owned(self, owner, workflow_id):
        row = self.rows.get(workflow_id)
        return row if row is not None and row["owner_user_id"] == owner else None

    def seed(self, owner, *, origin="agent", status="draft", conversation=CONV, live=None, draft=None) -> str:
        workflow_id = str(uuid.uuid4())
        self.rows[workflow_id] = {
            "id": workflow_id, "owner_user_id": owner, "name": "Seeded", "description": "",
            "latest_version_no": live or 0, "live_version_no": live, "draft_rev": 0, "origin": origin,
            "status": status, "source_conversation_id": conversation,
            "notify": {"mode": "never", "email": False}, "created_at": NOW, "updated_at": NOW,
            "draft": draft or {"version": 1, "name": "Seeded", "nodes": [], "edges": []}, "spec": None,
        }
        return workflow_id

    async def get(self, owner, workflow_id):
        row = self._owned(owner, workflow_id)
        return dict(row) if row is not None else None

    async def create(self, owner, draft, *, origin="user", status="active", source_conversation_id=None):
        workflow_id = self.seed(owner, origin=origin, status=status, conversation=source_conversation_id, draft=draft)
        return workflow_id

    async def save_draft(self, owner, workflow_id, draft, *, expected_rev):
        row = self._owned(owner, workflow_id)
        if row is None:
            return None
        if row["draft_rev"] != expected_rev:
            raise self._stale(row["draft_rev"])
        row.update(draft=copy.deepcopy(draft), draft_rev=row["draft_rev"] + 1)
        return {"draft_rev": row["draft_rev"], "updated_at": NOW}

    async def keep(self, owner, workflow_id):
        row = self._owned(owner, workflow_id)
        if row is None:
            return False
        row["status"] = "active"
        return True

    async def discard(self, owner, workflow_id):
        row = self._owned(owner, workflow_id)
        if row is None:
            return "not_found"
        if row["origin"] in ("agent", "template") and row["status"] == "draft" and row["live_version_no"] is None:
            del self.rows[workflow_id]
            return "deleted"
        return "not_discardable"

    async def list(self, owner, *, limit, offset):
        rows = [{**r, "unpublished_changes": r["live_version_no"] is None or r["draft"] != r["spec"]}
                for r in self.rows.values() if r["owner_user_id"] == owner]
        return rows[offset:offset + limit]


@pytest.fixture
def fake_store(m):
    return FakeStore(m.store)


CATALOG = {
    "agents": [{"id": "agent-1", "name": "Researcher", "description": "Looks things up", "kind": "platform"}],
    "models": [{"spec": "anthropic:claude-x", "name": "Claude X", "provider": "anthropic"}],
}


def _session(m, store, *, run_id=None, owner=OWNER, conversation=CONV, target=None, catalog=CATALOG):
    context = {"user_id": owner, "conversation_id": conversation, "run_id": run_id or str(uuid.uuid4()),
               "owner_catalog": catalog}
    if target:
        context["command_target"] = {"result_id": target}
    session = m.session.build_session_for(context, store)
    events: list = []
    session.writer = events.append
    return session, events


def _tools(m, session):
    return {tool.name: tool for tool in m.tool.build_workflow_builder_tools(session)}


async def _call(tools, name, **args):
    return json.loads(await tools[name].coroutine(**args))


def _card_events(events, name=None):
    out = [(e["mx_card_event"]["name"], e["mx_card_event"]["value"]) for e in events if "mx_card_event" in e]
    return [value for n, value in out if name is None or n == name]


GOOD_OPS = [
    {"op": "set_meta", "name": "Morning check"},
    {"op": "add_node", "kind": "trigger.manual", "label": "Start"},
    {"op": "add_node", "kind": "set", "label": "Remember", "config": {"values": {"x": 1}}, "after": "manual"},
    {"op": "add_node", "kind": "end", "label": "Done", "config": {"outputs": {"x": "{{state.x}}"}}, "after": "set"},
]


# -- the command -----------------------------------------------------------------------


def test_the_workflow_command_is_an_agent_command(m):
    spec = m.commands.builtin_commands()["workflow"]
    assert spec.kind == "agent" and spec.agent == "workflow-builder-v1" and spec.instruction
    assert m.commands.agent_command_for("workflow-builder-v1") is spec
    assert m.commands.agent_command_for("omni-agent-v1") is None
    assert m.commands.lookup_command({"name": "workflow"}) is spec


@pytest.mark.parametrize(
    "text, error",
    [
        ("---\nname: x\ndescription: d\nkind: agent\n---\nDo it.", "names its agent"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: Bad Slug\n---\nDo it.", "names its agent"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\nread-only: true\n---\nDo it.", "no 'requires'"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\n---\n", "instruction"),
        ("---\nname: x\ndescription: d\nkind: prompt\nagent: a-b\n---\nDo it.", "Only an agent command"),
    ],
)
def test_the_agent_kind_is_strict(m, text, error):
    with pytest.raises(m.commands.CommandFileError, match=error):
        m.commands.parse_command_md(text)


def test_an_agent_command_runs_only_on_its_agent(m):
    facts = m.commands.AgentFacts(deep_agent=True, memory=True, past_conversations=True)
    raw = {"name": "workflow", "args": "email me a digest"}
    with pytest.raises(m.commands.CommandRefused, match="its own agent"):
        m.commands.resolve_invocation(raw, facts, agent_slug="omni-agent-v1")
    with pytest.raises(m.commands.CommandRefused, match="its own agent"):
        m.commands.resolve_invocation(raw, facts)
    invocation = m.commands.resolve_invocation(raw, facts, agent_slug="workflow-builder-v1")
    assert invocation.args == "email me a digest"
    assert m.commands.resolve_invocation({"name": "workflow"}, facts, agent_slug="workflow-builder-v1").args == ""


async def test_the_catalog_lists_the_agent_command_with_its_agent(client, internal_headers, agents_service, monkeypatch):
    router = importlib.import_module("router.commands")
    definition = agents_service.schemas.AgentDefinition(
        slug="hr", cls=object, manifest={"slug": "hr", "type": "deep agent"}
    )

    async def resolve(slug, owner=None):
        return definition

    monkeypatch.setattr(router, "resolve_agent_definition", resolve)
    rows = {r["name"]: r for r in (await client.get("/commands/u1/hr", headers=internal_headers)).json()["commands"]}
    assert rows["workflow"] == {**rows["workflow"], "kind": "agent", "agent": "workflow-builder-v1",
                                "agentName": "Workflow builder", "available": True}

    monkeypatch.setattr(router, "AGENT_REGISTRY", {})
    rows = {r["name"]: r for r in (await client.get("/commands/u1/hr", headers=internal_headers)).json()["commands"]}
    assert rows["workflow"]["available"] is False and rows["workflow"]["unavailableReason"]


# -- the agent -------------------------------------------------------------------------


def test_the_builder_is_a_hidden_platform_agent_with_one_unfilled_slot(m):
    definition = m.agents.AGENT_REGISTRY["workflow-builder-v1"]
    assert definition.manifest["hidden"] is True and definition.manifest["name"] == "Workflow builder"
    assert m.agents.AGENT_REGISTRY["omni-agent-v1"].manifest["hidden"] is False
    agent = definition.build(config={"context": {"user_id": OWNER, "conversation_id": CONV, "run_id": "r1"}})
    assert [(s.slot, s.label, s.default_spec) for s in agent.model_slots()] == [("main", "Workflow builder", "")]
    assert agent.required_providers() == set()
    filled = definition.build(config={"context": {
        "user_id": OWNER, "conversation_id": CONV, "run_id": "r1",
        "model_overrides": {"main": "anthropic:claude-x"},
    }})
    assert filled.required_providers() == {"anthropic"}


def test_without_a_model_the_build_fails_as_a_missing_provider(m):
    errors = importlib.import_module("harness.models.errors")
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(
        config={"context": {"user_id": OWNER, "conversation_id": CONV, "run_id": "r1"}})
    with pytest.raises(errors.ProviderKeyMissing):
        agent.register_agent()


def test_the_builder_gets_its_own_tools_and_nothing_else(m, fake_store):
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(
        config={"context": {"user_id": OWNER, "conversation_id": CONV, "run_id": "r-tools"}})
    session, _ = _session(m, fake_store, run_id="r-tools")
    names = {tool.name for tool in agent.builder_tools(session)}
    assert names == set(m.tool.WORKFLOW_BUILDER_TOOL_NAMES) | {"ask_user"}
    assert not names & {"execute", "write_file", "read_file", "ls", "write_todos", "start_async_task", "remember"}
    # No other run can get them, even by name: their gate is a build session.
    plain = m.registry.NativeToolContext(user_id=OWNER, agent_slug="omni-agent-v1", conversation_id=CONV)
    assert all(m.registry.resolve_native_tool(n, plain) is None for n in m.tool.WORKFLOW_BUILDER_TOOL_NAMES)
    assert not any(m.registry.NATIVE_TOOLS[n].auto_attach for n in m.tool.WORKFLOW_BUILDER_TOOL_NAMES)


def test_the_builder_lists_mcp_tools_without_binding_them(m, fake_store):
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(
        config={"context": {"user_id": OWNER, "conversation_id": CONV, "run_id": "r-mcp"}})
    tool = SimpleNamespace(name="gh_create_issue", description="Create an issue. " * 200,
                           metadata={"mcp_server_id": "srv-1"}, args_schema={"type": "object"})
    agent.attach_tools([tool])
    assert agent.tools == []
    session, _ = _session(m, fake_store, run_id="r-mcp")
    assert [(e["name"], e["server"]) for e in session.mcp_tools] == [("gh_create_issue", "srv-1")]
    assert len(session.mcp_tools[0]["description"]) <= 1000


def test_every_example_is_a_valid_config_of_its_kind(m):
    assert set(m.examples.NODE_EXAMPLES) == set(m.nodes.NODE_KINDS)
    for kind, example in m.examples.NODE_EXAMPLES.items():
        m.nodes.NODE_KINDS[kind].Config.model_validate(example)


# -- the tools -------------------------------------------------------------------------


async def test_a_patch_creates_the_agent_draft_once_and_lays_it_out(m, fake_store):
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    result = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert result["ok"] is True and result["errorCount"] == 0 and result["steps"] == 3
    row = fake_store.rows[result["workflowId"]]
    assert (row["owner_user_id"], row["origin"], row["status"], row["source_conversation_id"]) == (OWNER, "agent", "draft", CONV)
    positions = {n["id"]: n["position"] for n in row["draft"]["nodes"]}
    assert positions["manual"]["x"] < positions["set"]["x"] < positions["end"]["x"]

    again = await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "set", "label": "Keep x"}])
    assert again["workflowId"] == result["workflowId"] and len(fake_store.rows) == 1
    builds = _card_events(events, "WORKFLOW_BUILD")
    assert builds[-1]["stage"] == "building" and builds[-1]["workflowId"] == result["workflowId"]
    assert "graph" in builds[0] and {n["id"] for n in builds[0]["graph"]["nodes"]} == {"manual", "set", "end"}
    assert "config" not in json.dumps(builds)  # the card never carries a step's config


async def test_a_bad_operation_changes_nothing(m, fake_store):
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    bad = [*GOOD_OPS, {"op": "connect", "source": "end", "target": "ghost"}]
    result = await _call(tools, "draft_patch", ops=bad)
    assert result["ok"] is False and result["changed"] is False and "Operation 5" in result["error"]
    assert fake_store.rows == {}  # not even the row

    await _call(tools, "draft_patch", ops=GOOD_OPS)
    (workflow_id,) = fake_store.rows
    before = copy.deepcopy(fake_store.rows[workflow_id])
    for ops in (
        [{"op": "remove_node", "id": "set"}, {"op": "add_node", "kind": "nope"}],
        [{"op": "add_node", "kind": "set", "id": "state"}],          # a reserved name
        [{"op": "add_node", "kind": "set", "id": "set"}],            # taken
        [{"op": "explode"}],
    ):
        assert (await _call(tools, "draft_patch", ops=ops))["ok"] is False
    assert fake_store.rows[workflow_id] == before


async def test_the_caps_hold(m, fake_store):
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    many = [{"op": "add_node", "kind": "set", "config": {"values": {"x": 1}}} for _ in range(40)]
    assert (await _call(tools, "draft_patch", ops=many))["ok"] is True
    result = await _call(tools, "draft_patch", ops=many[:11])
    assert result["ok"] is False and "at most 50 steps" in result["error"]
    with pytest.raises(Exception):
        await tools["draft_patch"].ainvoke({"ops": many + many[:1]})  # over MAX_OPS per patch


async def test_steps_may_only_name_the_owners_agents_models_tools_and_workflows(m, fake_store):
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    other_users = fake_store.seed(OTHER, origin="user", status="active")
    own = fake_store.seed(OWNER, origin="user", status="active")
    cases = [
        ({"kind": "agent", "config": {"agent_id": "someone-elses", "prompt": "go"}}, "not one of the user's agents"),
        ({"kind": "tool", "config": {"tool": {"source": "mcp", "name": "not_listed"}}}, "not one the user can use"),
        ({"kind": "trigger.workflow", "config": {"workflow_id": other_users}}, "another of the user's workflows"),
    ]
    for node, error in cases:
        result = await _call(tools, "draft_patch", ops=[{"op": "add_node", **node}])
        assert result["ok"] is False and error in result["error"]
    for node in (
        {"kind": "agent", "config": {"agent_id": "agent-1", "prompt": "go"}},
        {"kind": "trigger.workflow", "config": {"workflow_id": own}},
        {"kind": "tool", "config": {"tool": {"source": "native", "name": "search_past_conversations"}}},
    ):
        assert (await _call(tools, "draft_patch", ops=[{"op": "add_node", **node}]))["ok"] is True


async def test_a_follow_up_patches_its_own_draft_only(m, fake_store):
    mine = fake_store.seed(OWNER)
    session, _ = _session(m, fake_store, target=mine)
    assert (await _call(_tools(m, session), "draft_get"))["workflowId"] == mine

    for target in (fake_store.seed(OTHER), fake_store.seed(OWNER, conversation="c-elsewhere"),
                   fake_store.seed(OWNER, origin="user")):
        session, _ = _session(m, fake_store, target=target)
        tools = _tools(m, session)
        assert (await _call(tools, "draft_get"))["workflowId"] is None
        created = await _call(tools, "draft_patch", ops=GOOD_OPS)
        assert created["workflowId"] != target


async def test_a_follow_up_that_changes_nothing_writes_no_card(m, fake_store):
    mine = fake_store.seed(OWNER)
    # Read-only (draft_get, a look-up, a validate) and settled: no card events at all.
    session, events = _session(m, fake_store, target=mine)
    tools = _tools(m, session)
    await _call(tools, "draft_get")
    await _call(tools, "workflow_catalog")
    await _call(tools, "draft_validate")
    await session.settle()
    assert events == [] and not session.changed
    # A finish without a change is quiet too.
    session, events = _session(m, fake_store, target=mine)
    await _call(_tools(m, session), "draft_finish", summary="Nothing changed.")
    assert _card_events(events, "WORKFLOW_DRAFT") == [] and _card_events(events, "WORKFLOW_BUILD") == []

    # The first write starts the card: building, then the outcome.
    session, events = _session(m, fake_store, target=mine)
    tools = _tools(m, session)
    await _call(tools, "workflow_catalog")
    assert events == []
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert session.changed and _card_events(events, "WORKFLOW_BUILD")[0]["stage"] == "building"
    await session.settle()
    assert _card_events(events, "WORKFLOW_DRAFT")[0]["workflowId"] == mine


async def test_the_lookups_read_the_run_context_never_the_model(m, fake_store):
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    assert [a["id"] for a in (await _call(tools, "workflow_agents"))["agents"]] == ["agent-1"]
    assert [x["spec"] for x in (await _call(tools, "workflow_models"))["models"]] == ["anthropic:claude-x"]
    kinds = {k["kind"] for k in (await _call(tools, "workflow_catalog"))["kinds"]}
    assert {"trigger.manual", "set", "end", "condition"} <= kinds
    schema = await _call(tools, "workflow_node_schema", kind="condition")
    assert schema["example"]["rules"] and "true" in schema["wiring"]
    assert "error" in await _call(tools, "workflow_node_schema", kind="nope")
    broken, _ = _session(m, fake_store, catalog={"agents": "not a list"})
    assert (await _call(_tools(m, broken), "workflow_agents"))["agents"] == []


async def test_finish_is_refused_while_errors_remain_until_the_fix_rounds_are_spent(m, fake_store):
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    assert "error" in await _call(tools, "draft_finish", summary="x")  # nothing built yet
    await _call(tools, "draft_patch", ops=[{"op": "add_node", "kind": "set"}])  # no trigger, no values
    refused = await _call(tools, "draft_finish", summary="A summary.")
    assert refused["finished"] is False and refused["issues"]
    for _ in range(m.session.MAX_FIX_ROUNDS):
        checked = await _call(tools, "draft_validate")
        assert checked["valid"] is False
    assert checked["fixRoundsLeft"] == 0 and "draft_finish" in checked["note"]
    done = await _call(tools, "draft_finish", summary="A summary.", assumptions=["Runs by hand"])
    assert done["finished"] is True and done["status"] == "finished_with_issues"
    (draft,) = _card_events(events, "WORKFLOW_DRAFT")
    assert draft["status"] == "finished_with_issues" and draft["issues"] and draft["assumptions"] == ["Runs by hand"]
    assert _card_events(events, "WORKFLOW_BUILD")[-1]["stage"] == "done"


async def test_a_clean_draft_finishes_done(m, fake_store):
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert (await _call(tools, "draft_validate"))["valid"] is True
    done = await _call(tools, "draft_finish", summary="Sets x and ends.")
    assert done["status"] == "done"
    (draft,) = _card_events(events, "WORKFLOW_DRAFT")
    assert draft == {**draft, "name": "Morning check", "steps": 3, "status": "done", "issues": [],
                     "buildId": session.build_id, "workflowId": done["workflowId"]}


# -- the budget -------------------------------------------------------------------------


class _Build:
    """A ``BudgetedBuild`` that records how it was closed."""

    @staticmethod
    def make(m, **limits):
        class Build(m.budget.BudgetedBuild):
            async def on_ask(self):
                self.asked = getattr(self, "asked", 0) + 1

            async def force_stop(self, reason):
                self.stopped = reason
                return "stopped"

            async def settle(self):
                self.settled = True

        return Build(limits=m.budget.BuildLimits(**limits), terminal_tools=frozenset({"finish"}))


def _request(name, call_id):
    return SimpleNamespace(tool_call={"name": name, "id": call_id, "args": {}}, runtime=SimpleNamespace(stream_writer=None))


async def _ok(request):
    return ToolMessage(content="ok", tool_call_id=request.tool_call["id"])


async def test_past_the_call_budget_only_the_finish_runs(m):
    build = _Build.make(m, max_tool_calls=2)
    middleware = m.budget.BuildBudgetMiddleware(build)
    assert (await middleware.awrap_tool_call(_request("draft_get", "1"), _ok)).content == "ok"
    assert (await middleware.awrap_tool_call(_request("draft_get", "2"), _ok)).content == "ok"
    refused = await middleware.awrap_tool_call(_request("draft_get", "3"), _ok)
    assert refused.status == "error" and "budget is spent" in refused.content
    assert (await middleware.awrap_tool_call(_request("finish", "4"), _ok)).content == "ok"


async def test_a_hard_limit_stops_before_the_next_model_call(m):
    build = _Build.make(m, max_tool_calls=1, hard_extra_calls=1)
    middleware = m.budget.BuildBudgetMiddleware(build)
    runtime = SimpleNamespace(stream_writer=None)
    assert await middleware.abefore_model({"messages": []}, runtime) is None
    build.call_ids.update({"a", "b"})
    stop = await middleware.abefore_model({"messages": []}, runtime)
    assert stop["jump_to"] == "end" and isinstance(stop["messages"][0], AIMessage)
    assert build.stopped == "calls" and build.finished is True
    assert (await middleware.awrap_tool_call(_request("finish", "c"), _ok)).status == "error"


async def test_output_tokens_count_once_per_message_and_end_the_build(m):
    build = _Build.make(m, max_output_tokens=100)
    middleware = m.budget.BuildBudgetMiddleware(build)
    reply = AIMessage(content="x", id="m1", usage_metadata={"input_tokens": 1, "output_tokens": 60, "total_tokens": 61})
    await middleware.aafter_model({"messages": [reply]}, None)
    await middleware.aafter_model({"messages": [reply]}, None)
    assert build.output_tokens == 60 and build.soft_spent() is None
    await middleware.aafter_model({"messages": [AIMessage(content="y", id="m2", usage_metadata={
        "input_tokens": 1, "output_tokens": 45, "total_tokens": 46})]}, None)
    assert build.hard_spent() == "tokens"


async def test_asking_is_limited_and_the_wait_is_not_work(m, monkeypatch):
    clock = {"now": 1000.0}
    monkeypatch.setattr(m.budget.time, "monotonic", lambda: clock["now"])
    build = _Build.make(m, max_ask_rounds=1, max_seconds=100)
    middleware = m.budget.BuildBudgetMiddleware(build)
    await middleware.abefore_agent({}, SimpleNamespace(stream_writer=None))

    async def pause(request):
        raise GraphInterrupt(())

    clock["now"] += 10
    with pytest.raises(GraphInterrupt):
        await middleware.awrap_tool_call(_request("ask_user", "q1"), pause)
    assert build.paused and round(build.elapsed()) == 10
    clock["now"] += 5000  # the user takes their time
    assert round(build.elapsed()) == 10
    assert (await middleware.awrap_tool_call(_request("ask_user", "q1"), _ok)).content == "ok"  # the resume
    assert build.ask_rounds == 1 and build.tool_calls == 1 and not build.paused
    again = await middleware.awrap_tool_call(_request("ask_user", "q2"), _ok)
    assert again.status == "error" and "No more questions" in again.content
    clock["now"] += 95
    assert build.soft_spent() == "time"


async def test_the_build_settles_when_the_agent_ends_on_its_own(m):
    build = _Build.make(m)
    middleware = m.budget.BuildBudgetMiddleware(build)
    await middleware.aafter_agent({}, SimpleNamespace(stream_writer=None))
    assert build.settled and build.finished


async def test_an_unfinished_build_closes_its_draft_or_reports_failure(m, fake_store):
    # Answered in chat with nothing built: done, no draft — never a failure.
    session, events = _session(m, fake_store)
    await session.settle()
    (last,) = _card_events(events, "WORKFLOW_BUILD")
    assert last["stage"] == "done" and last["log"]["text"] == m.session.ANSWERED_TEXT
    assert _card_events(events, "WORKFLOW_DRAFT") == [] and session.outcome == "answered"

    # A tool error (or the store down) on the way: that empty build failed.
    session, events = _session(m, fake_store)
    session.errors = 1
    await session.settle()
    assert _card_events(events, "WORKFLOW_BUILD")[-1]["stage"] == "failed"
    session, events = _session(m, None)
    assert "unavailable" in (await _call(_tools(m, session), "draft_get"))["error"]
    await session.settle()
    assert session.errors == 1 and _card_events(events, "WORKFLOW_BUILD")[-1]["stage"] == "failed"

    session, events = _session(m, fake_store)
    await _call(_tools(m, session), "draft_patch", ops=GOOD_OPS)
    await session.settle()
    assert _card_events(events, "WORKFLOW_DRAFT")[0]["status"] == "done"

    session, events = _session(m, fake_store)
    await _call(_tools(m, session), "draft_patch", ops=GOOD_OPS)
    text = await session.force_stop("time")
    assert "limit" in text and _card_events(events, "WORKFLOW_DRAFT")[0]["status"] == "stopped"


async def test_a_tool_that_raises_counts_as_an_error_of_the_build(m):
    build = _Build.make(m)
    middleware = m.budget.BuildBudgetMiddleware(build)

    async def boom(request):
        raise RuntimeError("db down")

    with pytest.raises(RuntimeError):
        await middleware.awrap_tool_call(_request("draft_patch", "1"), boom)
    assert build.errors == 1


async def test_a_first_reply_without_a_draft_or_a_question_becomes_the_opening_questions(m, fake_store):
    session, _ = _session(m, fake_store)
    session.can_ask = True
    middleware = m.budget.BuildBudgetMiddleware(session)
    reply = AIMessage(content="Yes, I can build workflows.", id="m-1")
    forced = (await middleware.aafter_model({"messages": [reply]}, None))["messages"][0]
    assert forced.id == "m-1" and forced.content == reply.content  # replaced in place, its text kept
    (call,) = forced.tool_calls
    assert call["name"] == "ask_user" and call["id"].startswith("mx_ask_")
    questions = call["args"]["questions"]
    assert len(questions) == 3 and "do" in questions[0]["question"]
    assert questions[1]["options"] == ["When I start it by hand", "On a schedule", "After another workflow finishes"]
    importlib.import_module("harness.tools.ask_user.schema").AskUserInput.model_validate({"questions": questions})

    # Not once a question was asked, a draft exists, it is a follow-up, or the run cannot ask.
    session.ask_ids.add("q-1")
    assert await middleware.aafter_model({"messages": [reply]}, None) is None
    session.ask_ids.clear()
    session.can_ask = False
    assert await middleware.aafter_model({"messages": [reply]}, None) is None
    follow_up, _ = _session(m, fake_store, target=fake_store.seed(OWNER))
    follow_up.can_ask = True
    assert await m.budget.BuildBudgetMiddleware(follow_up).aafter_model({"messages": [reply]}, None) is None


class _Scripted(FakeMessagesListChatModel):
    """A fake chat model that replays scripted replies and takes any tools."""

    def bind_tools(self, tools, **kwargs):
        return self


def _run_builder(graph, payload, config):
    """Stream one leg of the builder's graph; its card events and final state."""

    async def go():
        cards = []
        async for mode, chunk in graph.astream(payload, config, stream_mode=["updates", "custom"]):
            if mode == "custom" and isinstance(chunk, dict) and "mx_card_event" in chunk:
                cards.append(chunk)
        return cards, await graph.aget_state(config)

    return go()


async def test_a_vague_request_is_asked_about_and_an_answer_without_a_draft_is_no_failure(m, fake_store):
    run_id = f"r-vague-{uuid.uuid4().hex[:6]}"
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(config={"context": {
        "user_id": OWNER, "conversation_id": CONV, "run_id": run_id, "owner_catalog": CATALOG,
        "model_overrides": {"main": "anthropic:claude-x"},
    }})
    session, _ = _session(m, fake_store, run_id=run_id)
    model = _Scripted(responses=[
        AIMessage(content="Yes, I can build workflows. What would you like?", id="a-1"),
        AIMessage(content="Thanks, I'll wait until you know what you need.", id="a-2"),
    ])
    agent._resolve_model = lambda spec: model
    agent._session = lambda: session
    agent.checkpointer = MemorySaver()
    graph = agent.register_agent()
    assert session.can_ask is True
    config = {"configurable": {"thread_id": run_id}}

    cards, paused = await _run_builder(graph, {"messages": [{"role": "user", "content": "can you build workflows?"}]}, config)
    (interrupt,) = paused.interrupts
    assert interrupt.value["type"] == "ask_user" and len(interrupt.value["questions"]) == 3
    builds = _card_events(cards, "WORKFLOW_BUILD")
    assert [b["stage"] for b in builds] == ["asking"]  # waiting for the answers: not failed
    assert _card_events(cards, "WORKFLOW_DRAFT") == [] and fake_store.rows == {}

    ask = importlib.import_module("harness.tools.ask_user.tool")
    resume = ask.resume_value(interrupt.value, decision="approve", value={"answers": [
        {"id": "q1", "selected": [], "text": "not sure yet"}]})
    cards, finished = await _run_builder(graph, Command(resume=resume), config)
    assert finished.interrupts == ()
    stages = [b["stage"] for b in _card_events(cards, "WORKFLOW_BUILD")]
    assert stages == ["planning", "done"] and "failed" not in stages  # answered in chat, asked once
    assert _card_events(cards, "WORKFLOW_DRAFT") == [] and session.outcome == "answered"
    assert finished.values["messages"][-1].content.startswith("Thanks")


# -- the events ------------------------------------------------------------------------


def _decode(frame):
    text = frame.decode("utf-8")
    return next(json.loads(line[5:].strip()) for line in text.splitlines() if line.startswith("data:"))


def test_card_events_become_custom_events_and_bad_ones_are_dropped(m):
    norm = m.normalizer.AGUIStreamNormalizer(thread_id="t-card")
    value = {"buildId": "r1", "workflowId": None, "stage": "planning", "progress": 0.1,
             "log": {"ts": 1, "text": "Looking at the available steps."}}
    (frame,) = norm.handle_chunk(("custom", {"mx_card_event": {"name": "WORKFLOW_BUILD", "value": value}}))
    event = _decode(frame)
    assert event["type"] == "CUSTOM" and event["name"] == "WORKFLOW_BUILD"
    assert event["value"] == {k: v for k, v in value.items() if v is not None}
    assert norm.handle_chunk(("custom", {"mx_card_event": {"name": "SOMETHING_ELSE", "value": value}})) == []
    assert norm.handle_chunk(("custom", {"mx_card_event": {"name": "WORKFLOW_BUILD", "value": {"stage": "x"}}})) == []


def test_the_builders_tool_calls_get_no_tool_card(m):
    norm = m.normalizer.AGUIStreamNormalizer(thread_id="t-silent")
    call = {"id": "p1", "name": "draft_patch", "args": {"ops": []}}
    assert norm.handle_chunk(("updates", {"model": {"messages": [AIMessage(content="", tool_calls=[call])]}})) == []
    assert norm.handle_chunk(("messages", ToolMessage(content="{}", tool_call_id="p1", name="draft_patch"))) == []
    other = {"id": "x1", "name": "web_search", "args": {}}
    assert norm.handle_chunk(("updates", {"model": {"messages": [AIMessage(content="", tool_calls=[other])]}}))


# -- save / discard / list -------------------------------------------------------------


@pytest.fixture
def routes_store(m, fake_store, monkeypatch):
    monkeypatch.setattr(m.utils, "workflow_store", lambda: fake_store)
    return fake_store


async def test_the_list_carries_the_owners_agent_drafts_with_the_flag(client, internal_headers, routes_store):
    draft = routes_store.seed(OWNER)
    kept = routes_store.seed(OWNER, status="active")
    routes_store.seed(OTHER)  # another user's draft is never listed
    listed = {w["id"]: w for w in (await client.get(f"/workflows/{OWNER}", headers=internal_headers)).json()}
    assert set(listed) == {draft, kept}
    assert listed[draft]["origin"] == "agent" and listed[draft]["status"] == "draft"
    assert listed[draft]["source_conversation_id"] == CONV
    assert listed[draft]["unpublished_changes"] is True  # never published
    assert "draft" not in listed[draft] and "spec" not in listed[draft]  # summaries only


async def test_save_keeps_a_draft_and_is_owner_scoped(client, internal_headers, routes_store):
    draft = routes_store.seed(OWNER)
    assert (await client.post(f"/workflows/{OTHER}/{draft}/save", headers=internal_headers)).status_code == 404
    resp = await client.post(f"/workflows/{OWNER}/{draft}/save", headers=internal_headers)
    assert resp.status_code == 200 and resp.json()["status"] == "active"
    assert (await client.post(f"/workflows/{OWNER}/{draft}/save")).status_code in (401, 403)


async def test_discard_deletes_only_an_unsaved_never_published_agent_or_template_draft(client, internal_headers, routes_store):
    draft = routes_store.seed(OWNER)
    assert (await client.post(f"/workflows/{OTHER}/{draft}/discard", headers=internal_headers)).status_code == 404
    for kept in (routes_store.seed(OWNER, status="active"), routes_store.seed(OWNER, origin="user"),
                 routes_store.seed(OWNER, live=1)):
        resp = await client.post(f"/workflows/{OWNER}/{kept}/discard", headers=internal_headers)
        assert resp.status_code == 409 and resp.json()["detail"]["code"] == "not_discardable"
        assert kept in routes_store.rows
    template = routes_store.seed(OWNER, origin="template")
    for workflow_id in (draft, template):
        assert (await client.post(f"/workflows/{OWNER}/{workflow_id}/discard", headers=internal_headers)).status_code == 204
        assert workflow_id not in routes_store.rows


# -- the store's SQL (real Postgres) -----------------------------------------------------

DSN = os.environ.get("WORKFLOW_STORE_TEST_DSN") or os.environ.get("CONVERSATION_FILES_TEST_DSN")


@pytest_asyncio.fixture
async def pg_store(agents_service):
    """A throwaway database with the workflow tables (skipped without a DSN)."""
    if not DSN or psycopg is None:
        pytest.skip("WORKFLOW_STORE_TEST_DSN is not set (or psycopg is missing)")
    database = f"workflow_builder_test_{uuid.uuid4().hex[:8]}"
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
        yield store, pool
    finally:
        await pool.close()
        async with await psycopg.AsyncConnection.connect(DSN, autocommit=True) as admin:
            await admin.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(database)))


async def test_the_sql_of_keep_discard_sweep_and_the_list(pg_store):
    store, pool = pg_store
    draft = {"version": 1, "name": "Agent draft", "nodes": [], "edges": []}
    agent = await store.create(OWNER, draft, origin="agent", status="draft", source_conversation_id=CONV)
    template = await store.create(OWNER, draft, origin="template", status="draft")
    mine = await store.create(OWNER, draft)
    await store.create(OTHER, draft, origin="agent", status="draft")
    listed = {w["id"]: w for w in await store.list(OWNER, limit=10, offset=0)}
    assert set(listed) == {agent, template, mine}
    assert listed[agent]["source_conversation_id"] == CONV
    assert all(w["unpublished_changes"] is True for w in listed.values())  # nothing live yet

    assert await store.discard(OTHER, agent) == "not_found"
    assert await store.discard(OWNER, mine) == "not_discardable"
    assert await store.keep(OTHER, agent) is False
    assert await store.keep(OWNER, agent) is True
    assert agent in {w["id"] for w in await store.list(OWNER, limit=10, offset=0)}
    assert await store.discard(OWNER, agent) == "not_discardable"  # kept now
    assert await store.discard(OWNER, template) == "deleted"
    assert await store.get(OWNER, template) is None

    old = await store.create(OWNER, draft, origin="agent", status="draft")
    fresh = await store.create(OWNER, draft, origin="agent", status="draft")
    async with pool.connection() as conn:
        await conn.execute("UPDATE workflow_definitions SET updated_at = now() - interval '31 days' "
                           "WHERE id = ANY(%s)", ([old, agent],))
    assert await store.sweep_agent_drafts(older_than_days=30) == [(OWNER, old)]  # the kept one stays
    assert await store.get(OWNER, fresh) is not None and await store.get(OWNER, agent) is not None


# -- secret header values (plan 50 §9) --------------------------------------------------

SECRET_OPS = [
    {"op": "add_node", "kind": "trigger.manual", "label": "Start"},
    {"op": "add_node", "kind": "fetch", "id": "get", "label": "Get", "after": "manual",
     "config": {"url": "https://api.acme.test/v1",
                "headers": {"Authorization": "Bearer sk-live-0123456789", "Accept": "application/json"}}},
]


async def test_a_patch_never_stores_a_literal_secret_header(m, fake_store):
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    result = await _call(tools, "draft_patch", ops=SECRET_OPS)
    assert result["ok"] is True and "'Authorization' on 'get'" in result["note"]
    assert "sk-live" not in json.dumps(result)
    row = fake_store.rows[result["workflowId"]]
    headers = next(n for n in row["draft"]["nodes"] if n["id"] == "get")["config"]["headers"]
    assert headers == {"Authorization": "", "Accept": "application/json"}
    assert "sk-live" not in json.dumps(events, default=str)


async def test_draft_get_shows_a_legacy_literal_only_as_a_reference(m, fake_store):
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    result = await _call(tools, "draft_patch", ops=SECRET_OPS)
    row = fake_store.rows[result["workflowId"]]
    get = next(n for n in row["draft"]["nodes"] if n["id"] == "get")
    get["config"]["headers"]["Authorization"] = "Bearer sk-live-legacy-0001"  # saved before R11
    seen = await _call(tools, "draft_get")
    assert "sk-live" not in json.dumps(seen)
    shown = next(n for n in seen["draft"]["nodes"] if n["id"] == "get")["config"]["headers"]
    assert shown["Authorization"] == "[saved secret]"
