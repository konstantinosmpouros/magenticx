"""Building workflows from any conversation: the group Automations (agents service, plan 50 R10).

Pinned here:

* **who may build**: only a run the bridge says so for, that someone watches and
  that is no background task; the tools are then one step away for the model,
  like every built-in group;
* ``build_workflow``'s result carries all a build needs: the rules, the step
  kinds, the other tools' definitions and the draft; once per answer;
* **ask first**: no new draft until the agent said what it does and where its
  result goes;
* the tools are owner-scoped: a step may only name the owner's agents, models,
  tools and workflows, the first two asked of the bridge when needed;
* ``draft_patch`` is atomic, lays the draft out, keeps the spec's caps, creates
  the row once (``origin='agent'``, ``status='draft'``) and stores no secret;
* **which workflow**: the conversation's own, or one ``workflow_open`` turns to;
  one the user saved is not written before they approve;
* **one approval**: ``workflow_finish`` asks in every approval mode, yes or no
  only, and only when the workflow would go through; a yes saves and publishes
  exactly what was shown, in a new process too; a no, a change meanwhile or a
  refusal leaves everything as it was;
* **a step's test** really runs it through the bridge, with what earlier tests
  brought back, and asks first when the step changes something outside;
* **the limits**: calls, refused finishes, tests, builds in one answer;
* **through a real deep agent**: an answer that ends with an open build closes
  it, one with errors is sent back once, two workflows have two cards;
* ``WORKFLOW_BUILD`` / ``WORKFLOW_DRAFT`` are CUSTOM events and the tools' calls
  get no tool card;
* the internal save / discard routes and the list; the store's SQL for them
  against real Postgres when ``WORKFLOW_STORE_TEST_DSN`` names a maintenance
  database, skipped otherwise.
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
from langgraph.types import Command
from pydantic import Field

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
    module = importlib.import_module
    return SimpleNamespace(
        abstractions=module("harness.abstractions"),
        names=module("harness.tools.workflow_builder.names"),
        rules=module("harness.tools.workflow_builder.rules"),
        session=module("harness.tools.workflow_builder.session"),
        board=module("harness.tools.workflow_builder.board"),
        events=module("harness.agui.events"),
        options=module("harness.tools.workflow_builder.options"),
        tool=module("harness.tools.workflow_builder.tool"),
        examples=module("harness.tools.workflow_builder.examples"),
        approval=module("harness.tools.workflow_builder.approval"),
        step_tests=module("harness.tools.workflow_builder.step_tests"),
        middleware=module("harness.middlewares.workflow_builds"),
        policy=module("harness.tools.approval_policy"),
        client=module("harness.tools.conversations.client"),
        normalizer=module("harness.agui.normalizer"),
        nodes=module("harness.workflows.nodes"),
        store=module("harness.workflows.store"),
        utils=module("utils.workflows"),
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
                for r in self.rows.values()
                if r["owner_user_id"] == owner and not (r["origin"] == "agent" and r["status"] == "draft")]
        return rows[offset:offset + limit]


@pytest.fixture
def fake_store(m):
    return FakeStore(m.store)


OWNED = {
    "agents": [{"id": "agent-1", "name": "Researcher", "description": "Looks things up", "kind": "platform"}],
    "models": [{"spec": "openai:gpt-x", "name": "GPT X", "provider": "openai", "default": False},
               {"spec": "anthropic:claude-x", "name": "Claude X", "provider": "anthropic", "default": True}],
}


@pytest.fixture(autouse=True)
def bridge(m, fake_store, monkeypatch):
    """The bridge's answers to the workflow calls, and every call. ``publish`` does to the
    store what the real one does."""
    answer = SimpleNamespace(value=OWNED, calls=[], check={"issues": [], "needs": []}, publish=None, test=None)

    def published(body):
        row = fake_store.rows[body["workflow_id"]]
        assert row["draft_rev"] == body["draft_rev"]
        live = not answer.check["needs"]
        row.update(status="active", **({"spec": copy.deepcopy(row["draft"]), "live_version_no": 1} if live else {}))
        return {"live": live, "liveVersionNo": 1, "nextRuns": ["2027-01-04T06:00:00Z"], "needs": answer.check["needs"]}

    async def post(self, action, body, *, check_with="", timeout_seconds=None):
        answer.calls.append((self.user_id, self.conversation_id, self.run_id, action, body))
        value = {"workflow-options": answer.value, "workflow-check": answer.check,
                 "workflow-publish": answer.publish or published, "workflow-test": answer.test}[action]
        value = value(body) if callable(value) else value
        if isinstance(value, Exception):
            raise value
        return value

    answer.did = lambda action: [body for *_, name, body in answer.calls if name == action]
    monkeypatch.setattr(m.client.ConversationCaller, "post", post)
    return answer


def _context(**over):
    return {"user_id": OWNER, "conversation_id": CONV, "run_id": str(uuid.uuid4()), "build_workflows": True, **over}


def _builds(m, store, *, target=None, live_tools=(), **over):
    """One answer's builds, and the card events they write."""
    context = _context(**over, **({"workflow_target": {"result_id": target}} if target else {}))
    builds = m.session.workflow_builds_for(context, interactive=True, async_task_id=None, live_tools=lambda: live_tools)
    builds.store = store
    events: list = []
    builds.writer = events.append
    return builds, events


def _tools(m, builds):
    return {tool.name: tool for tool in m.tool.build_workflow_tools(builds)}


async def _call(tools, tool_name, /, **args):
    return json.loads(await tools[tool_name].ainvoke(args))


async def _approved(m, builds, tools, *, card=None, **args):
    """``workflow_finish`` as it runs after a yes to ``card`` (by default, what it would ask with now)."""
    args = {"name": "Morning check", "summary": "Sets x.", **args}
    card = card or await m.approval.review(builds, {"name": "workflow_finish", "args": args, "id": "f"}, [])
    token = m.approval.APPROVED.set(card)
    try:
        return await _call(tools, "workflow_finish", **args)
    finally:
        m.approval.APPROVED.reset(token)


async def _begun(m, store, **over):
    """A new build whose purpose and destination are known."""
    builds, events = _builds(m, store, **over)
    tools = _tools(m, builds)
    await tools["build_workflow"].ainvoke({"purpose": "Sets x", "destination": "the run's result"})
    return builds, events, tools


def _card_events(events, name=None):
    out = [(e["mx_card_event"]["name"], e["mx_card_event"]["value"]) for e in events if "mx_card_event" in e]
    return [value for n, value in out if name is None or n == name]


GOOD_OPS = [
    {"op": "set_meta", "name": "Morning check"},
    {"op": "add_node", "kind": "trigger.manual", "label": "Start"},
    {"op": "add_node", "kind": "set", "label": "Remember", "config": {"values": {"x": 1}}, "after": "manual"},
    {"op": "add_node", "kind": "end", "label": "Done", "config": {"outputs": {"x": "{{state.x}}"}}, "after": "set"},
]


# -- who may build -----------------------------------------------------------------------


@pytest.mark.parametrize("over, run", [
    ({"build_workflows": False}, {}), ({"build_workflows": "yes"}, {}), ({"conversation_id": None}, {}),
    ({"run_id": None}, {}), ({"user_id": None}, {}), ({}, {"interactive": False}), ({}, {"async_task_id": "task-1"}),
])
def test_only_a_watched_run_the_bridge_allows_may_build(m, over, run):
    run = {"interactive": True, "async_task_id": None, **run}
    assert m.session.workflow_builds_for(_context(**over), live_tools=list, **run) is None
    assert m.session.workflow_builds_for(_context(), interactive=True, async_task_id=None, live_tools=list) is not None


def test_the_tools_come_as_one_group_where_the_run_may_build(m):
    registry = importlib.import_module("harness.tools.registry")
    catalogue = importlib.import_module("harness.tools.on_demand.catalogue")
    builtins = importlib.import_module("harness.tools.builtins")
    context = {"user_id": OWNER, "agent_slug": "any", "conversation_id": CONV, "run_id": "r1"}
    builds, _ = _builds(m, None)
    having = {t.name for t in registry.build_auto_attach_tools(registry.NativeToolContext(**context, workflow_builds=builds))}
    without = {t.name for t in registry.build_auto_attach_tools(registry.NativeToolContext(**context))}
    names = set(m.names.WORKFLOW_TOOL_NAMES)
    assert names <= having and not names & without and len(names) == 8
    assert names < set(catalogue.BUILTIN_GROUPS["automations"].tools)
    assert names <= builtins.MAIN_ONLY_TOOLS
    assert [n for n in m.names.WORKFLOW_TOOL_NAMES if builtins.BUILTIN_BY_NAME[n].gateable] == [
        "workflow_test_step", "workflow_finish"]


def test_every_example_is_a_valid_config_of_its_kind(m):
    assert set(m.examples.NODE_EXAMPLES) == set(m.nodes.NODE_KINDS)
    for kind, example in m.examples.NODE_EXAMPLES.items():
        m.nodes.NODE_KINDS[kind].Config.model_validate(example)


# -- starting a build ----------------------------------------------------------------------


async def test_build_workflow_brings_all_a_build_needs_once(m, fake_store):
    builds, events = _builds(m, fake_store)
    tools = _tools(m, builds)
    first = await tools["build_workflow"].ainvoke({"purpose": "Weather in Athens", "destination": "the run's result"})
    assert m.tool.BUILD_RULES in first and '"kind": "trigger.schedule"' in first and "No workflow yet" in first
    for name in m.names.WORKFLOW_TOOL_NAMES[1:]:
        assert f'"name": "{name}"' in first  # its definition: no load_tools needed
    assert "ask_user (at most" not in first.split("## Now")[1]  # both are known: nothing to ask
    assert _card_events(events, "WORKFLOW_BUILD")[0]["stage"] == "planning"
    again = await tools["build_workflow"].ainvoke({})
    assert m.tool.BUILD_RULES not in again and "## Patterns" not in again and "No workflow yet" in again and builds.build.number == 1


async def test_build_workflow_brings_the_skill_or_short_rules_where_there_is_none(m, fake_store, monkeypatch):
    async def first() -> str:
        return await _tools(m, _builds(m, fake_store)[0])["build_workflow"].ainvoke({"purpose": "a", "destination": "b"})

    skill, short = await first(), m.rules.GOOD_WORKFLOW
    assert "### Understand" in skill and "`/platform_skills/workflows/patterns/digest.md`" in skill and short not in skill
    assert "license:" not in skill and "# Workflows\n" not in skill  # neither the front matter nor the title
    monkeypatch.setattr(m.rules, "platform_skills", lambda: None)
    plain = await first()
    assert m.rules.BUILD_RULES in plain and short in plain and "/platform_skills/" not in plain


async def test_a_new_draft_waits_for_what_it_does_and_where_its_result_goes(m, fake_store):
    tools = _tools(m, _builds(m, fake_store)[0])
    assert "build_workflow" in (await _call(tools, "draft_patch", ops=GOOD_OPS))["error"]  # nothing begun
    said = await tools["build_workflow"].ainvoke({"purpose": "My reports"})
    assert "where its result should go" in said and "what the workflow should do" not in said.split("## Now")[1]
    assert "`destination`" in said.split("## Now")[1]  # the argument it goes in, by name
    refused = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert refused["changed"] is False and "ask_user" in refused["error"] and fake_store.rows == {}
    await tools["build_workflow"].ainvoke({"destination": "Slack"})  # with the answer: what was said before still holds
    assert (await _call(tools, "draft_patch", ops=GOOD_OPS))["ok"] is True


# -- the draft ------------------------------------------------------------------------------


async def test_a_patch_creates_the_agent_draft_once_and_lays_it_out(m, fake_store):
    _, events, tools = await _begun(m, fake_store)
    result = await _call(tools, "draft_patch", ops=GOOD_OPS)
    assert result["ok"] is True and result["errorCount"] == 0 and result["steps"] == 3
    row = fake_store.rows[result["workflowId"]]
    assert (row["owner_user_id"], row["origin"], row["status"], row["source_conversation_id"]) == (OWNER, "agent", "draft", CONV)
    positions = {n["id"]: n["position"] for n in row["draft"]["nodes"]}
    assert positions["manual"]["x"] < positions["set"]["x"] < positions["end"]["x"]

    again = await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "set", "label": "Keep x"}])
    assert again["workflowId"] == result["workflowId"] and len(fake_store.rows) == 1
    cards = _card_events(events, "WORKFLOW_BUILD")
    assert cards[-1]["stage"] == "building" and cards[-1]["workflowId"] == result["workflowId"]
    assert {n["id"] for n in cards[1]["graph"]["nodes"]} == {"manual", "set", "end"}
    assert "config" not in json.dumps(cards)  # the card never carries a step's config


@pytest.mark.parametrize(("kind", "config", "uses"), [
    ("trigger.schedule", {"schedule_kind": "cron", "schedule_spec": {"cron_expr": " 0 9 * * * "}}, {"cron": "0 9 * * *"}),
    ("trigger.schedule", {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": 3600}}, {"everySeconds": 3600}),
    ("trigger.schedule", {"schedule_spec": "0 9 * * *"}, {}),
    ("fetch", {"url": "https://ann:secret@www.ferries.example/api/key-123?token=abc"}, {"host": "www.ferries.example"}),
    ("fetch", {"url": "https://{{inputs.site}}/prices"}, {}),
    ("fetch", {"url": "http://[broken"}, {}),
    ("tool", {"tool": {"name": "gmail__send_email"}, "args": {"to": "ann@example.com", "body": "secret"}}, {"tool": "gmail__send_email"}),
    ("tool", {"tool": {"name": "x" * 129}}, {}),
    ("llm", {"model": "openai:gpt-x", "prompt": "secret"}, {"model": "openai:gpt-x"}),
    ("notify", {"message": "secret"}, {}),
    ("llm", None, {}),
])
def test_the_card_says_what_a_step_works_with_and_nothing_else_of_it(m, kind, config, uses):
    """The graph is saved with the answer and shared with it: no argument, recipient, prompt or rest of an address."""
    graph = m.board.graph_of({"nodes": [{"id": "a", "kind": kind, "label": "A", "config": config}]})
    assert graph["nodes"] == [{"id": "a", "kind": kind, "label": "A", **({"uses": uses} if uses else {})}]
    sent = m.events.BuildGraph.model_validate(graph).model_dump(by_alias=True, exclude_none=True)
    assert sent["nodes"] == graph["nodes"]


async def test_a_bad_operation_changes_nothing(m, fake_store):
    _, _, tools = await _begun(m, fake_store)
    result = await _call(tools, "draft_patch", ops=[*GOOD_OPS, {"op": "connect", "source": "end", "target": "ghost"}])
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
    _, _, tools = await _begun(m, fake_store)
    many = [{"op": "add_node", "kind": "set", "config": {"values": {"x": 1}}} for _ in range(40)]
    assert (await _call(tools, "draft_patch", ops=many))["ok"] is True
    result = await _call(tools, "draft_patch", ops=many[:11])
    assert result["ok"] is False and "at most 50 steps" in result["error"]
    with pytest.raises(ValueError):
        await tools["draft_patch"].ainvoke({"ops": many + many[:1]})  # over MAX_OPS per patch


async def test_steps_may_only_name_the_owners_agents_models_tools_and_workflows(m, fake_store, bridge):
    builds, _, tools = await _begun(m, fake_store)
    other_users = fake_store.seed(OTHER, origin="user", status="active")
    own = fake_store.seed(OWNER, origin="user", status="active")
    for node, error in (
        ({"kind": "tool", "config": {"tool": {"source": "mcp", "name": "not_listed"}}}, "not one the user can use"),
        ({"kind": "trigger.workflow", "config": {"workflow_id": other_users}}, "another of the user's workflows"),
    ):
        result = await _call(tools, "draft_patch", ops=[{"op": "add_node", **node}])
        assert result["ok"] is False and error in result["error"]
    assert bridge.calls == []  # asked only when a step needs it
    for node, error in (
        ({"kind": "agent", "config": {"agent_id": "someone-elses", "prompt": "go"}}, "not one of the user's agents"),
        ({"kind": "llm", "config": {"prompt": "go", "model": "x:y"}}, "not one of the user's models"),
    ):
        result = await _call(tools, "draft_patch", ops=[{"op": "add_node", **node}])
        assert result["ok"] is False and error in result["error"]
    for node in (
        {"kind": "agent", "config": {"agent_id": "agent-1", "prompt": "go"}},
        {"kind": "trigger.workflow", "config": {"workflow_id": own}},
        {"kind": "tool", "config": {"tool": {"source": "native", "name": "search_past_conversations"}}},
    ):
        assert (await _call(tools, "draft_patch", ops=[{"op": "add_node", **node}]))["ok"] is True
    assert bridge.calls == [(OWNER, CONV, builds.run_id, "workflow-options", {})]  # and once per answer


async def test_an_llm_step_without_a_model_gets_the_owners_default(m, fake_store):
    _, _, tools = await _begun(m, fake_store)
    result = await _call(tools, "draft_patch", ops=[
        *GOOD_OPS,
        {"op": "add_node", "kind": "llm", "label": "Sum up", "config": {"prompt": "Go"}, "after": "set"},
        {"op": "add_node", "kind": "llm", "label": "Chosen", "config": {"prompt": "Go", "model": "openai:gpt-x"},
         "after": "set"},
    ])
    assert result["ok"] is True, result
    [row] = fake_store.rows.values()
    assert {n["label"]: n["config"]["model"] for n in row["draft"]["nodes"] if n["kind"] == "llm"} == {
        "Sum up": "anthropic:claude-x", "Chosen": "openai:gpt-x"}


@pytest.mark.parametrize("down", ["refused", "malformed"])
async def test_without_the_bridges_answer_no_step_names_an_agent_or_a_model(m, fake_store, bridge, down):
    bridge.value = m.client.ConversationCallError("no") if down == "refused" else {"agents": "not a list"}
    _, _, tools = await _begun(m, fake_store)
    llm = [{"op": "add_node", "kind": "llm", "config": {"prompt": "Go"}}]
    assert "could not be read" in (await _call(tools, "draft_patch", ops=llm))["error"] and fake_store.rows == {}
    assert "could not be read" in (await _call(tools, "workflow_options", what="agents"))["error"]
    bridge.value = OWNED
    assert (await _call(tools, "draft_patch", ops=llm))["ok"] is True  # a failure is not remembered


def _mcp(name, server, rule=None):
    return SimpleNamespace(name=name, description="Create an issue. " * 200, args_schema={"type": "object"},
                           metadata={"mcp_server_id": server, **({"mcp_rule": rule} if rule else {})})


async def test_the_options_are_the_owners_and_every_tool_of_their_connectors(m, fake_store, bridge):
    sessions = importlib.import_module("utils.mcp_sessions")
    bridge.value = {**OWNED, "agents": [{"id": "here", "name": "Omni", "current": True, "connectors": ["gmail"], "tools_off": ["gmail/send"]},
                                        *OWNED["agents"]]}
    _, _, tools = await _begun(m, fake_store, live_tools=[_mcp("gh__create_issue", "gh"), _mcp("gmail__send", "gmail", sessions.RULE_GUARDED)])
    agents = (await _call(tools, "workflow_options", what="agents"))["agents"]
    assert [a["id"] for a in agents] == ["here", "agent-1"]
    assert (agents[0]["current"], agents[0]["connectors"], agents[0]["tools_off"]) == (True, ["gmail"], ["gmail/send"])
    assert {x["spec"] for x in (await _call(tools, "workflow_options", what="models"))["models"]} == {
        "anthropic:claude-x", "openai:gpt-x"}
    # One that always asks in a chat too: as a step it runs by itself.
    assert {"gh__create_issue", "gmail__send"} <= {t["name"] for t in (await _call(tools, "workflow_options", what="tools"))["tools"]}
    [found] = (await _call(tools, "workflow_options", what="tools", query="issue", server="gh"))["tools"]
    assert found["server"] == "gh" and len(found["description"]) <= m.tool.MAX_LISTED_DESCRIPTION


def _mail(name="create_draft", *, long=False, server="gmail"):
    """A mail tool as a run has Gmail's: called as its server calls it, without the connector.
    ``long``: with a schema too big to list whole."""
    about = {"description": "x" * 900} if long else {}
    tool = _mcp(name, server)
    tool.metadata |= {"mcp_key": f"{server}/{name}", "mcp_full_name": f"{server}__{name}"}
    tool.args_schema = {"type": "object", "required": ["to"], "properties": {
        "to": {"type": "array", "items": {"type": "string"}, **about}, "subject": {"type": "string", **about},
        "body": {"type": "string", **about}, "cc": {"type": "array", **about}, "htmlBody": {"type": "string", **about}}}
    return tool


@pytest.mark.parametrize("long", [False, True])
async def test_the_tools_come_with_their_arguments_and_one_whole_step(m, fake_store, long):
    """The live failure: a long schema was left out, and the agent said that the step takes no recipient."""
    _, _, tools = await _begun(m, fake_store, live_tools=[_mail(long=long)])
    listed = await _call(tools, "workflow_options", what="tools", query="issue", server="gmail")
    [tool] = listed["tools"]
    assert list(tool["inputSchema"]["properties"]) == ["to", "subject", "body", "cc", "htmlBody"] and tool["inputSchema"]["required"] == ["to"]
    assert len(json.dumps(tool["inputSchema"])) < 4_200
    step = listed["exampleStep"]
    assert tool["name"] == "gmail__create_draft"
    assert step["config"] == {"tool": {"source": "mcp", "name": "gmail__create_draft"},
                              "args": {"to": ["<to>"], "body": "{{nodes.write.output.text}}", "subject": "<subject>", "cc": ["<cc>"]}}
    assert "`args`, beside `tool`" in step.pop("note")
    ops = [{"op": "add_node", "id": "go", "kind": "trigger.manual"}, {"op": "add_node", "id": "write", "kind": "set", "after": "go", "config": {"values": {"text": "Hi"}}}, step]
    issues = (await _call(tools, "draft_patch", ops=ops))["issues"]
    assert issues and all("placeholder" in issue["message"] for issue in issues)  # right but for what it must fill in


@pytest.mark.parametrize("config", [
    {"tool": {"source": "mcp", "name": "create_draft", "arguments": {"to": ["a@b.co"]}}},
    {"tool": {"name": "create_draft", "server": "gmail"}, "input": {"to": ["a@b.co"]}},
    {"server": "gmail", "tool": "create_draft", "arguments": {"to": ["a@b.co"]}},
    {"tool": "gmail/create_draft", "parameters": {"to": ["a@b.co"]}},
    {"tool": {"source": "mcp", "name": "gmail__create_draft"}, "args": {"to": ["a@b.co"]}},
])
async def test_a_tool_step_is_taken_as_models_write_it(m, fake_store, config):
    builds, _, tools = await _begun(m, fake_store, live_tools=[_mail()])
    done = await _call(tools, "draft_patch", ops=[
        {"op": "add_node", "id": "go", "kind": "trigger.manual"}, {"op": "add_node", "id": "send", "kind": "tool", "after": "go", "config": config}])
    assert done["ok"] and done["issues"] == []
    settled = {"tool": {"source": "mcp", "name": "gmail__create_draft"}, "args": {"to": ["a@b.co"]}}
    assert builds.draft_of(await builds.current())["nodes"][1]["config"] == settled
    # A patch of the step: what is written now replaces what was there.
    patch = {"op": "update_node", "id": "send", "config_patch": {"tool": {"name": "create_draft", "arguments": {"to": ["new@b.co"]}}}}
    assert (await _call(tools, "draft_patch", ops=[patch]))["issues"] == []
    assert builds.draft_of(await builds.current())["nodes"][1]["config"]["args"] == {"to": ["new@b.co"]}


async def test_a_short_name_two_connectors_have_is_asked_about(m, fake_store):
    tools_of = [_mail("reply"), _mail("reply", server="outlook")]
    builds, _, tools = await _begun(m, fake_store, live_tools=tools_of)

    async def write(tool, op="add_node", **more):
        start = [{"op": "add_node", "id": "go", "kind": "trigger.manual"}] if op == "add_node" else []
        return await _call(tools, "draft_patch", ops=[*start, {
            "op": op, "id": "r", **({"kind": "tool", "after": "go", "config": {"tool": tool, **more}} if start else {"config_patch": {"tool": tool}})}])

    refused = await write({"source": "mcp", "name": "reply"})
    assert refused["ok"] is False and "gmail__reply, outlook__reply" in refused["error"]
    assert (await write("reply", server="outlook"))["ok"]
    assert builds.draft_of(await builds.current())["nodes"][1]["config"]["tool"] == {"source": "mcp", "name": "outlook__reply"}


async def test_an_old_step_gets_its_full_name_with_the_next_change(m, fake_store, bridge):
    builds, _, tools = await _begun(m, fake_store, live_tools=[_mail()])
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    (row,) = fake_store.rows.values()
    row["draft"]["nodes"].insert(1, {"id": "old", "kind": "tool", "label": "Old", "config": {
        "tool": {"source": "mcp", "name": "create_draft"}, "args": {"to": ["a@b.co"]}}, "position": {"x": 0, "y": 0}})
    await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "set", "label": "Keep x"}])
    [old] = [n for n in builds.draft_of(await builds.current())["nodes"] if n["id"] == "old"]
    assert old["config"]["tool"]["name"] == "gmail__create_draft"


async def test_a_wrong_field_is_told_which_exist_and_where_it_belongs(m, fake_store):
    _, _, tools = await _begun(m, fake_store, live_tools=[_mail()])

    async def said(config: dict, kind: str = "tool") -> str:
        done = await _call(tools, "draft_patch", ops=[{"op": "add_node", "id": "x", "kind": kind, "config": config}, {"op": "remove_node", "id": "x"}])
        assert done["ok"]
        done = await _call(tools, "draft_patch", ops=[{"op": "add_node", "id": "x", "kind": kind, "config": config}])
        await _call(tools, "draft_patch", ops=[{"op": "remove_node", "id": "x"}])
        return " ".join(issue["message"] for issue in done["issues"])

    ref = {"source": "mcp", "name": "create_draft"}
    assert "'argument' is not a field here. The fields here: tool, args. Did you mean 'args'?" in await said({"tool": ref, "argument": {}})
    assert "The fields here: source, name." in await said({"tool": {**ref, "version": 2}})
    assert "It belongs inside 'tool'." in await said({"tool": ref, "name": "x"})
    assert "'retry' is not a field here" in (text := await said({"tool": ref, "retry": {}})) and "in the step's settings" in text
    # An operation with a field of another one, and settings that are wrong.
    add = {"op": "add_node", "kind": "set", "settings": {"retry": {}}}
    wrong = (await _call(tools, "draft_patch", ops=[add]))["error"]
    assert "Operation 1 (add_node, settings): 'settings' is not a field here." in wrong and "inside settings_patch" in wrong
    await _call(tools, "draft_patch", ops=[{"op": "add_node", "id": "s", "kind": "set"}])
    assert "The fields here: retry, on_error" in (await _call(tools, "draft_patch", ops=[
        {"op": "update_node", "id": "s", "settings_patch": {"tries": 3}}]))["error"]


@pytest.mark.parametrize(("args", "said"), [
    ({"to": ["a@b.co", "a@b.co"], "cc": "c@d.co", "body": "to x@y.z"}, {"to": ["a@b.co", "c@d.co"]}),
    ({"channel_id": "#eng", "text": "{{nodes.write.output.text}}"}, {"to": ["#eng"]}),
    ({"to": "{{nodes.read.output.result.from}}", "bcc": ["me@b.co"]}, {"to": ["me@b.co"], "toFromData": True}),
    ({"message": {"toRecipients": [{"emailAddress": {"address": "a@b.co", "name": "Ann"}}]}}, {"to": ["a@b.co"]}),
    ({"messageId": "1"}, {}),
    (None, {}),
])
def test_who_a_step_sends_to(m, args, said):
    assert m.approval.goes_to(args) == said


async def test_the_agent_reads_what_a_step_returns_and_hears_of_a_path_that_skips_it(m, fake_store):
    """The live failure: a fetch's answer read without ``body`` was called clean, then failed the run."""
    _, _, tools = await _begun(m, fake_store)
    declared = m.nodes.NODE_KINDS["fetch"].output_entry()
    shown = (await _call(tools, "workflow_node_schema", kinds=["fetch", "condition", "nope"]))["kinds"]
    assert shown[0]["output"] == declared and declared["resultField"] == "body"
    assert shown[1]["example"]["rules"] and "true" in shown[1]["wiring"] and "error" in shown[2]

    patched = await _call(tools, "draft_patch", ops=[
        {"op": "add_node", "id": "start", "kind": "trigger.manual"},
        {"op": "add_node", "id": "weather", "kind": "fetch", "config": {"url": "https://api.acme.test/now"}, "after": "start"},
        {"op": "add_node", "id": "done", "kind": "end", "after": "weather",
         "config": {"outputs": {"temperature": "{{nodes.weather.output.current.temperature_2m}}"}}},
    ])
    assert patched["ok"] is True and patched["errorCount"] == 1 and "draft_patch" in patched["next"]
    assert "Did you mean 'nodes.weather.output.body.current.temperature_2m'?" in json.dumps(patched["issues"])
    assert (await _call(tools, "workflow_finish", name="x", summary="Gets it."))["finished"] is False
    fixed = await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "done", "config_patch": {
        "outputs": {"temperature": "{{nodes.weather.output.body.current.temperature_2m}}"}}}])
    assert fixed["errorCount"] == 0 and "workflow_finish" in fixed["next"]


SECRET_OPS = [
    {"op": "add_node", "kind": "trigger.manual", "label": "Start"},
    {"op": "add_node", "kind": "fetch", "id": "get", "label": "Get", "after": "manual",
     "config": {"url": "https://api.acme.test/v1",
                "headers": {"Authorization": "Bearer sk-live-0123456789", "Accept": "application/json"}}},
]


async def test_a_literal_secret_is_never_stored_and_a_legacy_one_never_shown(m, fake_store):
    _, events, tools = await _begun(m, fake_store)
    result = await _call(tools, "draft_patch", ops=SECRET_OPS)
    assert result["ok"] is True and "'Authorization' on 'get'" in result["note"]
    row = fake_store.rows[result["workflowId"]]
    get = next(n for n in row["draft"]["nodes"] if n["id"] == "get")
    assert get["config"]["headers"] == {"Authorization": "", "Accept": "application/json"}
    assert "sk-live" not in json.dumps([result, row["draft"], events], default=str)

    get["config"]["headers"]["Authorization"] = "Bearer sk-live-legacy-0001"  # saved before R11
    read = json.dumps(await _call(tools, "workflow_read", workflow_id=result["workflowId"]))
    state = await tools["build_workflow"].ainvoke({})
    assert "sk-live" not in read + state and "[saved secret]" in read and "[saved secret]" in state


# -- which draft ------------------------------------------------------------------------------


async def test_a_follow_up_changes_the_conversations_workflow_and_writes_no_saved_one(m, fake_store):
    for row, writes in ((fake_store.seed(OWNER), 2), (fake_store.seed(OWNER, status="active"), 0),
                        (fake_store.seed(OWNER, origin="user", status="active"), 0)):
        builds, _ = _builds(m, fake_store, target=row)
        tools = _tools(m, builds)
        assert row in await tools["build_workflow"].ainvoke({})  # no purpose needed: it has one
        assert (await _call(tools, "draft_patch", ops=GOOD_OPS))["workflowId"] == row
        # And without starting over: "make it 9 instead" is one patch.
        later, _ = _builds(m, fake_store, target=row)
        patched = await _call(_tools(m, later), "draft_patch", ops=[{"op": "set_meta", "name": "At 9"}])
        assert patched["workflowId"] == row and fake_store.rows[row]["draft_rev"] == writes
    assert len(fake_store.rows) == 3


async def test_a_target_this_conversation_may_not_see_is_never_named_or_changed(m, fake_store):
    for row in (fake_store.seed(OTHER), fake_store.seed(OWNER, conversation="c-elsewhere")):
        builds, _ = _builds(m, fake_store, target=row)
        tools = _tools(m, builds)
        refused = await _call(tools, "draft_patch", ops=GOOD_OPS)
        assert refused["ok"] is False and row not in refused["error"]
        await tools["build_workflow"].ainvoke({"purpose": "Sets x", "destination": "the result"})
        created = await _call(tools, "draft_patch", ops=GOOD_OPS)
        assert created["workflowId"] != row and fake_store.rows[row]["draft_rev"] == 0


async def test_a_change_the_user_makes_meanwhile_wins_over_the_agents_copy(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active")
    builds, _ = _builds(m, fake_store, target=saved)
    tools = _tools(m, builds)
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    await fake_store.save_draft(OWNER, saved, {"version": 1, "name": "Theirs", "nodes": [], "edges": []}, expected_rev=0)
    assert "changed this workflow" in (await _call(tools, "draft_patch", ops=GOOD_OPS))["error"]
    assert "Theirs" in await tools["build_workflow"].ainvoke({}) and builds.build.copy is None
    assert (await _call(tools, "draft_patch", ops=GOOD_OPS))["ok"] is True
    assert fake_store.rows[saved]["draft"]["name"] == "Theirs"


async def test_a_separate_workflow_leaves_the_earlier_draft_alone(m, fake_store):
    earlier = fake_store.seed(OWNER, name="Daily report")
    for ask in ({"separate": True}, None):
        builds, _ = _builds(m, fake_store, target=earlier)
        tools = _tools(m, builds)
        if ask is None:  # it looked at the earlier one first
            await tools["build_workflow"].ainvoke({})
        brief = {"purpose": "Sets x", "destination": "the result", "separate": True}
        await tools["build_workflow"].ainvoke(brief)
        created = await _call(tools, "draft_patch", ops=GOOD_OPS)
        assert created["workflowId"] != earlier and fake_store.rows[earlier]["draft_rev"] == 0
        assert "workflow_finish" in (await _call(tools, "build_workflow", separate=True))["error"]  # one at a time


async def test_a_follow_up_that_changes_nothing_writes_no_card(m, fake_store):
    mine = fake_store.seed(OWNER)
    builds, events = _builds(m, fake_store, target=mine)
    tools = _tools(m, builds)
    await tools["build_workflow"].ainvoke({})
    await _call(tools, "workflow_options", what="tools")
    assert (await _call(tools, "workflow_finish", name="Seeded", summary="Nothing changed."))["finished"] is False
    assert await builds.end() is None and _card_events(events, "WORKFLOW_DRAFT") == [] and builds.build.outcome == "answered"

    builds, events = _builds(m, fake_store, target=mine)
    await _call(_tools(m, builds), "draft_patch", ops=GOOD_OPS)
    assert _card_events(events, "WORKFLOW_BUILD")[0]["stage"] == "building"  # the first write starts the card
    await builds.end(), await builds.end()  # sent back once, then over
    assert _card_events(events, "WORKFLOW_DRAFT")[0]["workflowId"] == mine


# -- how a build ends ---------------------------------------------------------------------------


async def test_a_yes_saves_and_publishes_exactly_what_was_shown(m, fake_store, bridge):
    builds, events, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    done = await _approved(m, builds, tools, assumptions=["Runs by hand", " "])
    assert done == {**done, "finished": True, "live": True, "nextRun": "2027-01-04T06:00:00Z", "needs": []}
    row = fake_store.rows[done["workflowId"]]
    assert row["status"] == "active" and row["spec"]["name"] == "Morning check"
    [checked] = bridge.did("workflow-check")
    assert [n["config"] for n in checked["spec"]["nodes"]] == [n["config"] for n in row["spec"]["nodes"]]
    waiting, approved = _card_events(events, "WORKFLOW_DRAFT")
    same = {"name": "Morning check", "steps": 3, "issues": [], "assumptions": ["Runs by hand"],
            "buildId": builds.run_id, "workflowId": done["workflowId"], "status": "done"}
    assert waiting == {**waiting, **same, "approval": "waiting"} and "live" not in waiting
    assert approved == {**approved, **same, "approval": "approved", "live": True, "nextRun": "2027-01-04T06:00:00Z"}
    assert [b["stage"] for b in _card_events(events, "WORKFLOW_BUILD")][-2:] == ["approving", "done"]
    assert "finished" in (await _call(tools, "draft_patch", ops=GOOD_OPS))["error"]


async def test_nothing_is_saved_without_the_yes_to_this_very_workflow(m, fake_store, bridge):
    builds, _, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    args = {"name": "Morning check", "summary": "Sets x."}
    assert "not asked yet" in (await _call(tools, "workflow_finish", **args))["error"]
    card = await m.approval.review(builds, {"name": "workflow_finish", "args": args, "id": "f"}, [])
    await _call(tools, "draft_patch", ops=[{"op": "update_node", "id": "set", "config_patch": {"values": {"x": 2}}}])
    assert "changed since" in (await _approved(m, builds, tools, card=card))["error"]
    assert bridge.did("workflow-publish") == [] and next(iter(fake_store.rows.values()))["status"] == "draft"
    assert (await _approved(m, builds, tools))["live"] is True  # asked again


async def test_only_a_workflow_that_would_go_through_is_asked_about(m, fake_store, bridge):
    builds, events, tools = await _begun(m, fake_store)

    async def asked(name="Morning check", beside=()):
        call = {"name": "workflow_finish", "args": {"name": name, "summary": "s"}, "id": "f"}
        return await m.approval.review(builds, call, [call, *beside])

    assert await asked() is None  # nothing built
    await _call(tools, "draft_patch", ops=[{"op": "add_node", "kind": "set", "id": "bad"}])
    assert await asked() is None  # errors
    await _call(tools, "draft_patch", ops=[{"op": "remove_node", "id": "bad"}, *GOOD_OPS])
    assert await asked("Another name") is None
    assert await asked(beside=[{"name": "draft_patch", "args": {}, "id": "p"}]) is None
    bridge.check = {"issues": [{"nodeId": "set", "path": "x", "message": "No such model.", "severity": "error"}], "needs": []}
    assert await asked() is None
    refused = await _call(tools, "workflow_finish", name="Morning check", summary="s")
    assert refused["issues"][0]["message"] == "No such model." and "draft_patch" in refused["error"]
    bridge.check = m.client.ConversationCallError("down")
    assert await asked() is None and "could not be checked" in (
        await _call(tools, "workflow_finish", name="Morning check", summary="s"))["error"]
    assert _card_events(events, "WORKFLOW_DRAFT") == []
    bridge.check = {"issues": [], "needs": ["Sign in to Gmail."]}
    assert (await asked())["needs"] == ["Sign in to Gmail."]


async def test_what_is_missing_keeps_a_saved_workflow_from_going_live(m, fake_store, bridge):
    builds, events, tools = await _begun(m, fake_store)
    bridge.check = {"issues": [], "needs": ["Connect Slack."]}
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    done = await _approved(m, builds, tools)
    assert (done["live"], done["needs"], done["nextRun"]) == (False, ["Connect Slack."], None)
    last = _card_events(events, "WORKFLOW_DRAFT")[-1]
    assert (last["approval"], last["live"], last["needs"]) == ("approved", False, ["Connect Slack."])


async def test_the_approval_says_what_the_workflow_does_read_from_it(m, fake_store):
    sessions = importlib.import_module("utils.mcp_sessions")
    reads, sends = _mcp("gh__list", "gh"), _mcp("slack__post", "slack")
    reads.metadata[sessions.META_RULE] = sessions.RULE_READ
    builds, _, tools = await _begun(m, fake_store, live_tools=[reads, sends])
    patched = await _call(tools, "draft_patch", ops=[
        {"op": "set_meta", "name": "Digest"},
        {"op": "add_node", "id": "at", "kind": "trigger.schedule", "config": {
            "schedule_kind": "cron", "schedule_spec": {"cron_expr": "0 8 * * 1-5"}, "timezone": "Europe/Athens"}},
        {"op": "add_node", "id": "get", "kind": "tool", "label": "Get issues", "after": "at",
         "config": {"tool": {"source": "mcp", "name": "gh__list"}}},
        {"op": "add_node", "id": "post", "kind": "tool", "label": "Post them", "after": "get",
         "config": {"tool": {"source": "mcp", "name": "slack__post"}, "args": {"channel": "#eng", "cc": "{{nodes.get.output.result}}"}}},
        {"op": "add_node", "id": "hook", "kind": "fetch", "label": "Tell the site", "after": "post",
         "config": {"method": "POST", "url": "https://api.acme.test/x"}},
        {"op": "add_node", "id": "end", "kind": "end", "after": "hook"},
    ])
    assert patched["errorCount"] == 0 and patched["issues"] == []  # what it sends is the approval's to say, not a fault
    card = await m.approval.ask_about(builds, " digest ")
    assert card == {
        "name": "Digest", "existing": False, "ownChanges": False, "after": None, "needs": [],
        "schedule": {"kind": "cron", "spec": {"cron_expr": "0 8 * * 1-5"}, "timezone": "Europe/Athens"},
        "steps": ["Get issues", "Post them", "Tell the site"],
        "changes": [{"step": "Post them", "tool": "slack__post", "server": "slack", "to": ["#eng"], "toFromData": True},
                    {"step": "Tell the site", "tool": "fetch", "server": "api.acme.test"}],
        "fingerprint": card["fingerprint"],
    }


async def test_the_card_has_the_assumptions_a_small_model_wrote_as_text(m, fake_store):
    builds, _, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=[
        {"op": "set_meta", "name": "Digest"}, {"op": "add_node", "id": "go", "kind": "trigger.manual"}, {"op": "add_node", "id": "end", "kind": "end", "after": "go"}])
    call = {"name": "workflow_finish", "id": "c1", "args": {"name": "Digest", "summary": "s", "assumptions": '["Runs at 8.", "Sends nothing."]'}}
    assert await m.approval.review(builds, call, [call])
    assert builds.build.assumptions == ["Runs at 8.", "Sends nothing."]


def _live(m, fake_store, own=None):
    """A live workflow of the user's; ``own`` are changes they made and did not publish."""
    live = {"version": 1, "name": "Seeded", "nodes": [{"id": "manual", "kind": "trigger.manual", "label": "Start"},
                                                     {"id": "end", "kind": "end", "label": "Done"}],
            "edges": [{"id": "e1", "source": "manual", "target": "end"}]}
    saved = fake_store.seed(OWNER, origin="user", status="active", live=1, draft={**live, **(own or {})})
    fake_store.rows[saved]["spec"] = live
    return saved


async def test_a_saved_workflow_stays_as_it_is_until_the_yes(m, fake_store):
    saved = _live(m, fake_store, own={"description": "Mine"})
    before = copy.deepcopy(fake_store.rows[saved])
    builds, events = _builds(m, fake_store, target=saved)
    tools = _tools(m, builds)
    await _call(tools, "draft_patch", ops=[{"op": "set_meta", "name": "Morning check"}])
    card = await m.approval.ask_about(builds, "Morning check")
    assert (card["existing"], card["ownChanges"]) == (True, True)  # what they had not published goes live too
    assert fake_store.rows[saved] == before
    assert (await _approved(m, builds, tools))["live"] is True
    after = fake_store.rows[saved]
    assert after["spec"]["name"] == "Morning check" and after["spec"]["description"] == "Mine"
    assert all(d["existing"] is True for d in _card_events(events, "WORKFLOW_DRAFT"))


@pytest.mark.parametrize("status", [422, None])
async def test_a_publish_that_fails_puts_the_saved_workflow_back(m, fake_store, bridge, status):
    saved = _live(m, fake_store)
    before = copy.deepcopy(fake_store.rows[saved])
    builds, events = _builds(m, fake_store, target=saved)
    tools = _tools(m, builds)
    await _call(tools, "draft_patch", ops=[{"op": "set_meta", "name": "Morning check"}])
    bridge.publish = m.client.ConversationCallError("A step has no model.", status=status, detail={"errors": [{"message": "x"}]})
    refused = await _approved(m, builds, tools)
    assert refused["finished"] is False and "was not saved" in refused["error"] and refused["issues"]
    row = fake_store.rows[saved]
    assert (row["draft"], row["spec"], row["status"]) == (before["draft"], before["spec"], "active")
    assert [d["approval"] for d in _card_events(events, "WORKFLOW_DRAFT")] == ["waiting", "not_asked"]
    bridge.publish = None
    assert (await _approved(m, builds, tools))["live"] is True  # the agent's changes were kept


async def test_an_answer_that_got_lost_is_read_from_the_store(m, fake_store, bridge):
    builds, _, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=GOOD_OPS)

    def lost(body):
        row = fake_store.rows[body["workflow_id"]]
        row.update(status="active", spec=copy.deepcopy(row["draft"]), live_version_no=1)
        return m.client.ConversationCallError("No answer came back.")

    bridge.publish = lost
    assert (await _approved(m, builds, tools))["live"] is True


async def test_a_refusal_that_comes_again_ends_in_one_answer(m, fake_store, bridge):
    """The agent explained why it could not go on, was sent back by the app and explained it again."""
    builds, _, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=GOOD_OPS)
    bridge.check = {"issues": [{"nodeId": "set", "message": "No.", "severity": "error"}], "needs": []}
    first = await _call(tools, "workflow_finish", name="Morning check", summary="S.")
    assert first["issues"] and "same answer" not in first["error"]
    again = await _call(tools, "workflow_finish", name="Morning check", summary="S.")
    assert "same answer" in again["error"] and "once, in two sentences" in again["error"]
    assert await builds.end() is None  # not sent back


async def test_finish_is_refused_while_errors_remain_then_the_build_ends(m, fake_store):
    _, events, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=[{"op": "add_node", "kind": "set"}])  # no trigger, no values
    for _ in range(m.session.MAX_REFUSED_FINISHES):
        refused = await _call(tools, "workflow_finish", name="x", summary="A summary.")
        assert refused["finished"] is False and refused["issues"]
    assert _card_events(events, "WORKFLOW_BUILD")[-1]["stage"] == "checking"
    assert "last try" in (await _call(tools, "workflow_finish", name="x", summary="A summary."))["error"]
    (draft,) = _card_events(events, "WORKFLOW_DRAFT")
    assert (draft["status"], draft["approval"]) == ("finished_with_issues", "not_asked") and draft["issues"]


# -- testing one step ----------------------------------------------------------------------------


FETCHING = [
    {"op": "set_meta", "name": "Prices"},
    {"op": "add_node", "id": "start", "kind": "trigger.manual"},
    {"op": "add_node", "id": "get", "kind": "fetch", "label": "Get prices", "config": {"url": "https://api.acme.test/p"}, "after": "start"},
    {"op": "add_node", "id": "send", "kind": "fetch", "label": "Send them", "after": "get",
     "config": {"method": "POST", "url": "https://hook.acme.test/in", "headers": {"X-Team": "a"},
                "body": {"price": "{{nodes.get.output.body.price}}"}}},
    {"op": "add_node", "id": "ok", "kind": "approval", "config": {"message": "Fine?"}, "after": "send"},
    {"op": "add_node", "id": "done", "kind": "end", "after": "ok", "branch": "approved"},
]


@pytest.fixture
def testing(m, bridge, monkeypatch):
    """Step tests whose runs leave their output in a checkpoint, as the engine's do."""
    threads: dict[str, dict] = {}

    async def values(_checkpointer, thread_ids):
        return [threads[thread] for thread in thread_ids]

    async def nothing(*_args):
        return {}

    def tested(body):
        number = len(threads) + 1
        output = {"status": 200, "ok": True, "body": {"price": 40 + number}}
        threads[f"t{number}"] = {"nodes": {body["step_id"]: {"output": output, "error": None}}}
        return {"status": "passed", "output": output, "error": None, "durationMs": 12, "runId": f"r{number}", "threadId": f"t{number}"}

    monkeypatch.setattr(m.utils, "thread_values", values)
    monkeypatch.setattr(m.utils, "workflow_test_store", lambda: SimpleNamespace(load_pins=nothing))
    monkeypatch.setattr(m.utils, "workflow_store", lambda: None)
    monkeypatch.setattr(m.utils, "get_checkpointer", lambda: None)
    bridge.test = tested
    return bridge


async def _tested_with_a_yes(m, builds, tools, **args):
    """(what the user is asked with, what the test says after a yes)."""
    call = {"name": "workflow_test_step", "args": args, "id": "t"}
    card = await m.step_tests.review(builds, call, [call])
    token = m.approval.APPROVED.set(card)
    try:
        return card, await _call(tools, "workflow_test_step", **args)
    finally:
        m.approval.APPROVED.reset(token)


async def test_a_step_is_tested_with_what_the_earlier_ones_brought_back(m, fake_store, testing):
    builds, events, tools = await _begun(m, fake_store)
    assert (await _call(tools, "draft_patch", ops=FETCHING))["ok"] is True
    missing = await _call(tools, "workflow_test_step", step_id="send")
    assert missing["tested"] is False and "'get'" in missing["error"] and "samples" in missing["error"]

    card, got = await _tested_with_a_yes(m, builds, tools, step_id="get")
    assert card is None and got["status"] == "passed" and got["output"]["body"] == {"price": 41}
    assert testing.did("workflow-test")[0] == {
        **testing.did("workflow-test")[0], "step_id": "get", "samples": {}, "inputs": {}, "upstream_run_ids": []}

    card, got = await _tested_with_a_yes(m, builds, tools, step_id="send")
    assert card == {"workflow": "Prices", "step": "Send them", "tool": "fetch", "server": "hook.acme.test", "kind": "fetch",
                    "args": {"method": "POST", "url": "https://hook.acme.test/in", "body": {"price": 41}},
                    "fingerprint": card["fingerprint"]}
    assert got["status"] == "passed" and testing.did("workflow-test")[1]["upstream_run_ids"] == ["r1"]
    tests = [b["test"] for b in _card_events(events, "WORKFLOW_BUILD") if "test" in b]
    assert tests == [{"stepId": step, "status": status} for step in ("get", "send") for status in ("running", "passed")]

    # An example counts before what was tested: another case can be tried.
    card, _ = await _tested_with_a_yes(m, builds, tools, step_id="send", samples={"get": {"body": {"price": 0}}})
    assert card["args"]["body"] == {"price": 0}


async def test_a_tools_and_an_agents_test_show_what_they_are_given(m, fake_store, testing):
    builds, _, tools = await _begun(m, fake_store, live_tools=[_mcp("slack__post", "slack")])
    assert (await _call(tools, "draft_patch", ops=[
        {"op": "set_inputs", "inputs": [{"name": "who", "type": "string", "default": "Ann"}]},
        {"op": "add_node", "id": "start", "kind": "trigger.manual"},
        {"op": "add_node", "id": "post", "kind": "tool", "label": "Post", "after": "start",
         "config": {"tool": {"source": "mcp", "name": "slack__post"}, "args": {"text": "Hi {{input.who}}"}}},
        {"op": "add_node", "id": "ask", "kind": "agent", "label": "Hand over", "after": "post",
         "config": {"agent_id": "agent-1", "prompt": "Greet {{input.who}}", "approval_mode": "autopilot"}},
    ]))["ok"] is True
    for step, inputs, shown in (
        ("post", {"who": "Bo"}, {"tool": "slack__post", "server": "slack", "args": {"text": "Hi Bo"}}),
        ("ask", {}, {"tool": "agent", "server": None, "args": {"prompt": "Greet Ann"}}),
    ):
        card, got = await _tested_with_a_yes(m, builds, tools, step_id=step, inputs=inputs)
        assert card == {**card, **shown} and got["status"] == "passed"


async def test_a_step_that_sends_is_never_run_without_the_yes_to_what_it_sends(m, fake_store, testing):
    builds, _, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=FETCHING)
    send = {"step_id": "send", "samples": {"get": {"body": {"price": 7}}}}
    assert "asked first" in (await _call(tools, "workflow_test_step", **send))["error"]
    call = {"name": "workflow_test_step", "args": send, "id": "t"}
    assert await m.step_tests.review(builds, call, [call, {"name": "draft_patch", "args": {}, "id": "p"}]) is None
    token = m.approval.APPROVED.set(await m.step_tests.review(builds, call, [call]))
    try:
        other = {**send, "samples": {"get": {"body": {"price": 8}}}}
        assert "asked first" in (await _call(tools, "workflow_test_step", **other))["error"]
    finally:
        m.approval.APPROVED.reset(token)
    long = {"step_id": "send", "samples": {"get": {"body": {"price": "x" * m.step_tests.MAX_SHOWN_CHARS}}}}
    assert "more than can be shown" in (await _call(tools, "workflow_test_step", **long))["error"]  # never cut
    assert testing.did("workflow-test") == []


async def test_the_limits_and_failures_of_a_test(m, fake_store, testing):
    builds, events, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=FETCHING)
    for step in ("start", "ok", "nope"):
        assert (await _call(tools, "workflow_test_step", step_id=step))["tested"] is False
    assert builds.build.tests == 0
    testing.test = {"status": "failed", "output": None, "error": "404", "durationMs": 3, "runId": "r", "threadId": "t"}
    failed = await _call(tools, "workflow_test_step", step_id="get")
    assert (failed["status"], failed["error"]) == ("failed", "404") and builds.build.test_runs == []
    testing.test = m.client.ConversationCallError("No answer")
    assert "may have run" in (await _call(tools, "workflow_test_step", step_id="get"))["error"]
    assert _card_events(events, "WORKFLOW_BUILD")[-1]["test"] == {"stepId": "get", "status": "failed"}
    testing.test = {"status": "passed", "output": "y" * 50_000}
    assert len((await _call(tools, "workflow_test_step", step_id="get"))["output"]) < 7_000
    builds.build.tests = m.step_tests.MAX_TESTS
    assert "most for one build" in (await _call(tools, "workflow_test_step", step_id="get"))["error"]


# -- the answer's builds ---------------------------------------------------------------------------


async def test_an_answer_builds_three_workflows_at_most_each_with_its_card(m, fake_store):
    builds, events = _builds(m, fake_store)
    tools = _tools(m, builds)
    for _ in range(m.session.MAX_BUILDS):
        await tools["build_workflow"].ainvoke({"purpose": "Sets x", "destination": "the result"})
        await _call(tools, "draft_patch", ops=GOOD_OPS)
        await _approved(m, builds, tools)
    assert "most for one answer" in (await _call(tools, "build_workflow"))["error"] and len(fake_store.rows) == 3
    run = builds.run_id
    assert [d["buildId"] for d in _card_events(events, "WORKFLOW_DRAFT") if d["approval"] == "approved"] == [
        run, f"{run}:2", f"{run}:3"]


async def test_an_open_build_ends_with_the_answer(m, fake_store):
    # Answered in chat with nothing built: done, no draft, never a failure.
    builds, events, _ = await _begun(m, fake_store)
    assert await builds.end() is None
    last = _card_events(events, "WORKFLOW_BUILD")[-1]
    assert last["stage"] == "done" and last["log"]["text"] == m.session.ANSWERED_TEXT
    assert _card_events(events, "WORKFLOW_DRAFT") == []

    # The store went down on the way: that empty build failed.
    builds, events, tools = await _begun(m, fake_store)

    async def down(*args, **kwargs):
        raise psycopg.OperationalError("down")

    builds.store = SimpleNamespace(get=down, create=down)
    assert "unavailable" in (await _call(tools, "draft_patch", ops=GOOD_OPS))["error"]
    assert await builds.end() is None and _card_events(events, "WORKFLOW_BUILD")[-1]["stage"] == "failed"

    # Errors left: the agent is sent back once, then the draft is closed with them.
    builds, events, tools = await _begun(m, fake_store)
    await _call(tools, "draft_patch", ops=[{"op": "add_node", "kind": "set"}])
    assert "draft_patch" in await builds.end() and builds.open and _card_events(events, "WORKFLOW_DRAFT") == []
    assert await builds.end() is None
    assert _card_events(events, "WORKFLOW_DRAFT")[0]["status"] == "finished_with_issues"

    # Nothing wrong, but the user was never asked: sent back for that, then nothing is saved.
    builds, events, tools = await _begun(m, fake_store)
    created = (await _call(tools, "draft_patch", ops=GOOD_OPS))["workflowId"]
    note = await builds.end()  # a half workflow is one the agent goes on with, not one it finishes
    assert "workflow_finish" in note and "has no step, add it" in note and "Write nothing to the user meanwhile" in note and await builds.end() is None
    (draft,) = _card_events(events, "WORKFLOW_DRAFT")
    assert (draft["status"], draft["approval"]) == ("stopped", "not_asked") and fake_store.rows[created]["status"] == "draft"


# -- the user's workflows: read, and open ------------------------------------------------------


async def test_the_list_is_the_owners_without_other_conversations_unsaved_drafts(m, fake_store):
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest",
                            draft={"version": 1, "name": "Morning digest", "nodes": [{"id": "a"}], "edges": []})
    kept = fake_store.seed(OWNER, status="active", conversation="c-elsewhere", name="Kept from elsewhere")
    here = fake_store.seed(OWNER, name="This chat's draft")
    fake_store.seed(OWNER, conversation="c-elsewhere", name="Another chat's draft")
    fake_store.seed(OTHER, origin="user", status="active", name="Not mine")
    builds, events = _builds(m, fake_store)
    tools = _tools(m, builds)
    listed = await _call(tools, "workflow_read")
    assert {w["id"] for w in listed["workflows"]} == {saved, kept, here} and "nextOffset" not in listed
    morning = next(w for w in listed["workflows"] if w["id"] == saved)
    assert morning == {**morning, "name": "Morning digest", "status": "active", "steps": 1, "published": False}
    assert [w["id"] for w in (await _call(tools, "workflow_read", query="  morning "))["workflows"]] == [saved]
    assert events == [] and not builds.open  # looking is not building

    for i in range(m.tool.MAX_LIST_RESULTS):
        fake_store.seed(OWNER, origin="user", status="active", name=f"W{i}")
    first = await _call(tools, "workflow_read")
    assert len(first["workflows"]) == first["nextOffset"] == m.tool.MAX_LIST_RESULTS
    assert len((await _call(tools, "workflow_read", offset=first["nextOffset"]))["workflows"]) == 3


async def test_reading_one_shows_only_what_this_conversation_may_see_and_changes_nothing(m, fake_store):
    draft = {"version": 1, "name": "Morning digest", "nodes": [
        {"id": "manual", "kind": "trigger.manual", "label": "Start", "position": {"x": 1, "y": 2}}], "edges": []}
    saved = fake_store.seed(OWNER, origin="user", status="active", name="Morning digest", draft=draft)
    builds, events = _builds(m, fake_store)
    tools = _tools(m, builds)
    read = await _call(tools, "workflow_read", workflow_id=saved)
    assert read["workflowId"] == saved and all("position" not in node for node in read["workflow"]["nodes"])
    assert builds.build.workflow_id is None and fake_store.rows[saved]["draft_rev"] == 0 and events == []
    for hidden in (fake_store.seed(OTHER, origin="user", status="active"),
                   fake_store.seed(OWNER, conversation="c-elsewhere"), str(uuid.uuid4())):
        assert "error" in await _call(tools, "workflow_read", workflow_id=hidden)
    with pytest.raises(ValueError):
        await tools["workflow_read"].ainvoke({"workflow_id": "../../etc"})


async def test_opening_turns_the_build_to_the_owners_workflow(m, fake_store):
    saved = _live(m, fake_store)
    builds, events = _builds(m, fake_store)
    tools = _tools(m, builds)
    # Another user's workflow, or one another chat is building: refused.
    for hidden in (fake_store.seed(OTHER), fake_store.seed(OWNER, conversation="c-elsewhere")):
        assert (await _call(tools, "workflow_open", workflow_id=hidden))["ok"] is False
    assert builds.build.workflow_id is None

    assert (await _call(tools, "workflow_open", workflow_id=saved))["ok"] is True
    renamed = [{"op": "set_meta", "name": "Morning check"}]
    assert (await _call(tools, "draft_patch", ops=renamed))["workflowId"] == saved
    assert (await _call(tools, "workflow_open", workflow_id=saved))["workflow"]["name"] == "Morning check"  # what was changed stays
    other = fake_store.seed(OWNER, origin="user", status="active", name="Evening digest")
    assert "another workflow" in (await _call(tools, "workflow_open", workflow_id=other))["error"]
    await _approved(m, builds, tools)
    tile = _card_events(events, "WORKFLOW_DRAFT")[-1]
    assert tile["workflowId"] == saved and tile["existing"] is True
    assert all(b.get("existing") is True for b in _card_events(events, "WORKFLOW_BUILD"))


# -- the approval -------------------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["always_ask", "ask_changes", "ask_selected", "autopilot", None])
def test_the_two_ask_in_every_mode_whatever_was_switched_off_and_the_rest_never_do(m, mode):
    builtins = importlib.import_module("harness.tools.builtins")
    reviews = importlib.import_module("harness.tools.workflow_builder.reviews")
    two = ["workflow_test_step", "workflow_finish"]
    policy = m.policy.build_policy(
        [], builtin_names=list(builtins.BUILTIN_BY_NAME), author_gates={}, legacy_gated={},
        context={"approval_mode": mode, "chat_allowed_tools": two} if mode else {}, approvals=dict.fromkeys(two, False),
        reviewers=reviews.workflow_reviewers(_builds(m, None)[0]),
    )
    gates = policy.interrupt_on(m.names.WORKFLOW_TOOL_NAMES)
    assert list(gates) == two
    for name, label in zip(two, ("Workflow test", "Workflow"), strict=True):
        assert gates[name]["allowed_decisions"] == ["approve", "reject"]
        call = {"name": name, "args": {}, "id": "1"}
        pinned = {m.policy.ITEMS_KEY: {"1": {"name": "Πρωί"}}}
        assert policy.should_ask(SimpleNamespace(tool_call=call, state=pinned)) is True
        assert policy.describe(call, pinned, None).endswith(f'\n{label}: {{"name": "Πρωί"}}')
        # Nothing was checked for this call: it runs unasked, and then does nothing that needs a yes.
        assert policy.should_ask(SimpleNamespace(tool_call={**call, "id": "2"}, state=pinned)) is False


# -- through a real deep agent --------------------------------------------------------------------


class _Scripted(FakeMessagesListChatModel):
    """Replays scripted replies, takes any tools, and keeps what it was sent."""

    seen: list = Field(default_factory=list)

    def bind_tools(self, tools, **kwargs):
        return self

    def _generate(self, messages, *args, **kwargs):
        self.seen.append(list(messages))
        return super()._generate(messages, *args, **kwargs)


def _use(*calls):
    """A reply that runs tools the way the model does: through ``use_tool``, but for the ones it sees."""
    made = []
    for name, args in calls:
        direct = name == "ask_user"
        made.append({"name": name if direct else "use_tool", "args": args if direct else {"name": name, "arguments": args},
                     "id": f"call-{uuid.uuid4().hex[:8]}", "type": "tool_call"})
    return AIMessage(content="", tool_calls=made)


BRIEF = ("build_workflow", {"purpose": "Sets x", "destination": "the run's result"})
PATCH = ("draft_patch", {"ops": GOOD_OPS})
FINISH = ("workflow_finish", {"name": "Morning check", "summary": "Sets x."})


@pytest.fixture
def chat(m, fake_store, monkeypatch):
    """A conversation with an ordinary deep agent: only its model, the store and the bridge are not real."""
    monkeypatch.setattr(m.session, "WorkflowStore", lambda pool: fake_store)

    class Chat:
        def __init__(self, conversation=CONV, mode="autopilot"):
            self.saver, self.conversation, self.mode = MemorySaver(), conversation, mode
            self.config = {"configurable": {"thread_id": conversation}}

        def part(self):
            """New objects for each part of a run, as in the service after a pause."""
            self.model = _Scripted(responses=self.replies or [AIMessage(content="-")], seen=[])
            model = self.model

            class Talker(m.abstractions.DeepAgent):
                name = "talker"

                def register_agent(self):
                    return self.build_deep_agent(model=model, system_prompt="Talk.")

            agent = Talker(config={"context": self.context, "run_config": {}})
            agent.use_memory = False
            agent.checkpointer = self.saver
            agent.attach_tools([])
            agent.agent = agent.register_agent()
            self.graph = agent.compiled

        async def _go(self, payload):
            self.part()
            self.cards = []
            async for mode, chunk in self.graph.astream(payload, self.config, stream_mode=["updates", "custom"]):
                if mode == "custom" and isinstance(chunk, dict) and "mx_card_event" in chunk:
                    self.cards.append(chunk)
            state = await self.graph.aget_state(self.config)
            self.messages = state.values["messages"]
            return state.interrupts

        async def say(self, *replies, **context):
            self.replies = copy.deepcopy(replies)  # a message keeps the id of its first use
            self.context = _context(conversation_id=self.conversation, approval_mode=self.mode, **context)
            return await self._go({"messages": [{"role": "user", "content": "go"}]})

        async def answer(self, value, *replies):
            self.replies = copy.deepcopy(replies)
            return await self._go(Command(resume=value))

        def approvals(self):
            return [d["approval"] for d in _card_events(self.cards, "WORKFLOW_DRAFT")]

        def stages(self):
            return [b["stage"] for b in _card_events(self.cards, "WORKFLOW_BUILD")]

        def results(self):
            return [str(x.content) for x in self.messages if isinstance(x, ToolMessage)]

    return Chat


APPROVE, REJECT = {"decisions": [{"type": "approve"}]}, {"decisions": [{"type": "reject", "message": "No."}]}


def _shown(pause, label="Workflow"):
    """What the one waiting call shows the user."""
    (request,) = pause.value["action_requests"]
    assert [c["allowed_decisions"] for c in pause.value["review_configs"]] == [["approve", "reject"]]
    return json.loads(request["description"].rsplit(f"\n{label}: ", 1)[1])


@pytest.mark.parametrize("mode", ["always_ask", "autopilot"])
async def test_a_clear_request_asks_once_and_a_yes_puts_it_live(chat, fake_store, mode):
    talk = chat(mode=mode)
    (pause,) = await talk.say(_use(BRIEF), _use(PATCH), _use(FINISH))
    assert _shown(pause)["name"] == "Morning check" and talk.stages() == ["planning", "building", "approving"]
    (row,) = fake_store.rows.values()
    assert row["status"] == "draft" and talk.approvals() == ["waiting"]
    assert await talk.answer(APPROVE, AIMessage(content="It runs.")) == ()  # in a new process
    assert row["status"] == "active" and row["spec"]["name"] == "Morning check"
    assert talk.approvals() == ["approved"] and talk.stages() == ["done"]
    (draft,) = _card_events(talk.cards, "WORKFLOW_DRAFT")
    assert draft["buildId"] == talk.context["run_id"]


async def test_after_a_no_the_agent_changes_it_and_asks_again(chat, fake_store, bridge):
    talk = chat()
    await talk.say(_use(BRIEF), _use(PATCH), _use(FINISH))
    later = ("draft_patch", {"ops": [{"op": "update_node", "id": "set", "config_patch": {"values": {"x": 9}}}]})
    (again,) = await talk.answer(REJECT, _use(later), _use(FINISH))
    assert talk.approvals() == ["declined", "waiting"] and bridge.did("workflow-publish") == []
    assert _shown(again)["name"] == "Morning check"
    assert await talk.answer(APPROVE, AIMessage(content="It runs at 9.")) == ()
    (row,) = fake_store.rows.values()
    assert next(n for n in row["spec"]["nodes"] if n["id"] == "set")["config"]["values"] == {"x": 9}


async def test_after_a_no_the_agent_may_simply_stop(chat, fake_store, bridge):
    saved = fake_store.seed(OWNER, origin="user", status="active")
    before = copy.deepcopy(fake_store.rows[saved])
    talk = chat()
    await talk.say(_use(PATCH), _use(FINISH), workflow_target={"result_id": saved})
    assert await talk.answer(REJECT, AIMessage(content="Fine, I left it.")) == ()
    assert talk.approvals() == ["declined"] and talk.stages()[-1] == "done"
    assert fake_store.rows[saved] == before and bridge.did("workflow-publish") == []


async def test_a_finish_beside_a_patch_is_not_asked_about(chat, fake_store):
    talk = chat()
    (pause,) = await talk.say(_use(BRIEF), _use(PATCH, FINISH), _use(FINISH))
    assert _shown(pause)["steps"] and talk.approvals() == ["waiting"]
    assert any('"finished": false' in text for text in talk.results())


async def test_a_step_that_sends_asks_before_its_test(chat, testing):
    talk = chat()
    send = ("workflow_test_step", {"step_id": "send"})
    (pause,) = await talk.say(_use(BRIEF), _use(("draft_patch", {"ops": FETCHING})),
                              _use(("workflow_test_step", {"step_id": "get"})), _use(send))
    assert _shown(pause, "Workflow test")["args"]["body"] == {"price": 41} and len(testing.did("workflow-test")) == 1
    (again,) = await talk.answer(REJECT, _use(send))
    assert len(testing.did("workflow-test")) == 1 and _shown(again, "Workflow test")["step"] == "Send them"
    await talk.answer(APPROVE, AIMessage(content="It works."), AIMessage(content="I can save it."))
    assert testing.did("workflow-test")[1]["step_id"] == "send" and "passed" in talk.results()[-1]


async def test_a_question_keeps_the_same_build_in_another_process(chat, fake_store):
    talk = chat()
    question = ("ask_user", {"questions": [{"question": "Where should it go?", "options": ["Here", "Slack"]}]})
    (pause,) = await talk.say(_use(("build_workflow", {"purpose": "Sets x"})), _use(question))
    assert pause.value["type"] == "ask_user" and talk.stages() == ["planning", "asking"]
    ask = importlib.import_module("harness.tools.ask_user.tool")
    given = ask.resume_value(pause.value, decision="approve", value={"answers": [{"id": "q1", "selected": ["Here"], "text": ""}]})
    assert await talk.answer(given, _use(("build_workflow", {"destination": "Here"})), _use(PATCH), _use(FINISH)) != ()
    assert talk.stages()[0] == "planning" and "asking" not in talk.stages()
    (draft,) = _card_events(talk.cards, "WORKFLOW_DRAFT")
    assert draft["status"] == "done" and draft["buildId"] == talk.context["run_id"]


async def test_after_the_users_answers_a_build_waits_for_nothing_more(chat, fake_store):
    """A small model may not repeat the answers in the arguments, and may write a list as JSON text."""
    talk = chat()
    question = ("ask_user", {"questions": [{"question": "Where should it go?", "options": ["Here", "Slack"]}]})
    (pause,) = await talk.say(_use(("build_workflow", {})), _use(question))
    ask = importlib.import_module("harness.tools.ask_user.tool")
    given = ask.resume_value(pause.value, decision="approve", value={"answers": [{"id": "q1", "selected": ["Here"], "text": ""}]})
    as_text = (PATCH[0], {"ops": json.dumps(PATCH[1]["ops"])})
    assert await talk.answer(given, _use(("build_workflow", {})), _use(as_text), _use(FINISH)) != ()
    (draft,) = _card_events(talk.cards, "WORKFLOW_DRAFT")
    assert draft["status"] == "done" and len(fake_store.rows) == 1


async def test_the_answer_closes_what_it_left_open_and_is_sent_back_once_for_errors(m, chat, fake_store):
    talk = chat()
    bad = ("draft_patch", {"ops": [{"op": "add_node", "kind": "set"}]})
    await talk.say(_use(BRIEF), _use(bad), AIMessage(content="All done!"), AIMessage(content="One step needs you."))
    notes = [x for x in talk.messages if x.additional_kwargs.get("lc_source") == m.middleware.WORKFLOW_NOTE_SOURCE]
    assert len(notes) == 1 and talk.messages[-1].content == "One step needs you."
    assert [d["status"] for d in _card_events(talk.cards, "WORKFLOW_DRAFT")] == ["finished_with_issues"]


async def test_two_workflows_in_one_answer_have_two_cards_and_two_questions(chat, fake_store):
    talk = chat()
    build = [_use(step) for step in (BRIEF, PATCH, FINISH)]
    (first,) = await talk.say(*build)
    run = talk.context["run_id"]
    (second,) = await talk.answer(APPROVE, *build)
    assert [d["buildId"] for d in _card_events(talk.cards, "WORKFLOW_DRAFT")] == [run, f"{run}:2"]
    assert await talk.answer(APPROVE, AIMessage(content="Both run.")) == ()
    assert first.id != second.id and [row["status"] for row in fake_store.rows.values()] == ["active", "active"]


async def test_past_the_calls_the_draft_is_closed_and_nothing_more_runs(m, chat, fake_store, monkeypatch):
    monkeypatch.setattr(m.middleware, "MAX_CALLS", 2)
    talk = chat()
    # Counted for each build: the one that begins it is not one of its two.
    await talk.say(*[_use(step) for step in (BRIEF, PATCH, PATCH, PATCH, PATCH, BRIEF)], AIMessage(content="Stopped."))
    assert [d["status"] for d in _card_events(talk.cards, "WORKFLOW_DRAFT")] == ["stopped"]
    results = talk.results()
    assert "reached its limit" in results[3] and all("No more workflow calls" in text for text in results[4:])


async def test_an_ordinary_answer_keeps_no_trace_of_it(chat):
    talk = chat()
    await talk.say(AIMessage(content="A schedule can do that."))
    assert talk.cards == [] and not (await talk.graph.aget_state(talk.config)).values.get("workflow_builds")


async def test_what_the_model_is_sent_does_not_depend_on_who_may_build(chat):
    sent = []
    for context in ({}, {"build_workflows": False}, {"workflow_target": {"result_id": str(uuid.uuid4())}}):
        talk = chat(conversation=f"c-{uuid.uuid4().hex[:6]}")
        await talk.say(AIMessage(content="Hello."), **context)
        sent.append(str(talk.model.seen[0][0].content))
    assert len(set(sent)) == 1


async def test_the_eval_drives_an_ordinary_agent_to_a_live_workflow(m, fake_store):
    """The eval's dry run without its database: its driver and script still fit the tools."""
    cases = importlib.import_module("evals.workflow_builder.cases")
    driver = importlib.import_module("evals.workflow_builder.driver")
    fake = importlib.import_module("evals.workflow_builder.fake_model")
    credentials = importlib.import_module("harness.models.credentials")
    env = driver.EvalEnv(owner_user_id=OWNER, model_spec="openai:gpt-5", credentials=credentials.ProviderCredentials(),
                         owner=cases.load_owner(), store=fake_store, model_for_case=fake.scripted_model_for)
    [case] = cases.select_cases(cases.load_cases(), list(fake.DRY_RUN_SCRIPTS), None)
    transcript = await driver.run_case(case, env, timeout=60)
    assert (transcript.error, transcript.status) == (None, "done") and len(transcript.ask_rounds) == 1
    assert transcript.tool_calls["draft_patch"] == 1
    assert transcript.usage.input > 0 and transcript.skill_files == []
    assert len(transcript.draft["nodes"]) == 5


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


def test_the_workflow_tools_calls_get_no_tool_card(m):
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


async def test_the_list_leaves_out_what_an_agent_is_still_building(client, internal_headers, routes_store):
    routes_store.seed(OWNER)
    kept, mine = routes_store.seed(OWNER, status="active"), routes_store.seed(OWNER, origin="user", status="draft")
    listed = {w["id"]: w for w in (await client.get(f"/workflows/{OWNER}", headers=internal_headers)).json()}
    assert set(listed) == {kept, mine} and listed[kept]["unpublished_changes"] is True  # never published
    assert "draft" not in listed[kept] and "spec" not in listed[kept]  # summaries only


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
    assert set(listed) == {template, mine}  # not what an agent is still building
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

    # The agent's list: no other conversation's unsaved agent draft, step counts, a plain-text name filter.
    here = await store.create(OWNER, {**draft, "name": "Here 100%", "nodes": [{"id": "a"}, {"id": "b"}]},
                              origin="agent", status="draft", source_conversation_id=CONV)
    seen = {w["id"]: w for w in await store.list_for_builder(OWNER, CONV, query="", limit=50, offset=0)}
    assert here in seen and agent in seen and mine in seen and fresh not in seen
    assert seen[here]["steps"] == 2 and seen[mine]["steps"] == 0
    assert [w["id"] for w in await store.list_for_builder(OWNER, CONV, query="100%", limit=50, offset=0)] == [here]
    assert await store.list_for_builder(OWNER, CONV, query="_", limit=50, offset=0) == []
    assert await store.list_for_builder(OTHER, CONV, query="", limit=50, offset=0) == []
