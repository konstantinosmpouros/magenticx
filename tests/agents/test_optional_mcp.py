"""MCP is optional: a run never fails because MCP is off or a server is down.

Pinned here (the per-server sessions themselves: ``test_mcp_sessions.py``):

* the Agents tab lists the MCP tools an agent declares (there is no MCP
  catalogue to offer others from), and with MCP off never as available;
* with MCP off a run does not warn that its MCP tools are "missing", and a run
  paused on an MCP tool's approval resumes into an error result the model can
  read.
"""
from __future__ import annotations

import asyncio
import importlib
from types import SimpleNamespace

import pytest
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command


# ---------------------------------------------------------------------------
# Agents tab: the declared MCP tools, never available with MCP off
# ---------------------------------------------------------------------------
@pytest.fixture
def agent_tools(agents_service):
    return importlib.import_module("utils.agent_tools")


def _declaring_agent(*refs: tuple[str, str]) -> SimpleNamespace:
    spec_module = importlib.import_module("harness.abstractions.agent_spec")
    tools = [spec_module.ToolRef(server_id=s, tool_name=t) for s, t in refs]
    return SimpleNamespace(spec=SimpleNamespace(tools=tools))


def test_mcp_rows_with_mcp_on_list_only_the_declared_tools(agent_tools):
    definition = _declaring_agent(("notion", "search_pages"), ("github", "search_issues"),
                                  ("github", "search_issues"))

    rows = agent_tools._mcp_rows(definition, {"search_pages"})

    # Declared ones only, once each, by server then name; nothing describes them
    # before a run, so the category is the no-hints one (destructive).
    assert [r.key for r in rows] == ["github/search_issues", "notion/search_pages"]
    assert all(r.declared and r.available and r.unavailableReason is None for r in rows)
    assert all(r.category == "destructive" and r.description == "" for r in rows)
    assert [r.approval for r in rows] == [False, True]


def test_mcp_rows_with_mcp_off_keep_declared_tools_unavailable(agents_service, agent_tools, monkeypatch):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    definition = _declaring_agent(("github", "search_issues"))

    rows = agent_tools._mcp_rows(definition, set())

    assert [r.key for r in rows] == ["github/search_issues"]
    assert rows[0].available is False
    assert rows[0].unavailableReason == agent_tools.MCP_DISABLED_REASON == "MCP is not enabled on this deployment"


# ---------------------------------------------------------------------------
# A run with MCP off: declared MCP tools are expected absent, not "missing"
# ---------------------------------------------------------------------------
class _RecordingLogger:
    def __init__(self):
        self.events: list[tuple[str, str]] = []

    def info(self, event, *_args, **_kwargs):
        self.events.append(("info", event))

    def warning(self, event, *_args, **_kwargs):
        self.events.append(("warning", event))


def _filter(agents_service, monkeypatch, *, declared, enabled=()):
    base_agent = agents_service.base_agent
    recorder = _RecordingLogger()
    monkeypatch.setattr(base_agent, "logger", recorder)
    agent = base_agent.BaseAgent.__new__(base_agent.BaseAgent)
    agent.name = "stub"
    agent.config_tool_names = list(declared)
    agent.tool_config = base_agent.ToolConfig(enabled=frozenset(enabled))
    return agent._filter_live_tools([]), recorder.events


def test_no_missing_tools_warning_when_mcp_is_off(agents_service, monkeypatch):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    tools, events = _filter(
        agents_service, monkeypatch, declared=["github/search_issues"], enabled=["r-my-tools/lookup"]
    )
    assert tools == []
    assert events == [("info", "agent_tools_mcp_disabled")]


def test_a_gateway_that_lacks_declared_tools_still_warns(agents_service, monkeypatch):
    # MCP on: an absent declared tool is a real gap worth a warning.
    _tools, events = _filter(agents_service, monkeypatch, declared=["github/search_issues"])
    assert ("warning", "agent_tools_missing") in events


# ---------------------------------------------------------------------------
# Resume: a run paused on an MCP tool's approval, resumed with no MCP
# ---------------------------------------------------------------------------
class _ToolCallingFake(GenericFakeChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


def test_approving_an_mcp_tool_after_mcp_went_away_returns_an_error_to_the_model(agents_service):
    """The approved call reaches a tool node that no longer has the tool (the
    resume attached no MCP tools): the model gets an error ToolMessage it can
    read and the run carries on — nothing crashes."""
    deep_agent = importlib.import_module("harness.abstractions.deep_agent.agent").DeepAgent

    @tool
    def search_issues(query: str) -> str:
        """Search issues."""
        return "results"

    @tool
    def write_todos(todos: str) -> str:
        """A builtin the agent always has."""
        return "ok"

    checkpointer = InMemorySaver()
    config = {"configurable": {"thread_id": "paused-on-mcp"}}

    def build(tools, replies):
        middleware = [
            HumanInTheLoopMiddleware(interrupt_on={"search_issues": True}),
            *deep_agent._ensure_platform_middleware([]),
        ]
        model = _ToolCallingFake(messages=iter(replies))
        return create_agent(model=model, tools=tools, middleware=middleware, checkpointer=checkpointer)

    call = AIMessage(content="", tool_calls=[{"id": "call-1", "name": "search_issues", "args": {"query": "x"}}])
    paused = build([search_issues, write_todos], [call])

    async def run():
        first = await paused.ainvoke({"messages": [HumanMessage(content="search")]}, config)
        assert first.get("__interrupt__"), "the MCP tool call must pause for approval"
        # Resumed on a deployment (or at a moment) without MCP: builtins only.
        resumed = build([write_todos], [AIMessage(content="search is unavailable right now")])
        return await resumed.ainvoke(Command(resume={"decisions": [{"type": "approve"}]}), config)

    result = asyncio.run(run())
    tool_messages = [m for m in result["messages"] if isinstance(m, ToolMessage)]
    assert len(tool_messages) == 1
    assert tool_messages[0].status == "error"
    assert "search_issues" in tool_messages[0].content
    assert result["messages"][-1].content == "search is unavailable right now"
