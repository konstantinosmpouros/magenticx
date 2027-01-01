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
* the builder sees the owner's workflows read-only (``workflow_list`` capped
  and paged, another conversation's unsaved agent draft left out;
  ``workflow_read``), and changes a saved one only through ``workflow_open``:
  behind a fixed approval gate in the real graph (the session is retargeted
  only after the user approves, never for another user's workflow or a name
  that is not the workflow's), its card then marked ``existing``; the approval
  is remembered in memory for that workflow in that conversation only (not for
  another workflow, conversation or user; it expires), skips the gate next
  time, and every write checks it again; a workflow the builder made in the
  conversation is continued saved or not, by a reply or a bare ``/workflow``
  (``via='latest'``), and ``draft_new`` leaves it alone;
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

    def seed(self, owner, *, origin="agent", status="draft", conversation=CONV, live=None, draft=None,
             name="Seeded") -> str:
        workflow_id = str(uuid.uuid4())
        self.rows[workflow_id] = {
            "id": workflow_id, "owner_user_id": owner, "name": name, "description": "",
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

    async def list_for_builder(self, owner, conversation_id, *, query, limit, offset):
        rows = [
            {"id": r["id"], "name": r["name"], "description": r["description"], "status": r["status"],
             "origin": r["origin"], "live_version_no": r["live_version_no"], "updated_at": r["updated_at"],
             "steps": len(r["draft"].get("nodes") or [])}
            for r in self.rows.values()
            if r["owner_user_id"] == owner
            and not (r["origin"] == "agent" and r["status"] == "draft" and r["source_conversation_id"] != conversation_id)
            and (not query or query.lower() in r["name"].lower())
        ]
        return rows[offset:offset + limit]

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


def _session(m, store, *, run_id=None, owner=OWNER, conversation=CONV, target=None, catalog=CATALOG, via=None):
    context = {"user_id": owner, "conversation_id": conversation, "run_id": run_id or str(uuid.uuid4()),
               "owner_catalog": catalog}
    if target:
        context["command_target"] = {"result_id": target, **({"via": via} if via else {})}
    session = m.session.build_session_for(context, store)
    events: list = []
    session.writer = events.append
    return session, events


def _tools(m, session):
    return {tool.name: tool for tool in m.tool.build_workflow_builder_tools(session)}


async def _call(tools, tool_name, /, **args):
    return json.loads(await tools[tool_name].coroutine(**args))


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
    assert m.commands.lookup_command({"name": "workflow"}) is spec


@pytest.mark.parametrize(
    "text, error",
    [
        ("---\nname: x\ndescription: d\nkind: agent\n---\nDo it.", "names its agent"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: Bad Slug\n---\nDo it.", "names its agent"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\nread-only: true\n---\nDo it.", "only require 'web_search'"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\nrequires: [memory]\n---\nDo it.", "only require 'web_search'"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\nruns-per-hour: 0\n---\nDo it.", "'runs-per-hour'"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\npause-minutes: true\n---\nDo it.", "'pause-minutes'"),
        ("---\nname: x\ndescription: d\nkind: prompt\nruns-per-hour: 3\n---\nDo it.", "Only an agent command sets"),
        ("---\nname: x\ndescription: d\nkind: agent\nagent: a-b\n---\n", "instruction"),
        ("---\nname: x\ndescription: d\nkind: prompt\nagent: a-b\n---\nDo it.", "Only an agent command"),
    ],
)
def test_the_agent_kind_is_strict(m, text, error):
    with pytest.raises(m.commands.CommandFileError, match=error):
        m.commands.parse_command_md(text)


def test_an_agent_command_sets_its_own_limits_and_may_need_web_search(m):
    """Plan 06: a command's hourly limit and pause limit live in its file; ``web_search`` is checked."""
    spec = m.commands.parse_command_md(
        "---\nname: x\ndescription: d\nkind: agent\nagent: a-b\nrequires: [web_search]\n"
        "runs-per-hour: 5\npause-minutes: 30\n---\nDo it."
    )
    assert (spec.runs_per_hour, spec.pause_minutes, spec.requires) == (5, 30, frozenset({"web_search"}))
    assert m.commands.builtin_commands()["workflow"].runs_per_hour == 10
    without = m.commands.AgentFacts(deep_agent=True, memory=True, past_conversations=True)
    with_search = m.commands.AgentFacts(deep_agent=True, memory=True, past_conversations=True, web_search=True)
    assert m.commands.missing_requirement(spec, without) == "web_search"
    assert "web search" in m.commands.registry.unavailable_reason(spec, without)
    assert m.commands.missing_requirement(spec, with_search) is None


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


def test_the_builder_compacts_like_every_agent_sharing_its_conversation(m, fake_store):
    """It shares the conversation's thread with the other agents, so it carries the same
    summarizer: it honours their compactions, compacts itself and can be compacted on request."""
    summarization = importlib.import_module("harness.middlewares.summarization")
    usage = importlib.import_module("harness.middlewares.usage_metrics")
    run_id = f"r-sum-{uuid.uuid4().hex[:6]}"
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(config={"context": {
        "user_id": OWNER, "conversation_id": CONV, "run_id": run_id, "owner_catalog": CATALOG,
        "model_overrides": {"main": "anthropic:claude-x"},
    }})
    _session(m, fake_store, run_id=run_id)
    agent._resolve_model = lambda spec: _Scripted(responses=[AIMessage(content="ok", id="a-1")])
    built = []
    agent.build_summarization_middleware = lambda model, backend: built.append(backend) or summarization.ConfigurableSummarizationMiddleware(
        model=model, backend=backend, trigger=("tokens", 100_000), keep=("messages", 6))
    agent.checkpointer = MemorySaver()
    graph = agent.register_agent()
    assert graph is not None and built and built[0] is not None
    assert isinstance(agent.summarizer, summarization.ConfigurableSummarizationMiddleware)
    metrics = [mw for mw in agent._run_middleware([agent.summarizer]) if isinstance(mw, usage.UsageMetricsMiddleware)]
    assert metrics and metrics[0].compaction_fraction is not None  # the gauge shows where it compacts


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


async def test_an_llm_step_without_a_model_gets_the_owners_default(m, fake_store):
    models = [
        {"spec": "openai:gpt-x", "name": "GPT X", "provider": "openai"},
        {"spec": "anthropic:claude-x", "name": "Claude X", "provider": "anthropic", "default": True},
    ]
    session, _ = _session(m, fake_store, catalog={**CATALOG, "models": models})
    result = await _call(_tools(m, session), "draft_patch", ops=[
        *GOOD_OPS,
        {"op": "add_node", "kind": "llm", "label": "Sum up", "config": {"prompt": "Go"}, "after": "set"},
        {"op": "add_node", "kind": "llm", "label": "Chosen", "config": {"prompt": "Go", "model": "openai:gpt-x"},
         "after": "set"},
    ])
    assert result["ok"] is True, result
    [row] = fake_store.rows.values()
    assert {n["label"]: n["config"]["model"] for n in row["draft"]["nodes"] if n["kind"] == "llm"} == {
        "Sum up": "anthropic:claude-x", "Chosen": "openai:gpt-x"}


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


async def test_the_builder_reads_what_a_step_returns_and_hears_of_a_path_that_skips_it(m, fake_store):
    """The live failure: a fetch's answer read without ``body`` was called clean, then failed the run."""
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    declared = m.nodes.NODE_KINDS["fetch"].output_entry()
    catalog = {k["kind"]: k for k in (await _call(tools, "workflow_catalog"))["kinds"]}
    assert catalog["fetch"]["output"] == declared and declared["resultField"] == "body"
    assert (await _call(tools, "workflow_node_schema", kind="fetch"))["output"] == declared

    patched = await _call(tools, "draft_patch", ops=[
        {"op": "add_node", "id": "start", "kind": "trigger.manual"},
        {"op": "add_node", "id": "weather", "kind": "fetch", "config": {"url": "https://api.acme.test/now"}, "after": "start"},
        {"op": "add_node", "id": "done", "kind": "end", "after": "weather",
         "config": {"outputs": {"temperature": "{{nodes.weather.output.current.temperature_2m}}"}}},
    ])
    assert patched["ok"] is True and patched["errorCount"] == 1
    assert "Did you mean 'nodes.weather.output.body.current.temperature_2m'?" in json.dumps(patched["issues"])
    assert (await _call(tools, "draft_finish", summary="Gets it."))["finished"] is False
    fixed = await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "done", "config_patch": {
        "outputs": {"temperature": "{{nodes.weather.output.body.current.temperature_2m}}"}}}])
    assert fixed["errorCount"] == 0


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


async def test_a_question_about_the_users_workflows_is_answered_not_turned_into_opening_questions(
        m, fake_store, monkeypatch):
    # "/workflow show me what workflows I have": the builder lists them and answers in chat. The
    # guard that turns a bare answer into the opening questions must leave that answer alone.
    fake_store.seed(OWNER, origin="user", status="active", name="Repo health check")
    monkeypatch.setattr(importlib.import_module("deep_agents.workflow_builder.tools"), "has_memory_pool", lambda: False)
    run_id = f"r-list-{uuid.uuid4().hex[:6]}"
    agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(config={"context": {
        "user_id": OWNER, "conversation_id": CONV, "run_id": run_id, "owner_catalog": CATALOG,
        "model_overrides": {"main": "anthropic:claude-x"}, "interactive": True,
    }})
    session, _ = _session(m, fake_store, run_id=run_id)
    agent._resolve_model = lambda spec: _Scripted(responses=[
        AIMessage(content="", id="l-1", tool_calls=[
            {"name": "workflow_list", "args": {}, "id": "list-1", "type": "tool_call"}]),
        AIMessage(content="You have 1 workflow: Repo health check. Which one should we look at?", id="l-2"),
    ])
    agent.checkpointer = MemorySaver()
    graph = agent.register_agent()
    assert session.can_ask is True
    config = {"configurable": {"thread_id": run_id}}
    cards, finished = await _run_builder(
        graph, {"messages": [{"role": "user", "content": "show me my workflows"}]}, config)
    assert finished.interrupts == () and session.browsed is True and session.ask_rounds == 0
    assert finished.values["messages"][-1].content.startswith("You have 1 workflow")
    assert not finished.values["messages"][-1].tool_calls
    stages = [b["stage"] for b in _card_events(cards, "WORKFLOW_BUILD")]
    assert "asking" not in stages and stages[-1] == "done" and session.outcome == "answered"
    assert _card_events(cards, "WORKFLOW_DRAFT") == [] and len(fake_store.rows) == 1  # nothing built or changed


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

    # The builder's list: no other conversation's unsaved agent draft, step counts, a plain-text name filter.
    here = await store.create(OWNER, {**draft, "name": "Here 100%", "nodes": [{"id": "a"}, {"id": "b"}]},
                              origin="agent", status="draft", source_conversation_id=CONV)
    seen = {w["id"]: w for w in await store.list_for_builder(OWNER, CONV, query="", limit=50, offset=0)}
    assert here in seen and agent in seen and mine in seen and fresh not in seen
    assert seen[here]["steps"] == 2 and seen[mine]["steps"] == 0
    assert [w["id"] for w in await store.list_for_builder(OWNER, CONV, query="100%", limit=50, offset=0)] == [here]
    assert await store.list_for_builder(OWNER, CONV, query="_", limit=50, offset=0) == []
    assert await store.list_for_builder(OTHER, CONV, query="", limit=50, offset=0) == []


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


# -- the user's workflows: read, and open after approval ------------------------------


async def test_workflow_list_is_the_owners_without_other_conversations_unsaved_drafts(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest",
                            draft={"version": 1, "name": "Morning digest", "nodes": [{"id": "a"}], "edges": []})
    kept = fake_store.seed(OWNER, status="active", conversation="c-elsewhere", name="Kept from elsewhere")
    here = fake_store.seed(OWNER, name="This chat's draft")
    elsewhere = fake_store.seed(OWNER, conversation="c-elsewhere", name="Another chat's draft")
    theirs = fake_store.seed(OTHER, origin="user", status="active", name="Not mine")
    session, _ = _session(m, fake_store)
    listed = await _call(_tools(m, session), "workflow_list")
    ids = {w["id"] for w in listed["workflows"]}
    assert ids == {saved, kept, here} and not ids & {elsewhere, theirs}
    morning = next(w for w in listed["workflows"] if w["id"] == saved)
    assert morning == {**morning, "name": "Morning digest", "status": "active", "steps": 1, "published": False}
    assert "nextOffset" not in listed and "instructions" in listed["note"]
    found = await _call(_tools(m, session), "workflow_list", query="  morning ")
    assert [w["id"] for w in found["workflows"]] == [saved]


async def test_workflow_list_is_capped_and_paged(m, fake_store):
    for i in range(m.tool.MAX_LIST_RESULTS + 5):
        fake_store.seed(OWNER, origin="user", status="active", name=f"W{i}")
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    first = await _call(tools, "workflow_list")
    assert len(first["workflows"]) == m.tool.MAX_LIST_RESULTS and first["nextOffset"] == m.tool.MAX_LIST_RESULTS
    second = await _call(tools, "workflow_list", offset=first["nextOffset"])
    assert len(second["workflows"]) == 5 and "nextOffset" not in second
    args = m.tool._ListArgs
    with pytest.raises(Exception):
        args.model_validate({"offset": m.tool.MAX_LIST_OFFSET + 1})


async def test_workflow_read_shows_only_what_the_builder_may_see_and_changes_nothing(m, fake_store):
    draft = {"version": 1, "name": "Morning digest", "nodes": [
        {"id": "manual", "kind": "trigger.manual", "label": "Start", "position": {"x": 1, "y": 2}}], "edges": []}
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest", draft=draft)
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    read = await _call(tools, "workflow_read", workflow_id=saved)
    assert read["workflowId"] == saved and read["status"] == "active"
    assert all("position" not in node for node in read["draft"]["nodes"])
    assert session.workflow_id is None and fake_store.rows[saved]["draft_rev"] == 0 and events == []
    for hidden in (fake_store.seed(OTHER, origin="user", status="active"),
                   fake_store.seed(OWNER, conversation="c-elsewhere"), str(uuid.uuid4())):
        assert "error" in await _call(tools, "workflow_read", workflow_id=hidden)
    with pytest.raises(Exception):
        m.tool._ReadArgs.model_validate({"workflow_id": "../../etc"})


async def test_workflow_open_retargets_the_build_to_the_owners_workflow(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest", live=1)
    session, events = _session(m, fake_store)
    tools = _tools(m, session)
    # Another user's workflow, another chat's unsaved draft, a name that is not the workflow's: refused.
    theirs = fake_store.seed(OTHER, origin="user", status="active", name="Morning digest")
    assert (await _call(tools, "workflow_open", workflow_id=theirs, name="Morning digest"))["ok"] is False
    other_chat = fake_store.seed(OWNER, conversation="c-elsewhere", name="Morning digest")
    assert (await _call(tools, "workflow_open", workflow_id=other_chat, name="Morning digest"))["ok"] is False
    assert (await _call(tools, "workflow_open", workflow_id=saved, name="Evening digest"))["ok"] is False
    assert session.workflow_id is None

    opened = await _call(tools, "workflow_open", workflow_id=saved, name="Morning  digest")
    assert opened["ok"] is True and session.workflow_id == saved and session.existing
    assert (await _call(tools, "draft_get"))["workflowId"] == saved
    patched = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert patched["workflowId"] == saved and fake_store.rows[saved]["draft_rev"] == 1
    assert len(fake_store.rows) == 3  # no new draft
    await _call(tools, "draft_finish", summary="Adds the steps.")
    (tile,) = _card_events(events, "WORKFLOW_DRAFT")
    assert tile["workflowId"] == saved and tile["existing"] is True
    assert all(b.get("existing") is True for b in _card_events(events, "WORKFLOW_BUILD"))


async def test_workflow_open_cannot_switch_away_from_a_draft_this_build_changed(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    session, _ = _session(m, fake_store)
    tools = _tools(m, session)
    created = await _call(tools, "draft_patch", ops=GOOD_OPS)
    refused = await _call(tools, "workflow_open", workflow_id=saved, name="Morning digest")
    assert refused["ok"] is False and session.workflow_id == created["workflowId"]


@pytest.fixture(autouse=True)
def _no_grants_between_tests(m):
    """Approvals live in process memory: start and end every test with none."""
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    grants.GRANTS.clear()
    yield
    grants.GRANTS.clear()


async def test_a_bare_workflow_continues_what_the_builder_made_here_saved_or_not(m, fake_store):
    unsaved = fake_store.seed(OWNER, name="Daily report")
    session, _ = _session(m, fake_store, target=unsaved, via="latest")
    assert (await _call(_tools(m, session), "draft_get"))["workflowId"] == unsaved

    # The user saved it since: it is still the builder's own work, by a bare /workflow or a reply.
    saved = fake_store.seed(OWNER, status="active", name="Daily report")
    for via in ("latest", None):
        session, _ = _session(m, fake_store, target=saved, via=via)
        tools = _tools(m, session)
        assert (await _call(tools, "draft_get"))["workflowId"] == saved
        if via:
            patched = await _call(tools, "draft_patch", ops=GOOD_OPS)
            assert patched["ok"] is True and patched["workflowId"] == saved
    assert len(fake_store.rows) == 2  # no new draft

    # Another user's row is refused with no hint at all.
    theirs = fake_store.seed(OTHER, name="Daily report")
    session, _ = _session(m, fake_store, target=theirs, via="latest")
    assert "workflow_open" not in (await _call(_tools(m, session), "draft_get"))["note"]


async def test_a_workflow_the_builder_did_not_make_here_is_never_continued_without_a_yes(m, fake_store):
    for row in (
        fake_store.seed(OWNER, origin="user", status="active", name="Mine"),                    # the user's own
        fake_store.seed(OWNER, status="active", conversation="c-elsewhere", name="Elsewhere"),  # another chat's
    ):
        for via in ("latest", None):
            session, _ = _session(m, fake_store, target=row, via=via)
            tools = _tools(m, session)
            seen = await _call(tools, "draft_get")
            assert seen["workflowId"] is None and row in seen["note"] and "workflow_open" in seen["note"]
            assert session.refused_target["workflowId"] == row
            # A patch now starts a new draft: the row is left exactly as it was.
            created = await _call(tools, "draft_patch", ops=GOOD_OPS)
            assert created["workflowId"] != row and fake_store.rows[row]["draft_rev"] == 0


async def test_draft_new_leaves_the_earlier_draft_alone(m, fake_store):
    earlier = fake_store.seed(OWNER, name="Daily report")
    session, _ = _session(m, fake_store, target=earlier, via="latest")
    tools = _tools(m, session)
    assert (await _call(tools, "draft_new"))["ok"] is True
    created = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert created["workflowId"] != earlier and fake_store.rows[earlier]["draft_rev"] == 0
    assert (await _call(tools, "draft_new"))["ok"] is False  # not once this build changed a draft


def test_the_prompt_teaches_the_workflow_tools(m):
    prompts = importlib.import_module("deep_agents.workflow_builder.system_prompts")
    text = prompts.WORKFLOW_BUILDER_INSTRUCTIONS
    for name in ("workflow_list", "workflow_read", "workflow_open", "draft_new"):
        assert name in text
    assert "approve" in text and "publishes" in text


def test_workflow_open_needs_a_run_someone_watches(m, fake_store):
    tools = importlib.import_module("deep_agents.workflow_builder.tools")
    session, _ = _session(m, fake_store)
    context = {"user_id": OWNER, "conversation_id": CONV, "run_id": session.run_id}
    watched = {t.name for t in tools.builder_tools(session, context=context, agent_slug="workflow-builder-v1",
                                                    interactive=True, async_task_id=None)}
    headless = {t.name for t in tools.builder_tools(session, context=context, agent_slug="workflow-builder-v1",
                                                     interactive=False, async_task_id=None)}
    assert "workflow_open" in watched and "workflow_open" not in headless


async def test_an_approval_wait_is_not_work(m, monkeypatch):
    clock = {"now": 1000.0}
    monkeypatch.setattr(m.budget.time, "monotonic", lambda: clock["now"])
    build = _Build.make(m, max_seconds=100)
    build.approval_tools = frozenset({"workflow_open"})
    middleware = m.budget.BuildBudgetMiddleware(build)
    await middleware.abefore_agent({}, SimpleNamespace(stream_writer=None))
    clock["now"] += 10
    gated = AIMessage(content="", id="g1", tool_calls=[{"name": "workflow_open", "args": {}, "id": "o1"}])
    assert await middleware.aafter_model({"messages": [gated]}, None) is None
    clock["now"] += 5000  # the user takes their time to approve
    assert round(build.elapsed()) == 10
    assert (await middleware.awrap_tool_call(_request("workflow_open", "o1"), _ok)).content == "ok"
    clock["now"] += 5
    assert round(build.elapsed()) == 15


async def test_workflow_open_is_gated_in_the_real_graph_and_retargets_only_once_approved(m, fake_store, monkeypatch):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    # The build keeps the in-memory store (no agent_runtime pool in this test).
    monkeypatch.setattr(importlib.import_module("deep_agents.workflow_builder.tools"), "has_memory_pool", lambda: False)

    def build(run_id):
        conversation = f"c-{run_id}"  # one conversation per run: an approval is remembered per conversation
        agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(config={"context": {
            "user_id": OWNER, "conversation_id": conversation, "run_id": run_id, "owner_catalog": CATALOG,
            "model_overrides": {"main": "anthropic:claude-x"}, "interactive": True,
            "approval_mode": "autopilot",  # even on Autopilot, opening a saved workflow asks
        }})
        session, _ = _session(m, fake_store, run_id=run_id, conversation=conversation)
        call = {"name": "workflow_open", "args": {"workflow_id": saved, "name": "Morning digest"},
                "id": "open-1", "type": "tool_call"}
        model = _Scripted(responses=[
            AIMessage(content="", id="b-1", tool_calls=[call]),
            AIMessage(content="Done.", id="b-2"),
        ])
        agent._resolve_model = lambda spec: model
        agent.checkpointer = MemorySaver()
        return agent.register_agent(), session

    for decision, opened in (({"type": "approve"}, True), ({"type": "reject", "message": "Not that one."}, False)):
        run_id = f"r-open-{uuid.uuid4().hex[:6]}"
        graph, session = build(run_id)
        config = {"configurable": {"thread_id": run_id}}
        _, paused = await _run_builder(graph, {"messages": [{"role": "user", "content": "change my morning digest"}]}, config)
        (interrupt,) = paused.interrupts
        (request,) = interrupt.value["action_requests"]
        assert request["name"] == "workflow_open" and request["args"]["name"] == "Morning digest"
        assert [c["allowed_decisions"] for c in interrupt.value["review_configs"]] == [["approve", "reject"]]
        assert session.workflow_id is None  # nothing opened before the user answers
        _, finished = await _run_builder(graph, Command(resume={"decisions": [decision]}), config)
        assert finished.interrupts == ()
        assert (session.workflow_id == saved) is opened


# ---------------------------------------------------------------------------
# What the user allowed, remembered per conversation and per workflow (in memory)
# ---------------------------------------------------------------------------
def test_grants_are_per_owner_conversation_and_workflow_and_expire():
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    clock = {"now": 1000.0}
    book = grants.WorkflowGrants(clock=lambda: clock["now"], ttl=100)
    book.grant("u1", "c1", "w1")
    assert book.granted("u1", "c1", "w1")
    # Nothing carries over to another workflow, conversation or user, or to a malformed id.
    assert not any((book.granted("u1", "c1", "w2"), book.granted("u1", "c2", "w1"),
                    book.granted("u2", "c1", "w1"), book.granted("u1", "c1", None),
                    book.granted("u1", "c1", ""), book.granted("", "c1", "w1")))
    # A use renews it; unused for the TTL, it is gone (the user is asked again).
    clock["now"] += 90
    assert book.granted("u1", "c1", "w1")
    clock["now"] += 90
    assert book.granted("u1", "c1", "w1")
    clock["now"] += 101
    assert not book.granted("u1", "c1", "w1")
    book.grant("u1", "c1", "w1")
    book.revoke("u1", "c1", "w1")
    assert not book.granted("u1", "c1", "w1")
    book.grant("", "c1", "w1")  # no owner, no grant
    assert not book.granted("", "c1", "w1")


def test_grants_are_bounded():
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    book = grants.WorkflowGrants()
    for i in range(grants.MAX_WORKFLOWS_PER_CONVERSATION + 5):
        book.grant("u1", "c1", f"w{i}")
    assert not book.granted("u1", "c1", "w0") and book.granted("u1", "c1", f"w{grants.MAX_WORKFLOWS_PER_CONVERSATION + 4}")
    for i in range(grants.MAX_CONVERSATIONS + 5):
        book.grant("u1", f"conv{i}", "w")
    assert not book.granted("u1", "conv0", "w") and book.granted("u1", f"conv{grants.MAX_CONVERSATIONS + 4}", "w")


async def test_workflow_open_remembers_the_yes_for_that_workflow_in_that_conversation_only(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    other = fake_store.seed(OWNER, origin="user", status="active", name="Evening digest")
    session, _ = _session(m, fake_store)
    assert not session.is_granted(saved)
    assert (await _call(_tools(m, session), "workflow_open", workflow_id=saved, name="Morning digest"))["ok"] is True
    assert session.is_granted(saved) and not session.is_granted(other)

    # A later build in the same conversation continues it without asking: by a reply or a bare /workflow.
    for via in (None, "latest"):
        later, _ = _session(m, fake_store, target=saved, via=via)
        assert (await _call(_tools(m, later), "draft_get"))["workflowId"] == saved
    # …but not another workflow, another conversation, or another user's build.
    later, _ = _session(m, fake_store, target=other)
    assert (await _call(_tools(m, later), "draft_get"))["workflowId"] is None
    elsewhere, _ = _session(m, fake_store, conversation="c-elsewhere", target=saved)
    seen = await _call(_tools(m, elsewhere), "draft_get")
    assert seen["workflowId"] is None and "workflow_open" in seen["note"]
    stranger, _ = _session(m, fake_store, owner=OTHER, target=saved)
    assert (await _call(_tools(m, stranger), "draft_get"))["workflowId"] is None and stranger.refused_target is None


async def test_a_refused_open_is_not_remembered(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    session, _ = _session(m, fake_store)
    # Wrong name, and a workflow the builder may not see: nothing opens, nothing is remembered.
    assert (await _call(_tools(m, session), "workflow_open", workflow_id=saved, name="Evening digest"))["ok"] is False
    assert not session.is_granted(saved)
    hidden = fake_store.seed(OWNER, conversation="c-elsewhere", name="Their draft")
    assert (await _call(_tools(m, session), "workflow_open", workflow_id=hidden, name="Their draft"))["ok"] is False
    assert not session.is_granted(hidden)


async def test_a_write_to_a_workflow_nobody_allowed_is_refused_whatever_set_the_target(m, fake_store):
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    mine = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    session, _ = _session(m, fake_store)
    session.workflow_id, session._target_checked = mine, True  # as if some other path had set it
    tools = _tools(m, session)
    refused = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert refused["ok"] is False and refused["changed"] is False and "workflow_open" in refused["error"]
    assert fake_store.rows[mine]["draft_rev"] == 0 and session.changed is False
    finished = await _call(tools, "draft_finish", summary="Done.")
    assert finished["finished"] is False and "workflow_open" in finished["error"] and session.finished is False
    # Reading it is not writing it.
    assert (await _call(tools, "draft_get"))["workflowId"] == mine
    # Once the user allowed it in this conversation, the same write goes through.
    grants.GRANTS.grant(OWNER, CONV, mine)
    assert (await _call(tools, "draft_patch", ops=GOOD_OPS))["ok"] is True
    assert fake_store.rows[mine]["draft_rev"] == 1
    # A different conversation's grant is no grant here.
    session2, _ = _session(m, fake_store, conversation="c-2")
    session2.workflow_id, session2._target_checked = mine, True
    assert (await _call(_tools(m, session2), "draft_patch", ops=GOOD_OPS))["ok"] is False


async def test_a_grant_that_expires_mid_conversation_is_asked_for_again(m, fake_store):
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    session, _ = _session(m, fake_store)
    await _call(_tools(m, session), "workflow_open", workflow_id=saved, name="Morning digest")
    grants.GRANTS.revoke(OWNER, CONV, saved)  # what the TTL does
    later, _ = _session(m, fake_store, target=saved)
    assert (await _call(_tools(m, later), "draft_get"))["workflowId"] is None
    # The build that opened it keeps its own yes until it ends.
    assert session.is_granted(saved) and (await _call(_tools(m, session), "draft_patch", ops=GOOD_OPS))["ok"] is True


def test_the_gate_skips_only_what_the_user_already_allowed_and_asks_on_anything_odd(m, fake_store):
    agent_module = importlib.import_module("deep_agents.workflow_builder.agent")
    grants = importlib.import_module("harness.tools.workflow_builder.grants")
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    other = fake_store.seed(OWNER, origin="user", status="active", name="Evening digest")
    session, _ = _session(m, fake_store)
    gate = agent_module.open_gate(session)
    (config,) = gate.values()
    assert list(gate) == ["workflow_open"] and config["allowed_decisions"] == ["approve", "reject"]

    def asks(args, who=session):
        return agent_module.open_gate(who)["workflow_open"]["when"](SimpleNamespace(tool_call={"args": args}))

    assert asks({"workflow_id": saved, "name": "Morning digest"}) is True  # nothing allowed yet
    grants.GRANTS.grant(OWNER, CONV, saved)
    assert asks({"workflow_id": saved, "name": "Morning digest"}) is False
    assert asks({"workflow_id": other, "name": "Evening digest"}) is True
    for odd in ({}, None, {"workflow_id": None}, {"workflow_id": 7}, {"workflow_id": ""}, {"name": "Morning digest"}):
        assert asks(odd) is True
    assert agent_module.open_gate(session)["workflow_open"]["when"](SimpleNamespace(tool_call=None)) is True
    elsewhere, _ = _session(m, fake_store, conversation="c-elsewhere")
    stranger, _ = _session(m, fake_store, owner=OTHER)
    assert asks({"workflow_id": saved}, elsewhere) is True and asks({"workflow_id": saved}, stranger) is True


async def test_the_real_graph_asks_once_per_workflow_per_conversation(m, fake_store, monkeypatch):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest")
    other = fake_store.seed(OWNER, origin="user", status="active", name="Evening digest")
    monkeypatch.setattr(importlib.import_module("deep_agents.workflow_builder.tools"), "has_memory_pool", lambda: False)

    async def start(conversation, workflow_id, name):
        run_id = f"r-{uuid.uuid4().hex[:8]}"
        agent = m.agents.AGENT_REGISTRY["workflow-builder-v1"].build(config={"context": {
            "user_id": OWNER, "conversation_id": conversation, "run_id": run_id, "owner_catalog": CATALOG,
            "model_overrides": {"main": "anthropic:claude-x"}, "interactive": True, "approval_mode": "autopilot",
        }})
        session, _ = _session(m, fake_store, run_id=run_id, conversation=conversation)
        call = {"name": "workflow_open", "args": {"workflow_id": workflow_id, "name": name}, "id": "open-1",
                "type": "tool_call"}
        agent._resolve_model = lambda spec: _Scripted(responses=[
            AIMessage(content="", id=f"{run_id}-1", tool_calls=[call]), AIMessage(content="Done.", id=f"{run_id}-2")])
        agent.checkpointer = MemorySaver()
        graph = agent.register_agent()
        config = {"configurable": {"thread_id": run_id}}
        _, state = await _run_builder(graph, {"messages": [{"role": "user", "content": "change it"}]}, config)
        return graph, config, session, state

    async def answer(graph, config, decision):
        _, state = await _run_builder(graph, Command(resume={"decisions": [decision]}), config)
        return state

    # 1. First time in this conversation: asked; the yes opens it.
    graph, config, session, state = await start("c-a", saved, "Morning digest")
    assert state.interrupts and session.workflow_id is None
    assert (await answer(graph, config, {"type": "approve"})).interrupts == () and session.workflow_id == saved
    # 2. A later turn, same conversation, same workflow: not asked, and it opens.
    _, _, session, state = await start("c-a", saved, "Morning digest")
    assert state.interrupts == () and session.workflow_id == saved
    # 3. Same conversation, another workflow: asked.
    _, _, session, state = await start("c-a", other, "Evening digest")
    assert state.interrupts and session.workflow_id is None
    # 4. The same workflow in another conversation: asked.
    _, _, session, state = await start("c-b", saved, "Morning digest")
    assert state.interrupts and session.workflow_id is None
    # 5. A "no" is not remembered: asked again next turn.
    graph, config, session, state = await start("c-c", saved, "Morning digest")
    assert state.interrupts
    await answer(graph, config, {"type": "reject", "message": "Not that one."})
    assert session.workflow_id is None
    _, _, session, state = await start("c-c", saved, "Morning digest")
    assert state.interrupts and session.workflow_id is None
    # 6. Even when the yes is remembered, the name must still be the workflow's.
    _, _, session, state = await start("c-a", saved, "Evening digest")
    assert state.interrupts == () and session.workflow_id is None
