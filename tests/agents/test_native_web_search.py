"""Deep Research on the model provider's own web search (plan 06, 2026-12-22).

Pinned:

* which adapters have a native search, and their exact tool shapes
  (OpenAI's Responses ``web_search`` with ``max_tool_calls: 1``; Anthropic's
  ``web_search_20250305`` with ``max_uses: 1``); Google, xAI, admin endpoints
  and custom servers have none; the bridge's list matches the adapters';
* the citation mapping of each provider's answer (OpenAI ``url_citation``,
  Anthropic ``web_search_result_location`` and ``web_search_tool_result``,
  LangChain's standard ``citation``) into ``{url, title, content}`` pages;
* through a mock HTTP transport (no real call, no cost): the real ChatOpenAI
  and ChatAnthropic send the search tool and its cap, and the tool maps the
  provider's citations — an answer with none fails closed;
* the choice order: the MCP search wins, else the provider's, else none; no
  message content changes it; the run-time command check agrees;
* end to end on a scripted model: a native search is one gathering call in the
  budget, its pages are ``[src:ID]``-marked and stamped as ``SOURCES``, each
  distinct URL is one source, the report's links number ``citedIds``, and the
  card names the source.
"""
from __future__ import annotations

import ast
import importlib
import json
import uuid
from pathlib import Path
from types import SimpleNamespace

import httpx
import httpx2
import pytest
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage
from langchain_core.tools import StructuredTool
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.types import Command
from pydantic import SecretStr

OWNER = "u-owner"
CONV = "c-native"
ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def m(agents_service):
    return SimpleNamespace(
        providers=importlib.import_module("harness.models.providers"),
        native=importlib.import_module("harness.tools.native_web_search.tool"),
        agents=importlib.import_module("utils.agents"),
        mcp=importlib.import_module("utils.mcp_sessions"),
        session=importlib.import_module("harness.tools.deep_research.session"),
        ask=importlib.import_module("harness.tools.ask_user.tool"),
        labels=importlib.import_module("harness.tools.deep_research.labels"),
        ids=importlib.import_module("harness.sources.ids"),
        agent=importlib.import_module("deep_agents.deep_research.agent"),
        commands=importlib.import_module("harness.commands.registry"),
    )


def _context(run_id, spec="openai:gpt-x", **extra):
    return {"user_id": OWNER, "conversation_id": CONV, "run_id": run_id,
            "model_overrides": {"main": spec} if spec else {}, "agent_command": "research", **extra}


def _mcp_search(m, name="tavily_search", server="tavily"):
    async def run(query: str = "") -> str:
        return ""

    return StructuredTool.from_function(coroutine=run, name=name, description="search",
                                        metadata={m.mcp.META_WEB_SEARCH: True, m.mcp.META_SERVER: server})


def _agent(m, spec="openai:gpt-x", tools=(), **extra):
    run_id = f"r-{uuid.uuid4().hex[:8]}"
    m.session.forget_research_session(run_id)
    agent = m.agents.AGENT_REGISTRY["deep-research-v1"].build(config={"context": _context(run_id, spec, **extra)})
    agent.attach_tools(list(tools))
    return agent


# -- the adapters ---------------------------------------------------------------------------------


def test_which_providers_search_natively_and_how(m):
    adapter = m.providers.provider_adapter
    assert adapter("openai").native_web_search_tool() == {"type": "web_search"}
    assert adapter("openai").native_search_bind_kwargs() == {"max_tool_calls": 1}
    assert adapter("anthropic").native_web_search_tool() == {
        "type": "web_search_20250305", "name": "web_search", "max_uses": 1}
    for provider in ("google", "xai"):
        assert adapter(provider).native_web_search is False and adapter(provider).native_web_search_tool() is None
    assert m.providers.native_search_adapter("openai:gpt-x").id == "openai"
    assert m.providers.native_search_adapter("anthropic:claude-x").id == "anthropic"
    for spec in ("google:gemini-x", "xai:grok-x", "endpoint:vllm:llama", "endpoint:custom-ab12cd:m", "", None, "bad"):
        assert m.providers.native_search_adapter(spec) is None


def test_the_bridge_lists_the_same_providers(m):
    """The bridge decides availability without asking this service: its list must match the adapters."""
    tree = ast.parse((ROOT / "magenticx/dialogue_bridge/engine/account/providers/offering.py").read_text("utf-8"))
    value = next(node.value for node in ast.walk(tree) if isinstance(node, ast.AnnAssign)
                 and getattr(node.target, "id", None) == "NATIVE_WEB_SEARCH_PROVIDERS")
    bridge = {element.value for element in value.args[0].elts}
    assert bridge == {a.id for a in m.providers.all_adapters() if a.native_web_search} == {"openai", "anthropic"}


# -- the citation mapping ---------------------------------------------------------------------------


def test_openai_url_citations_become_pages(m):
    text = "The act applies from August 2026. Fines reach 7%."
    reply = AIMessage(content=[{"type": "text", "text": text, "annotations": [
        {"type": "url_citation", "url": "https://eur-lex.europa.eu/act", "title": "AI Act", "start_index": 0, "end_index": 33},
        {"type": "url_citation", "url": "https://ft.com/fines", "title": "Fines", "start_index": 34, "end_index": 50},
        {"type": "url_citation", "url": "https://eur-lex.europa.eu/act", "title": "AI Act", "start_index": 34, "end_index": 50},
        {"type": "url_citation", "url": "javascript:alert(1)", "title": "x", "start_index": 0, "end_index": 1},
    ]}])
    pages = m.native.cited_pages(reply)
    assert [p["url"] for p in pages] == ["https://eur-lex.europa.eu/act", "https://ft.com/fines"]
    assert pages[0]["title"] == "AI Act" and pages[0]["content"].startswith("The act applies from August 2026.")
    assert "Fines reach 7%" in pages[0]["content"]


def test_an_openai_link_citation_carries_the_claim_it_follows(m):
    """What OpenAI really sends: the span is the inline link, not the words it backs."""
    def link(host):
        return f"([{host}](https://{host}/p?utm_source=openai))"

    text = (
        f"- **Python 3.15** came out in October. {link('a.org')} It drops the GIL. {link('b.org')} {link('c.org')}\n"
        f"Support ends in 2031.\n{link('d.org')}"
    )
    notes = []
    for host in ("a.org", "b.org", "c.org", "d.org"):
        start = text.index(link(host))
        notes.append({"type": "url_citation", "url": f"https://{host}/p?utm_source=openai&x=1", "title": host,
                      "start_index": start, "end_index": start + len(link(host))})
    pages = m.native.cited_pages(AIMessage(content=[{"type": "text", "text": text, "annotations": notes}]))
    assert [p["url"] for p in pages] == [f"https://{h}/p?x=1" for h in ("a.org", "b.org", "c.org", "d.org")]
    assert [p["content"] for p in pages] == [
        "Python 3.15 came out in October.", "It drops the GIL.", "It drops the GIL.", "Support ends in 2031.",
    ]


def test_anthropic_citations_and_results_become_pages(m):
    reply = AIMessage(content=[
        {"type": "server_tool_use", "id": "srv1", "name": "web_search", "input": {"query": "ai act"}},
        {"type": "web_search_tool_result", "tool_use_id": "srv1", "content": [
            {"type": "web_search_result", "url": "https://eur-lex.europa.eu/act", "title": "AI Act", "encrypted_content": "x"},
            {"type": "web_search_result", "url": "https://example.org/other", "title": "Other", "encrypted_content": "y"}]},
        {"type": "text", "text": "It applies from 2026.", "citations": [
            {"type": "web_search_result_location", "url": "https://eur-lex.europa.eu/act", "title": "AI Act",
             "cited_text": "This Regulation shall apply from 2 August 2026.", "encrypted_index": "e"}]},
    ], response_metadata={"usage": {"server_tool_use": {"web_search_requests": 1}}})
    pages = m.native.cited_pages(reply)
    assert [p["url"] for p in pages] == ["https://eur-lex.europa.eu/act", "https://example.org/other"]
    assert pages[0]["content"] == "This Regulation shall apply from 2 August 2026."
    assert m.native.searches_made(reply) == 1


def test_standard_citations_and_plain_text(m):
    reply = AIMessage(content=[{"type": "text", "text": "x", "annotations": [
        {"type": "citation", "url": "https://a.org/p", "title": "A", "cited_text": "quote"}]}])
    assert m.native.cited_pages(reply) == [{"url": "https://a.org/p", "title": "A", "content": "quote"}]
    assert m.native.cited_pages(AIMessage(content="no citations here")) == []


# -- the real chat models, on a mock transport ------------------------------------------------------


OPENAI_RESPONSE = {
    "id": "resp_1", "object": "response", "created_at": 0, "model": "gpt-x", "status": "completed",
    "parallel_tool_calls": True, "tool_choice": "auto", "tools": [],
    "output": [
        {"type": "web_search_call", "id": "ws_1", "status": "completed", "action": {"type": "search", "query": "q"}},
        {"type": "message", "id": "msg_1", "role": "assistant", "status": "completed", "content": [
            {"type": "output_text", "text": "The act applies from 2026.", "annotations": [
                {"type": "url_citation", "url": "https://eur-lex.europa.eu/act", "title": "AI Act",
                 "start_index": 0, "end_index": 26}]}]},
    ],
    "usage": {"input_tokens": 5, "output_tokens": 7, "total_tokens": 12,
              "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}},
}

ANTHROPIC_RESPONSE = {
    "id": "msg_1", "type": "message", "role": "assistant", "model": "claude-x", "stop_reason": "end_turn",
    "stop_sequence": None,
    "content": [
        {"type": "server_tool_use", "id": "srvtoolu_1", "name": "web_search", "input": {"query": "ai act"}},
        {"type": "web_search_tool_result", "tool_use_id": "srvtoolu_1", "content": [
            {"type": "web_search_result", "url": "https://eur-lex.europa.eu/act", "title": "AI Act",
             "encrypted_content": "abc", "page_age": None}]},
        {"type": "text", "text": "It applies from 2026.", "citations": [
            {"type": "web_search_result_location", "url": "https://eur-lex.europa.eu/act", "title": "AI Act",
             "cited_text": "This Regulation shall apply from 2 August 2026.", "encrypted_index": "e"}]},
    ],
    "usage": {"input_tokens": 5, "output_tokens": 7, "server_tool_use": {"web_search_requests": 1}},
}


async def test_openai_sends_its_search_tool_and_maps_the_citations(m):
    sent = []

    def handler(request: httpx.Request) -> httpx.Response:
        sent.append(json.loads(request.content))
        return httpx.Response(200, json=OPENAI_RESPONSE)

    adapter = m.providers.provider_adapter("openai")
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    tool = m.native.build_native_search_tool(
        adapter, lambda: adapter.build("gpt-x", SecretStr("sk-test"), None, http_async_client=client))
    result = json.loads(await tool.ainvoke({"query": "EU AI act dates"}))
    (payload,) = sent
    assert {"type": "web_search"} in payload["tools"] and payload["max_tool_calls"] == 1
    assert result == {"results": [{"url": "https://eur-lex.europa.eu/act", "title": "AI Act",
                                   "content": "The act applies from 2026."}]}


async def test_anthropic_sends_its_search_tool_and_maps_the_citations(m, monkeypatch):
    # The Anthropic SDK speaks httpx2, and refuses a client of the httpx package.
    sent = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        return httpx2.Response(200, json=ANTHROPIC_RESPONSE)

    chat_models = importlib.import_module("langchain_anthropic.chat_models")
    monkeypatch.setattr(chat_models, "_get_default_async_httpx_client",
                        lambda **kw: httpx2.AsyncClient(transport=httpx2.MockTransport(handler), base_url=kw["base_url"]))
    adapter = m.providers.provider_adapter("anthropic")
    tool = m.native.build_native_search_tool(adapter, lambda: adapter.build("claude-x", SecretStr("sk-ant-test"), None))
    result = json.loads(await tool.ainvoke({"query": "EU AI act dates"}))
    (payload,) = sent
    assert {"type": "web_search_20250305", "name": "web_search", "max_uses": 1} in payload["tools"]
    assert result["results"][0]["url"] == "https://eur-lex.europa.eu/act"
    assert result["results"][0]["content"] == "This Regulation shall apply from 2 August 2026."


async def test_a_search_with_no_citation_fails_closed(m):
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(json.dumps(OPENAI_RESPONSE))
        body["output"][1]["content"][0]["annotations"] = []
        return httpx.Response(200, json=body)

    adapter = m.providers.provider_adapter("openai")
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    tool = m.native.build_native_search_tool(
        adapter, lambda: adapter.build("gpt-x", SecretStr("sk-test"), None, http_async_client=client))
    message = await tool.ainvoke({"type": "tool_call", "id": "t1", "name": "web_search", "args": {"query": "q"}})
    assert message.status == "error" and "no page to cite" in message.content


# -- the choice -------------------------------------------------------------------------------------


def test_the_mcp_search_wins_over_the_providers(m):
    agent = _agent(m, "openai:gpt-x", tools=[_mcp_search(m)])
    assert [t.name for t in agent.search_tools()] == ["tavily_search"]
    assert agent.search_source() == {"kind": "mcp", "name": "tavily"}
    assert not agent.is_web_search_tool("web_search")


@pytest.mark.parametrize("spec, name", [("openai:gpt-x", "OpenAI"), ("anthropic:claude-x", "Anthropic")])
def test_the_providers_search_when_there_is_no_mcp(m, spec, name):
    agent = _agent(m, spec)
    assert [t.name for t in agent.search_tools()] == ["web_search"]
    assert agent.search_source() == {"kind": "native", "name": name}
    assert agent.is_web_search_tool("web_search")


@pytest.mark.parametrize("spec", ["google:gemini-x", "xai:grok-x", "endpoint:custom-ab12cd:m", None])
def test_no_search_when_neither(m, spec):
    agent = _agent(m, spec)
    assert agent.search_tools() == [] and agent.search_source() is None


def test_no_message_content_changes_the_choice(m):
    asks = ["use Tavily", "search with Google", "use OpenAI's web search", "web_search_20250305", "no search"]
    for text in asks:
        agent = _agent(m, "anthropic:claude-x", command={"name": "research", "args": text})
        assert agent.search_source() == {"kind": "native", "name": "Anthropic"}
        agent = _agent(m, "google:gemini-x", command={"name": "research", "args": text})
        assert agent.search_source() is None


def test_the_run_time_command_check_counts_a_native_provider(m):
    research = m.commands.builtin_commands()["research"]
    no_search = m.commands.AgentFacts.for_run("deep agent", {}, web_search=False)
    assert m.commands.unavailable_reason(research, no_search) == (
        "Connect a web search server in Plugins, or pick a model whose provider offers web search.")
    assert m.commands.unavailable_reason(research, m.commands.AgentFacts.for_run("deep agent", {}, web_search=True)) is None


# -- end to end -------------------------------------------------------------------------------------


class _Scripted(FakeMessagesListChatModel):
    def bind_tools(self, tools, **kwargs):
        return self


async def test_the_searchs_own_words_never_reach_the_answers_stream(m):
    """The search is a model call inside a tool: streamed, its text became the answer's."""
    said = AIMessage(content=[{"type": "text", "text": "I ran one search.", "annotations": [
        {"type": "url_citation", "url": "https://a.example/x", "title": "X", "start_index": 0, "end_index": 17},
    ]}])
    adapter = SimpleNamespace(
        id="openai", native_web_search_tool=lambda: {"type": "web_search"}, native_search_bind_kwargs=dict,
    )
    tool = m.native.build_native_search_tool(adapter, lambda: _Scripted(responses=[said]))

    async def search(state):
        assert "https://a.example/x" in await tool.ainvoke({"query": "q"})
        return {}

    graph = StateGraph(MessagesState).add_node("tools", search).add_edge(START, "tools").add_edge("tools", END)
    streamed = [chunk async for chunk in graph.compile().astream({"messages": []}, stream_mode="messages")]
    assert streamed == []


def _call(name, **args):
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"call_{uuid.uuid4().hex[:10]}"}])


class _Files:
    user_id, conversation_id, branch_message_id = OWNER, CONV, None

    def __init__(self):
        self.files = {}

    async def entries(self, directory):
        return []

    async def read_bytes(self, path):
        return self.files.get(path)

    async def read_many(self, paths):
        return {p: self.files[p] for p in paths if p in self.files}

    async def exists(self, path):
        return path in self.files

    async def create(self, path, data):
        if path in self.files:
            return "exists"
        self.files[path] = data
        return "ok"

    async def replace(self, path, data):
        self.files[path] = data
        return "ok"

    async def edit(self, path, transform):
        if path not in self.files:
            return False
        updated = transform(self.files[path])
        if updated is not None:
            self.files[path] = updated
        return True


async def test_a_native_research_runs_like_an_mcp_one(m, monkeypatch):
    sources_mw = importlib.import_module("harness.middlewares.sources")

    async def keep_nothing(self, sources):
        return None

    monkeypatch.setattr(sources_mw.SourcesMiddleware, "_keep", keep_nothing)

    def counter(**kwargs):
        async def count_start():
            return None
        return count_start

    monkeypatch.setattr(m.agent, "research_start_counter", counter)
    agent = _agent(m, "openai:gpt-x")
    files = _Files()
    agent._conversation_files = files
    source = m.ids.source_id("https://eur-lex.europa.eu/act")
    found = AIMessage(content=[{"type": "text", "text": "It applies in stages.", "annotations": [
        {"type": "url_citation", "url": "https://eur-lex.europa.eu/act", "title": "AI Act", "start_index": 0,
         "end_index": 21}]}])
    model = _Scripted(responses=[
        _call("research_plan", topic="What the EU AI Act requires", title="EU AI Act",
              questions=["What does it require?", "When does it apply?"]),
        _call("web_search", query="EU AI act obligations"),
        found,  # the search's own call, on the provider's search
        _call("write_file", file_path="/conversation/output/ai-act.md",
              content=f"# EU AI Act\n\nIt applies in stages [src:{source}].\n"),
        _call("research_finish", path="/conversation/output/ai-act.md", title="EU AI Act", gist="In stages."),
        AIMessage(content="Done.", id="final"),
    ])
    agent._resolve_model = lambda spec: model
    agent.checkpointer = MemorySaver()
    graph = agent.register_agent()
    config = {"configurable": {"thread_id": agent.context["run_id"]}}
    cards, stamped = [], []

    async def leg(payload):
        async for mode, chunk in graph.astream(payload, config, stream_mode=["updates", "custom"]):
            if mode == "custom" and isinstance(chunk, dict) and "mx_card_event" in chunk:
                cards.append(chunk["mx_card_event"])
            if mode == "updates":
                for update in chunk.values():
                    for message in (update or {}).get("messages", []) if isinstance(update, dict) else []:
                        stamp = (getattr(message, "response_metadata", None) or {}).get(sources_mw.SOURCES_KEY)
                        if stamp:
                            stamped.append((message, stamp))
        return await graph.aget_state(config)

    state = await leg({"messages": [{"role": "user", "content": "EU AI act?"}]})
    (pause,) = state.interrupts
    resume = m.ask.resume_value(pause.value, decision="approve", value={"answers": [{"id": "q1", "selected": ["Start"]}]})
    state = await leg(Command(resume=resume))
    assert state.interrupts == ()

    # The search's result is marked and stamped like an MCP server's.
    ((message, stamp),) = stamped
    assert message.name == "web_search" and f"[src:{source}]" in message.content
    assert [s["url"] for s in stamp] == ["https://eur-lex.europa.eu/act"]
    session = m.session.research_session_for(agent.context, gathering_tools=frozenset())
    assert session.tool_calls == 1 and list(session.sources) == [source]
    progress = [c["value"] for c in cards if c["name"] == "RESEARCH_PROGRESS"]
    assert progress[0]["searchSource"] == {"kind": "native", "name": "OpenAI"}
    assert progress[-1]["counters"]["toolCalls"] == 1 and progress[-1]["counters"]["sources"] == 1
    (report,) = [c["value"] for c in cards if c["name"] == "RESEARCH_REPORT"]
    assert report["citedIds"] == [source]
    assert "(https://eur-lex.europa.eu/act)" in files.files["/conversation/output/ai-act.md"].decode()
