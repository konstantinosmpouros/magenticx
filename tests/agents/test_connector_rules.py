"""A reviewed connector's tool rules (plan 53): reads that run, guarded tools that always ask.

Pinned here:

* the bundle's ``read_tools`` / ``guarded_tools`` stamp the rule on the run's
  tools by the SERVER's names; a tool in both lists is guarded, any other tool
  has no rule;
* in every mode a guarded tool asks, Autopilot included; a reviewed read runs
  in "Ask before changes" and asks only in "Always ask"; every other MCP tool
  is decided as before, whatever its server's hints say;
* a workflow's Tool step never asks: it lists and runs a guarded tool, on a schedule
  too. What the user switched off stays out, and a question of the service itself
  stops the step: nobody answers it for the user.
"""
from __future__ import annotations

import contextlib
import json
from types import SimpleNamespace

import pytest
from langchain_core.tools import ToolException
from langgraph.checkpoint.memory import InMemorySaver

import harness.workflows.catalog as catalog
import harness.workflows.nodes.tool as tool_node
import harness.workflows.runner as runner
from harness.tools.approval_policy import ApprovalMode, Snapshot, build_policy
from harness.workflows.compiler import compile_workflow
from harness.workflows.strict import validate_strict
from schema.mcp_access import McpServerAccess
from utils.mcp_approvals import NOBODY_TO_ASK
from utils.mcp_sessions import META_FULL_NAME, META_KEY, META_RULE, resolve_servers
from schema.mcp_access import McpAccessBundle


def _tool(name: str, rule: str | None = None, *, read_only: bool = False, server: str = "gmail") -> SimpleNamespace:
    metadata = {META_KEY: f"{server}/{name}", "readOnlyHint": read_only, "destructiveHint": False}
    return SimpleNamespace(name=name, metadata={**metadata, **({META_RULE: rule} if rule else {})})


TOOLS = [
    _tool("search_threads", "read", read_only=True),
    _tool("create_draft"),
    _tool("claims_to_read", read_only=True),
    _tool("send_message", "guarded"),
]


@pytest.mark.parametrize(("mode", "asks"), [
    ("always_ask", {"search_threads", "create_draft", "claims_to_read", "send_message"}),
    ("ask_changes", {"create_draft", "claims_to_read", "send_message"}),
    ("ask_selected", {"create_draft", "send_message"}),
    ("autopilot", {"send_message"}),
    (None, {"send_message"}),
])
def test_what_asks_in_each_mode(mode, asks):
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context={"approval_mode": mode},
                          approvals={"gmail/create_draft": True})
    snapshot = Snapshot(mode=ApprovalMode.parse(mode), gates={"gmail/create_draft": True})
    assert {tool.name for tool in TOOLS if policy.decide(tool.name, snapshot)[0]} == asks


def test_no_choice_of_the_user_clears_a_guarded_tool():
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context={}, approvals={})
    snapshot = Snapshot(mode=ApprovalMode.ASK_SELECTED, gates={"gmail/send_message": False})
    assert policy.decide("send_message", snapshot) == (True, "guarded")


def test_allowed_for_the_chat_never_reaches_a_guarded_tool():
    context = {"approval_mode": "always_ask", "conversation_id": "c1",
               "chat_allowed_tools": ["gmail/send_message", "gmail/create_draft"]}
    policy = build_policy(TOOLS, builtin_names=[], author_gates={}, legacy_gated={}, context=context, approvals={})
    assert policy.decide("send_message", policy.start) == (True, "guarded")
    assert policy.decide("create_draft", policy.start) == (False, "allowed_in_chat")
    offers = {name: config["allowed_decisions"][4:]
              for name, config in policy.interrupt_on([tool.name for tool in TOOLS]).items()}
    assert offers["send_message"] == []
    assert offers["create_draft"] == ["allow_for_chat:gmail/create_draft"]


def test_the_bundle_carries_the_rules_and_an_older_bridges_carries_none():
    access = McpServerAccess(id="gmail", kind="catalogue", url="https://gmailmcp.googleapis.com/mcp/v1",
                             read_tools=["search_threads"], guarded_tools=["send_message"])
    [server] = resolve_servers(McpAccessBundle(servers=[access]))
    assert (server.read_tools, server.guarded_tools) == ({"search_threads"}, {"send_message"})
    [plain] = resolve_servers(McpAccessBundle(servers=[
        McpServerAccess(id="notion", kind="catalogue", url="https://mcp.notion.com/mcp")]))
    assert not plain.read_tools and not plain.guarded_tools


class _Session:
    """One server as the engine opens it: its tools by name, and what a call of each does."""

    def __init__(self, tools: dict) -> None:
        self.served, self.calls, self.available = tools, [], True
        self.outcomes = {"gmail": "ok"}

    @property
    def tools(self) -> list:
        return [self._tool(name) for name in self.served]

    @property
    def entries(self) -> list:
        return [SimpleNamespace(tool=tool, server_id="gmail", definition=SimpleNamespace(description="", inputSchema={})) for tool in self.tools]

    def _tool(self, name: str) -> SimpleNamespace:
        """``other/reply`` is another connector's; without one it is Gmail's, called as its server calls it."""
        server, _, served = name.rpartition("/")

        async def ainvoke(args):
            self.calls.append((name, args))
            if isinstance(self.served[name], Exception):
                raise self.served[name]
            return self.served[name]

        tool = _tool(served, "guarded", server=server or "gmail")
        tool.metadata[META_FULL_NAME] = f"{server or 'gmail'}__{served}"
        if any(other != name and other.rpartition("/")[2] == served for other in self.served):
            tool.name = tool.metadata[META_FULL_NAME]
        tool.ainvoke = ainvoke
        return tool


@pytest.fixture
def scheduled_run(monkeypatch):
    """Run a live workflow on its schedule, with nobody there: start, one Gmail step, end."""
    async def run(session: _Session, tool: str = "gmail__send_message") -> dict:
        @contextlib.asynccontextmanager
        async def opened(_bundle, *, owner=None):
            yield session

        async def access(**_ids):
            return McpAccessBundle(servers=[])

        monkeypatch.setattr(tool_node, "open_mcp_sessions", opened)
        monkeypatch.setattr(tool_node, "fetch_background_mcp_access", access)
        spec, issues = validate_strict({
            "version": 1, "name": "Friday mail",
            "nodes": [
                {"id": "start", "kind": "trigger.schedule", "config": {
                    "schedule_kind": "cron", "schedule_spec": {"cron_expr": "0 17 * * 5"}, "timezone": "Europe/Athens"}},
                {"id": "send", "kind": "tool", "config": {
                    "tool": {"source": "mcp", "name": tool}, "args": {"to": ["me@acme.io"], "body": "Hi"}}},
                {"id": "done", "kind": "end", "config": {"outputs": {"sent": "{{nodes.send.output.result}}"}}},
            ],
            "edges": [{"id": "a", "source": "start", "target": "send"}, {"id": "b", "source": "send", "target": "done"}],
        })
        assert spec is not None, issues
        prepared = await runner.prepare_run(
            compile_workflow(spec, checkpointer=InMemorySaver()), run_id="r1", thread_id="t1", owner_user_id="u1",
            workflow_id="w1", version_no=1, inputs={}, resume=None, store=None,
            trigger=runner.RunTrigger(kind="schedule", fired_at="2027-01-08T15:00:00Z"))
        frames = b"".join([frame async for frame in prepared.stream()]).decode("utf-8")
        return [json.loads(line[5:]) for line in frames.splitlines() if line.startswith("data:")][-1]
    return run


async def test_a_tool_step_sends_by_itself_on_a_schedule(scheduled_run):
    """Choosing the tool as a step is the permission: no mode, gate or rule of the chat stops it."""
    session = _Session({"send_message": "sent"})
    last = await scheduled_run(session)
    assert last["type"] == "RUN_FINISHED" and last["result"] == {"status": "completed", "output": {"sent": "sent"}}
    assert session.calls == [("send_message", {"to": ["me@acme.io"], "body": "Hi"})]


@pytest.mark.parametrize(("name", "served", "called"), [
    ("send_message", ["send_message"], "send_message"),  # saved before full names were kept
    ("gmail__reply", ["reply", "outlook/reply"], "reply"),  # a second connector came later: still the same tool
    ("reply", ["reply", "outlook/reply"], None),
])
async def test_a_step_runs_the_one_tool_its_name_means(scheduled_run, name, served, called):
    session = _Session(dict.fromkeys(served, "sent"))
    last = await scheduled_run(session, name)
    assert [name for name, _ in session.calls] == ([called] if called else [])
    assert called or "More than one connector has a tool 'reply'" in last["message"]


async def test_what_the_user_switched_off_still_does_not_run(scheduled_run):
    """A tool off in Plugins, or any but the reads of a Read only connector, is not in what the run opens."""
    session = _Session({"search_threads": "[]"})
    last = await scheduled_run(session)
    assert last["type"] == "RUN_ERROR" and "is not available to this run" in last["message"] and session.calls == []


async def test_a_question_of_the_service_itself_is_never_answered_for_the_user(scheduled_run):
    last = await scheduled_run(_Session({"send_message": ToolException(NOBODY_TO_ASK)}))
    assert last["type"] == "RUN_ERROR" and "The service asks the user itself" in last["message"]


async def test_the_tools_that_always_ask_in_a_chat_are_listed_for_a_tool_step(monkeypatch):
    @contextlib.asynccontextmanager
    async def opened(_bundle, *, owner=None):
        yield _Session({"send_message": "", "search_threads": ""})

    monkeypatch.setattr(catalog, "open_mcp_sessions", opened)
    bundle = McpAccessBundle(servers=[McpServerAccess(id="gmail", kind="catalogue", url="https://gmailmcp.googleapis.com/mcp/v1")])
    listed = await catalog.owner_tool_catalog("u1", bundle)
    assert {("gmail__send_message", "send_message"), ("gmail__search_threads", "search_threads")} <= {
        (tool["name"], tool.get("shortName")) for tool in listed["tools"]}
