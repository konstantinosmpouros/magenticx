"""Deep Research moves to the model provider's search when the user's server stops (2026-12-22).

Pinned, through the agent's real middleware stack on a scripted model:

* a search the MCP server fails is answered by the provider inside the same
  call: cited sources, one search on the budget, no error for the model;
* two such searches in a row and the run stops asking the server; the card
  names the provider, and a later leg keeps it;
* one success in between and the server stays;
* a limit reported as ordinary text (no page in it) counts as a failure too;
* a page read is never replaced; after the switch its error says to search;
* no fallback without a provider search, nor for a call the budget refused;
* when the provider fails as well, the server's own error comes back.
"""
from __future__ import annotations

import importlib
import json
import uuid
from types import SimpleNamespace

import pytest
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import StructuredTool, ToolException
from langgraph.checkpoint.memory import MemorySaver

LIMIT = "You've hit the free MCP rate limit."


@pytest.fixture
def m(agents_service):
    return SimpleNamespace(
        agents=importlib.import_module("utils.agents"),
        mcp=importlib.import_module("utils.mcp_sessions"),
        session=importlib.import_module("harness.tools.deep_research.session"),
        sources=importlib.import_module("harness.middlewares.sources"),
        fallback=importlib.import_module("harness.middlewares.search_fallback"),
    )


class _Scripted(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


def _page(n):
    return json.dumps({"results": [{"url": f"https://mcp.org/{n}", "title": f"M{n}", "content": "text"}]})


class _Run:
    """One research past its plan: an MCP server that answers as told, and a provider search that is watched."""

    def __init__(self, m, monkeypatch, *, server, provider=None, spec="openai:gpt-x"):
        self.m, self.asked_server, self.asked_provider, self.cards = m, [], [], []
        answers = iter(server)

        async def search(query: str) -> str:
            self.asked_server.append(query)
            answer = next(answers)
            if isinstance(answer, Exception):
                raise answer
            return answer

        async def fetch(url: str) -> str:
            raise ToolException(LIMIT)

        async def web_search(query: str) -> str:
            self.asked_provider.append(query)
            if provider is not None:
                raise provider
            n = len(self.asked_provider)
            return json.dumps({"results": [{"url": f"https://openai.org/{n}", "title": f"P{n}", "content": "text"}]})

        async def keep_nothing(self, sources):
            return None

        monkeypatch.setattr(m.sources.SourcesMiddleware, "_keep", keep_nothing)
        meta = {m.mcp.META_WEB_SEARCH: True, m.mcp.META_SERVER: "exa"}
        self.tools = [
            StructuredTool.from_function(coroutine=search, name="web_search_exa", description="s", metadata=meta),
            StructuredTool.from_function(coroutine=fetch, name="web_fetch_exa", description="f", metadata=meta),
        ]
        self.native = StructuredTool.from_function(coroutine=web_search, name="web_search", description="p",
                                                   handle_tool_error=True)
        self.context = {"user_id": "u", "conversation_id": "c", "run_id": f"r-{uuid.uuid4().hex[:8]}",
                        "model_overrides": {"main": spec}, "agent_command": "research"}
        self.agent = self.build()
        self.session = m.session.research_session_for(self.context)
        self.session.plan = [{"id": "p1", "text": "What is it?", "status": "active"}]
        self.session.plan_started = True

    def build(self):
        agent = self.m.agents.AGENT_REGISTRY["deep-research-v1"].build(config={"context": self.context})
        agent.attach_tools(self.tools)
        agent._native_search = self.native
        agent.checkpointer = MemorySaver()
        self.model = _Scripted(responses=[AIMessage(content="x")])
        agent._resolve_model = lambda spec: self.model
        self.graph = agent.register_agent()
        return agent

    async def calls(self, *calls):
        """Run the tool calls one model turn each; their results."""
        self.model.responses = [
            *(AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"c{uuid.uuid4().hex[:8]}"}])
              for name, args in calls),
            AIMessage(content="ok"),
        ]
        self.model.i = 0
        self.session.finished = False
        out = []
        async for mode, chunk in self.graph.astream(
            {"messages": [{"role": "user", "content": "go"}]},
            {"configurable": {"thread_id": uuid.uuid4().hex}}, stream_mode=["updates", "custom"],
        ):
            if mode == "custom" and isinstance(chunk, dict) and "mx_card_event" in chunk:
                self.cards.append(chunk["mx_card_event"]["value"])
            if mode == "updates":
                for update in chunk.values():
                    for message in (update or {}).get("messages", []) if isinstance(update, dict) else []:
                        if isinstance(message, ToolMessage):
                            out.append(message)
        return out


def _search(*queries):
    return [("web_search_exa", {"query": q}) for q in queries]


async def test_a_failed_search_is_answered_by_the_provider(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT)])
    long_query = "heat pumps " * 20
    (result,) = await run.calls(*_search(long_query))

    assert result.status != "error" and result.name == "web_search_exa"
    assert "https://openai.org/1" in result.content and "[src:" in result.content
    assert run.asked_provider == [long_query.strip()]  # whole, not cut for a log line
    assert run.session.tool_calls == 1 and len(run.session.sources) == 1
    # One failure can pass by itself: the server is still the source.
    assert not run.session.search_switched and run.session.search_source["name"] == "exa"


async def test_two_in_a_row_move_the_run_to_the_provider(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT), ToolException(LIMIT)])
    results = await run.calls(*_search("a", "b", "c"))

    assert [r.status for r in results] == ["success"] * 3
    assert run.asked_server == ["a", "b"] and run.asked_provider == ["a", "b", "c"]
    assert run.session.tool_calls == 3 and len(run.session.sources) == 3
    assert run.cards[-1]["searchSource"] == {"kind": "native", "name": "OpenAI"}
    assert any("exa stopped answering" in (card.get("log") or {}).get("text", "") for card in run.cards)
    # The next leg of the same run is built again and keeps the source.
    run.build()
    assert run.session.search_source == {"kind": "native", "name": "OpenAI"}


async def test_an_answer_in_between_keeps_the_server(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT), _page(1), ToolException(LIMIT), _page(2)])
    await run.calls(*_search("a", "b", "c", "d"))
    assert run.asked_server == ["a", "b", "c", "d"] and run.asked_provider == ["a", "c"]
    assert not run.session.search_switched


async def test_a_limit_told_as_plain_text_counts(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[LIMIT, LIMIT])
    results = await run.calls(*_search("a", "b"))
    assert all("https://openai.org/" in r.content for r in results) and run.session.search_switched


async def test_a_page_read_is_not_replaced(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT), ToolException(LIMIT)])
    read = ("web_fetch_exa", {"url": "https://a.org/x"})
    before, *_searches, after = await run.calls(read, *_search("a", "b"), read)
    assert before.status == after.status == "error"
    assert "Search instead" not in before.content and LIMIT in after.content and "Search instead" in after.content
    assert run.asked_provider == ["a", "b"]


async def test_no_fallback_without_a_provider_search(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT)], spec="google:gemini-x")
    (result,) = await run.calls(*_search("a"))
    assert result.status == "error" and LIMIT in result.content and run.asked_provider == []
    assert run.agent.search_fallback(run.session) == []


async def test_a_call_the_budget_refused_is_not_a_failure(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[])
    run.session.gather_ids = {f"g{n}" for n in range(run.session.limits.max_tool_calls)}
    (result,) = await run.calls(*_search("a"))
    assert result.status == "error" and "budget" in result.content
    assert run.asked_server == run.asked_provider == [] and run.session.search_failures == 0


async def test_the_last_search_of_the_budget_is_still_answered(m, monkeypatch):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT)])
    run.session.gather_ids = {f"g{n}" for n in range(run.session.limits.max_tool_calls - 1)}
    (result,) = await run.calls(*_search("a"))
    assert result.status != "error" and "https://openai.org/1" in result.content


@pytest.mark.parametrize("error", [ToolException("no page to cite"), RuntimeError("provider down")])
async def test_when_the_provider_fails_too_the_servers_error_comes_back(m, monkeypatch, error):
    run = _Run(m, monkeypatch, server=[ToolException(LIMIT)], provider=error)
    (result,) = await run.calls(*_search("a"))
    assert result.status == "error" and LIMIT in result.content
    assert run.session.search_failures == 0 and not run.session.search_switched
