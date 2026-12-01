"""MCP is optional: a run never fails because MCP is off or a server is down.

Pinned here (the per-server sessions themselves: ``test_mcp_sessions.py``):

* with MCP off, the Agents tab never offers an MCP tool as available, a run
  does not warn that its MCP tools are "missing", and a run paused on an MCP
  tool's approval resumes into an error result the model can read;
* the built-in catalogue's fetch is remembered as failed for a short while.
"""
from __future__ import annotations

import asyncio
import importlib
from contextlib import asynccontextmanager
from types import SimpleNamespace

import pytest
from langchain.agents import create_agent
from langchain.agents.middleware import HumanInTheLoopMiddleware
from langchain_core.language_models.fake_chat_models import GenericFakeChatModel
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.checkpoint.memory import InMemorySaver
from langgraph.types import Command
from pydantic import SecretStr

from core.settings import settings
from utils import mcp_tools


# ---------------------------------------------------------------------------
# The built-in catalogue: a failed fetch is remembered briefly
# ---------------------------------------------------------------------------
def _sessions_that_fail(calls: list[None]):
    @asynccontextmanager
    async def open_sessions(_bundle):
        calls.append(None)
        yield SimpleNamespace(entries=[], available=False)

    return open_sessions


def test_a_failed_catalogue_fetch_is_not_retried_for_a_short_while(monkeypatch):
    # A cold cache and Tavily down must not make every Agents-page call wait
    # out the connect timeout again.
    monkeypatch.setattr(mcp_tools, "_FETCH_FAILED_UNTIL", {})
    calls: list[None] = []
    monkeypatch.setattr(mcp_tools, "open_mcp_sessions", _sessions_that_fail(calls))

    for _ in range(3):
        with pytest.raises(mcp_tools.MCPToolsClientError):
            asyncio.run(mcp_tools._fetch_builtin_tools())
    assert len(calls) == 1  # only the first one opened sessions

    mcp_tools._FETCH_FAILED_UNTIL["builtin"] = 0.0  # the window has passed
    with pytest.raises(mcp_tools.MCPToolsClientError):
        asyncio.run(mcp_tools._fetch_builtin_tools())
    assert len(calls) == 2


def test_no_builtin_server_configured_is_an_empty_catalogue_without_a_fetch(monkeypatch):
    monkeypatch.setattr(settings.mcp, "tavily_api_key", SecretStr(""))

    def must_not_open(_bundle):
        raise AssertionError("no built-in server is configured: nothing to open")

    monkeypatch.setattr(mcp_tools, "open_mcp_sessions", must_not_open)
    assert asyncio.run(mcp_tools.list_mcp_tools()) == []
    assert asyncio.run(mcp_tools.known_mcp_tool_keys()) == frozenset()


# ---------------------------------------------------------------------------
# Agents tab: with MCP off, MCP tools are never offered as available
# ---------------------------------------------------------------------------
@pytest.fixture
def agent_tools(agents_service):
    return importlib.import_module("utils.agent_tools")


def _declaring_agent(*refs: tuple[str, str]) -> SimpleNamespace:
    spec_module = importlib.import_module("harness.abstractions.agent_spec")
    tools = [spec_module.ToolRef(server_id=s, tool_name=t) for s, t in refs]
    return SimpleNamespace(spec=SimpleNamespace(tools=tools))


def _prime_catalog(agents_service, *keys: str) -> None:
    for key in keys:
        server_id, tool_name = key.split("/")
        agents_service.mcp_tools._MCP_TOOL_MANIFEST_CACHE[key] = agents_service.schemas.ToolManifest(
            server_id=server_id, tool_name=tool_name
        )


def test_mcp_rows_with_mcp_on_list_declared_and_catalog_tools(agents_service, agent_tools):
    _prime_catalog(agents_service, "tavily/tavily-search", "tavily/tavily-map")
    definition = _declaring_agent(("tavily", "tavily-search"))

    rows = {r.key: r for r in agent_tools._mcp_rows(definition, set())}

    assert set(rows) == {"tavily/tavily-search", "tavily/tavily-map"}
    assert all(r.available and r.unavailableReason is None for r in rows.values())
    assert rows["tavily/tavily-search"].declared and not rows["tavily/tavily-map"].declared


def test_mcp_rows_with_mcp_off_keep_declared_tools_unavailable_and_drop_the_catalog(
    agents_service, agent_tools, monkeypatch
):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    _prime_catalog(agents_service, "tavily/tavily-search", "tavily/tavily-map")
    definition = _declaring_agent(("tavily", "tavily-search"))

    rows = agent_tools._mcp_rows(definition, set())

    assert [r.key for r in rows] == ["tavily/tavily-search"]
    assert rows[0].available is False
    assert rows[0].unavailableReason == agent_tools.MCP_DISABLED_REASON == "MCP is not enabled on this deployment"


async def test_agent_tools_route_does_not_touch_mcp_when_mcp_is_off(
    client, agents_service, internal_headers, monkeypatch
):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")
    router = importlib.import_module("router.agent_tools")

    async def must_not_warm():
        raise AssertionError("no MCP call when MCP is off")

    async def no_rows(*_args, **_kwargs):
        return []

    monkeypatch.setattr(router, "list_mcp_tools", must_not_warm)
    monkeypatch.setattr(router, "list_agent_tools", no_rows)

    response = await client.get("/agents/u1/some-agent/tools", headers=internal_headers)

    assert response.status_code == 200
    assert response.json() == {"agentSlug": "some-agent", "tools": []}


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
        agents_service, monkeypatch, declared=["tavily/tavily-search"], enabled=["r-my-tools/lookup"]
    )
    assert tools == []
    assert events == [("info", "agent_tools_mcp_disabled")]


def test_a_gateway_that_lacks_declared_tools_still_warns(agents_service, monkeypatch):
    # MCP on: an absent declared tool is a real gap worth a warning.
    _tools, events = _filter(agents_service, monkeypatch, declared=["tavily/tavily-search"])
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
    deep_agent = importlib.import_module("harness.abstractions.deep_agent").DeepAgent

    @tool
    def tavily_search(query: str) -> str:
        """Search the web."""
        return "results"

    @tool
    def write_todos(todos: str) -> str:
        """A builtin the agent always has."""
        return "ok"

    checkpointer = InMemorySaver()
    config = {"configurable": {"thread_id": "paused-on-mcp"}}

    def build(tools, replies):
        middleware = [
            HumanInTheLoopMiddleware(interrupt_on={"tavily_search": True}),
            *deep_agent._ensure_platform_middleware([]),
        ]
        model = _ToolCallingFake(messages=iter(replies))
        return create_agent(model=model, tools=tools, middleware=middleware, checkpointer=checkpointer)

    call = AIMessage(content="", tool_calls=[{"id": "call-1", "name": "tavily_search", "args": {"query": "x"}}])
    paused = build([tavily_search, write_todos], [call])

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
    assert "tavily_search" in tool_messages[0].content
    assert result["messages"][-1].content == "search is unavailable right now"
