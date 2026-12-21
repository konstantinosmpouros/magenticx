"""Deep Research and ``/research`` (agents service, plan 06 P1 + P3).

Pinned here:

* ``/research`` is an agent command on ``deep-research-v1`` that needs a web
  search server, runs 5 times an hour and expires a pause after 30 minutes;
  the agent is a hidden platform agent with one unfilled model slot, binds
  only the user's web search tools and three file tools confined to
  ``/conversation/output/``;
* the depth presets and their clamp to the platform maxima; the fixed
  questions in seven languages, matched in any of them;
* hostnames, domain matching and trust tiers (table-tested), and the source
  policy read fail-closed from the run context (a readable deny list is never
  dropped);
* the policy filter: blocked pages dropped from JSON and ``Title:``/``URL:``
  results, unknown shapes untouched, a read of a blocked URL refused;
* the session: no search before the plan is started; ``research_clarify``
  sets depth and format from the fixed answers (defaults when skipped);
  ``research_plan`` starts, revises at most twice; ``research_finish`` checks
  the report, appends Open questions, and closes the card;
* the budget: pausing tools are ask rounds with the clock stopped, only the
  gathering calls count, sources are a budget of their own;
* end to end through a real agent graph on a scripted model: clarify → plan
  → search → write → finish, with the card events and the cited report;
* the two card events go through the normalizer; the card tools get no tool card.
"""
from __future__ import annotations

import importlib
import json
import uuid
from types import SimpleNamespace

import pytest
from langchain_core.language_models.fake_chat_models import FakeMessagesListChatModel
from langchain_core.messages import AIMessage, ToolMessage
from langchain_core.tools import StructuredTool
from langgraph.checkpoint.memory import MemorySaver
from langgraph.errors import GraphInterrupt
from langgraph.types import Command

OWNER = "u-owner"
CONV = "c-research"


@pytest.fixture
def m(agents_service):
    """The modules under test, loaded after the service."""
    return SimpleNamespace(
        commands=importlib.import_module("harness.commands"),
        agents=importlib.import_module("utils.agents"),
        presets=importlib.import_module("harness.tools.deep_research.presets"),
        labels=importlib.import_module("harness.tools.deep_research.labels"),
        trust=importlib.import_module("harness.tools.deep_research.trust"),
        policy=importlib.import_module("harness.tools.deep_research.policy"),
        session=importlib.import_module("harness.tools.deep_research.session"),
        tool=importlib.import_module("harness.tools.deep_research.tool"),
        middleware=importlib.import_module("harness.middlewares.research"),
        budget=importlib.import_module("harness.middlewares.build_budget"),
        cards=importlib.import_module("harness.agui.cards"),
        normalizer=importlib.import_module("harness.agui.normalizer"),
        ask=importlib.import_module("harness.tools.ask_user.tool"),
        settings=importlib.import_module("core.settings"),
        ids=importlib.import_module("harness.sources.ids"),
        mcp=importlib.import_module("utils.mcp_sessions"),
        agent=importlib.import_module("deep_agents.deep_research.agent"),
    )


class FakeFiles:
    """The ``ConversationFiles`` calls the report and the file tools make, in memory."""

    user_id = OWNER
    conversation_id = CONV
    branch_message_id = None

    def __init__(self):
        self.files: dict[str, bytes] = {}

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


def _context(run_id, **extra):
    return {"user_id": OWNER, "conversation_id": CONV, "run_id": run_id, **extra}


def _session(m, run_id=None, **extra):
    run_id = run_id or f"r-{uuid.uuid4().hex[:8]}"
    m.session.forget_research_session(run_id)
    session = m.session.research_session_for(_context(run_id, **extra), gathering_tools=frozenset({"web_search", "web_extract"}))
    session.can_ask = True
    events = []
    session.writer = events.append
    return session, events


def _cards(events, name=None):
    out = [e["mx_card_event"] for e in events if isinstance(e, dict) and "mx_card_event" in e]
    return [c["value"] for c in out if name is None or c["name"] == name]


# -- the command and the agent ---------------------------------------------------------


def test_research_is_an_agent_command_that_needs_web_search(m):
    spec = m.commands.builtin_commands()["research"]
    assert m.commands.agent_command_for("deep-research-v1") is spec
    assert spec.kind == "agent" and spec.agent == "deep-research-v1"
    assert spec.requires == frozenset({"web_search"})
    assert spec.runs_per_hour == 5 and spec.pause_minutes == 30
    registry = importlib.import_module("harness.commands.registry")
    without = registry.AgentFacts.for_run("deep-research-v1", {}, web_search=False)
    assert registry.missing_requirement(spec, without) == "web_search"
    assert registry.missing_requirement(spec, registry.AgentFacts.for_run("deep-research-v1", {}, web_search=True)) is None


def test_the_agent_is_hidden_with_one_unfilled_slot(m):
    definition = m.agents.AGENT_REGISTRY["deep-research-v1"]
    assert definition.manifest["hidden"] is True and definition.manifest["name"] == "Deep research"
    agent = definition.build(config={"context": _context("r1")})
    assert [(s.slot, s.label, s.default_spec) for s in agent.model_slots()] == [("main", "Deep research", "")]
    assert agent.required_providers() == set() and agent.use_memory is False
    errors = importlib.import_module("harness.models.errors")
    with pytest.raises(errors.ProviderKeyMissing):
        agent.register_agent()


def _search_tool(m, name="web_search", content="", flagged=True):
    async def run(query: str = "", url: str = "") -> str:
        return content

    return StructuredTool.from_function(
        coroutine=run, name=name, description="search",
        metadata={m.mcp.META_WEB_SEARCH: True} if flagged else {},
    )


def test_only_the_web_search_tools_are_bound(m):
    agent = m.agents.AGENT_REGISTRY["deep-research-v1"].build(config={"context": _context("r-bind")})
    agent.attach_tools([_search_tool(m), _search_tool(m, "slack_post", flagged=False)])
    assert [t.name for t in agent.search_tools()] == ["web_search"]
    rules = m.agent.REPORT_PERMISSIONS
    assert rules[0].paths == ["/conversation/output{,/**}"] and rules[-1].mode == "deny" and rules[-1].paths == ["/**"]


# -- presets and labels ---------------------------------------------------------------


def test_presets_set_the_budget_and_are_clamped(m, monkeypatch):
    quick = m.presets.research_budget("quick")
    assert quick.max_sources == 10 and quick.limits.max_tool_calls == 25 and quick.limits.max_seconds == 180
    assert m.presets.research_budget("nonsense").limits.max_tool_calls == 60  # standard
    monkeypatch.setattr(m.settings.settings.research, "max_tool_calls", 30)
    monkeypatch.setattr(m.settings.settings.research, "max_sources", 20)
    deep = m.presets.research_budget("deep")
    assert deep.limits.max_tool_calls == 30 and deep.max_sources == 20


@pytest.mark.parametrize("lang", ["en", "el", "de", "es", "fr", "it", "pt"])
def test_the_fixed_questions_are_asked_and_matched_in_every_language(m, lang):
    depth = m.labels.depth_question(lang)
    fmt = m.labels.format_question(lang)
    plan = m.labels.plan_question(lang)
    assert len(depth["options"]) == 3 and len(fmt["options"]) == 4 and len(plan["options"]) == 3
    assert m.labels.match_depth([depth["options"][2]]) == "deep"
    assert m.labels.match_format([fmt["options"][3].upper()]) == "decision_memo"
    assert m.labels.match_plan([plan["options"][0]]) == "start"
    # An answer given in another language than the question is still understood.
    assert m.labels.match_depth([m.labels.depth_question("el")["options"][0]]) == "quick"
    assert m.labels.match_depth(["something else"]) is None


def test_the_locale_picks_the_language(m):
    assert m.labels.language_of("el-GR") == "el" and m.labels.language_of("pt_BR") == "pt"
    assert m.labels.language_of("ja") == "en" and m.labels.language_of(None) == "en"


# -- trust and policy -------------------------------------------------------------------


@pytest.mark.parametrize("value, expected", [
    ("example.com", "example.com"),
    ("WWW.Example.COM.", "example.com"),
    ("https://user:pw@docs.example.com:8443/a?b", "docs.example.com"),
    ("user@example.com", "example.com"),
    ("bücher.de", "xn--bcher-kva.de"),
    ("https://bücher.de/x", "xn--bcher-kva.de"),
    ("192.168.1.1", None),
    ("https://[::1]/", None),
    ("localhost", None),
    ("", None),
    ("ftp://example.com", None),
    ("exa mple.com", None),
    ("-bad-.com", None),
    (None, None),
])
def test_hosts_are_normalised(m, value, expected):
    assert m.trust.normalise_host(value) == expected


@pytest.mark.parametrize("host, domain, expected", [
    ("eur-lex.europa.eu", "europa.eu", True),
    ("europa.eu", "europa.eu", True),
    ("evil-europa.eu", "europa.eu", False),
    ("europa.eu.evil.com", "europa.eu", False),
])
def test_a_domain_covers_itself_and_its_subdomains_only(m, host, domain, expected):
    assert m.trust.host_matches(host, domain) is expected


@pytest.mark.parametrize("url, tier", [
    ("https://www.nist.gov/x", "primary"),
    ("https://eur-lex.europa.eu/legal", "primary"),
    ("https://cs.stanford.edu/p", "primary"),
    ("https://doi.org/10.1/abc", "primary"),
    ("https://www.gov.uk/guidance", "primary"),
    ("https://www.reuters.com/a", "reputable"),
    ("https://en.wikipedia.org/wiki/X", "reputable"),
    ("https://random-blog.example/post", "other"),
    ("not a url", "other"),
])
def test_trust_tiers(m, url, tier):
    assert m.trust.tier_of(url) == tier


def test_the_allow_list_is_primary(m):
    assert m.trust.tier_of("https://blog.acme.io/x", allow_domains=["acme.io"]) == "primary"


def test_the_policy_is_read_fail_closed(m):
    parse = m.policy.parse_policy
    assert parse({}).neutral and parse({"research_policy": "x"}).neutral
    good = parse({"research_policy": {"denyDomains": ["WWW.Bad.com", "bad.com", "1.2.3.4"],
                                      "allowDomains": [], "preferPrimary": True, "defaultDepth": "deep",
                                      "defaultTemplate": "decision_memo"}})
    assert good.deny == ("bad.com",) and good.prefer_primary and good.default_depth == "deep"
    assert good.default_template == "decision_memo"
    # A bad field elsewhere: neutral defaults, but the readable deny list stays.
    broken = parse({"research_policy": {"denyDomains": ["bad.com"], "preferPrimary": "yes"}})
    assert broken.deny == ("bad.com",) and not broken.prefer_primary and broken.default_depth == "standard"
    allow = parse({"research_policy": {"denyDomains": ["x.gov"], "allowDomains": ["gov"]}})
    assert allow.allow == () or allow.blocks_url("https://x.gov/")  # a bare TLD is not a domain
    only = parse({"research_policy": {"denyDomains": ["bad.europa.eu"], "allowDomains": ["europa.eu"]}})
    assert not only.blocks_url("https://ec.europa.eu/") and only.blocks_url("https://bad.europa.eu/a")
    assert only.blocks_url("https://example.com/") and only.blocks_url("https://10.0.0.1/")


def test_blocked_pages_are_dropped_from_known_shapes_only(m):
    blocked = m.policy.parse_policy({"research_policy": {"denyDomains": ["bad.com"]}}).blocks_url
    data = json.dumps({"results": [{"url": "https://bad.com/1", "title": "B"}, {"url": "https://ok.org/2", "title": "O"}]})
    text, dropped = m.middleware.filter_text(data, blocked)
    assert dropped == 1 and [r["url"] for r in json.loads(text)["results"]] == ["https://ok.org/2"]
    tavily = "Title: B\nURL: https://www.bad.com/x\nContent: b\n\nTitle: O\nURL: https://ok.org/y\nContent: o\n"
    text, dropped = m.middleware.filter_text(tavily, blocked)
    assert dropped == 1 and "bad.com" not in text and "ok.org" in text
    prose = "See [B](https://bad.com/z) for more."
    assert m.middleware.filter_text(prose, blocked) == (prose, 0)  # unknown shape: untouched
    blocks, dropped = m.middleware.filter_content([{"type": "text", "text": tavily}, {"type": "image"}], blocked)
    assert dropped == 1 and blocks[1] == {"type": "image"}


async def test_a_read_of_a_blocked_site_is_refused_before_it_is_sent(m):
    session, _ = _session(m, research_policy={"denyDomains": ["bad.com"]})
    middleware = m.middleware.ResearchPolicyMiddleware(session)
    sent = []

    async def handler(request):
        sent.append(request)
        return ToolMessage(content="page", tool_call_id="c1", name="web_extract")

    request = SimpleNamespace(tool_call={"name": "web_extract", "id": "c1", "args": {"urls": ["https://sub.bad.com/p"]}})
    result = await middleware.awrap_tool_call(request, handler)
    assert result.status == "error" and sent == [] and session.blocked == 1


# -- the session and its tools ----------------------------------------------------------


async def _ledger_call(m, session, name="web_search", content="", args=None, sources=()):
    middleware = m.middleware.ResearchLedgerMiddleware(session)

    async def handler(request):
        message = ToolMessage(content=content, tool_call_id=request.tool_call["id"], name=name)
        message.response_metadata = {"mx_sources": list(sources)}
        return message

    call_id = f"c-{uuid.uuid4().hex[:6]}"
    return await middleware.awrap_tool_call(
        SimpleNamespace(tool_call={"name": name, "id": call_id, "args": args or {"query": "eu ai act"}}), handler)


async def test_no_search_before_the_plan_is_started(m):
    session, _ = _session(m)
    refused = await _ledger_call(m, session)
    assert refused.status == "error" and "research_clarify" in refused.content
    session.clarified = True
    refused = await _ledger_call(m, session)
    assert "research_plan" in refused.content
    session.set_plan("T", ["a", "b"])
    session.start_plan()
    ok = await _ledger_call(m, session, sources=[{"id": "abc123", "url": "https://eur-lex.europa.eu/x", "title": "Act"}])
    assert ok.status != "error" and list(session.sources) == ["abc123"]
    assert session.sources["abc123"].tier == "primary"


async def test_clarify_asks_the_models_questions_plus_depth_and_format(m, monkeypatch):
    session, events = _session(m, locale="el-GR")
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    asked = {}

    def fake_interrupt(payload):
        asked["payload"] = payload
        qs = payload["questions"]
        return {"answers": [
            {"id": qs[0]["id"], "selected": ["EU"], "text": ""},
            {"id": qs[1]["id"], "selected": [m.labels.depth_question("el")["options"][2]], "text": ""},
            {"id": qs[2]["id"], "selected": ["Comparison matrix"], "text": ""},
        ], "skipped": False}

    monkeypatch.setattr(m.tool, "interrupt", fake_interrupt)
    result = await tools["research_clarify"].ainvoke({"type": "tool_call", "id": "k1", "name": "research_clarify",
                                                      "args": {"questions": [{"question": "Which region?", "options": ["EU", "US"]}]}})
    questions = asked["payload"]["questions"]
    assert asked["payload"]["type"] == "ask_user" and len(questions) == 3
    assert questions[1]["question"] == m.labels.depth_question("el")["question"]
    assert session.depth == "deep" and session.template == "comparison_matrix" and session.clarified
    assert session.limits.max_tool_calls == 120 and session.max_sources == 50
    assert "research_plan" in result.content
    stages = [(e["stage"], e.get("waitingFor")) for e in _cards(events, "RESEARCH_PROGRESS")]
    assert stages[0] == ("waiting", "answers") and stages[-1][0] == "planning"


async def test_a_skipped_clarify_uses_the_users_defaults(m, monkeypatch):
    session, _ = _session(m, research_policy={"defaultDepth": "quick", "defaultTemplate": "decision_memo"})
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [], "skipped": True})
    await tools["research_clarify"].ainvoke({"type": "tool_call", "id": "k2", "name": "research_clarify",
                                             "args": {"questions": [{"question": "Why?"}]}})
    assert session.depth == "quick" and session.template == "decision_memo"


async def test_the_plan_starts_or_is_revised_at_most_twice(m, monkeypatch):
    session, events = _session(m)
    session.clarified = True
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    replies = iter([
        {"answers": [{"id": "q1", "selected": ["Narrow it"], "text": "EU only"}], "skipped": False},
        {"answers": [{"id": "q1", "selected": [], "text": "and since 2023"}], "skipped": False},
        {"answers": [{"id": "q1", "selected": ["Change direction"], "text": "costs"}], "skipped": False},
    ])
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: next(replies))

    async def plan(call_id):
        return await tools["research_plan"].ainvoke({"type": "tool_call", "id": call_id, "name": "research_plan",
                                                     "args": {"title": "AI Act", "questions": ["What", "When"]}})

    first = await plan("p1")
    assert "Revise the plan" in first.content and not session.plan_started and session.plan_note == "EU only"
    second = await plan("p2")
    assert "Revise the plan" in second.content and session.plan_rounds == 2
    third = await plan("p3")
    assert session.plan_started and "No more revisions" in third.content
    assert session.plan[0]["status"] == "active"
    waiting = [e for e in _cards(events, "RESEARCH_PROGRESS") if e.get("waitingFor") == "plan"]
    assert waiting and waiting[0]["plan"]["questions"][0]["text"] == "What"


async def test_the_plan_needs_the_clarifying_round_first(m):
    session, _ = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    refused = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "x", "name": "research_plan",
                                                    "args": {"title": "T", "questions": ["a"]}})
    assert "research_clarify" in refused.content and not session.plan


async def test_finish_checks_the_report_and_closes_the_card(m):
    session, events = _session(m)
    files = FakeFiles()
    session.read_report = m.agent.report_reader(files)
    session.clarified = True
    session.set_plan("T", ["a", "b"])
    session.start_plan()
    session.record_sources([{"id": "abc123", "url": "https://ok.org/a", "title": "A"},
                            {"id": "def456", "url": "https://ok.org/b", "title": "B"}])
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=files)}
    finish = tools["research_finish"]
    missing = await finish.ainvoke({"path": "/conversation/output/r.md", "title": "R", "gist": "g"})
    assert "write_file first" in missing
    outside = await finish.ainvoke({"path": "/conversation/input/r.md", "title": "R", "gist": "g"})
    assert "under /conversation/output/" in outside
    files.files["/conversation/output/r.md"] = b"# R\n\nClaim ([A](https://ok.org/a)).\n"
    done = await finish.ainvoke({"path": "/conversation/output/r.md", "title": "R", "gist": "Found it.",
                                 "open_questions": ["Is B right?"]})
    assert "report is ready" in done and session.finished and session.outcome == "done"
    text = files.files["/conversation/output/r.md"].decode()
    assert "## Open questions" in text and "- Is B right?" in text
    (report,) = _cards(events, "RESEARCH_REPORT")
    assert report["documentPath"] == "/conversation/output/r.md" and report["citedCount"] == 1
    assert report["citedIds"] == ["abc123"]
    assert report["sourceCount"] == 2 and report["status"] == "done" and report["openQuestions"] == ["Is B right?"]
    last = _cards(events, "RESEARCH_PROGRESS")[-1]
    # The started question is done; one never started is skipped.
    assert last["stage"] == "done" and [q["status"] for q in last["plan"]["questions"]] == ["done", "skipped"]


def test_log_only_updates_are_throttled(m, monkeypatch):
    clock = {"now": 100.0}
    monkeypatch.setattr(m.session.time, "monotonic", lambda: clock["now"])
    session, events = _session(m)
    session.emit("planning", "a", force=True)
    session.emit(None, "b")  # too soon: kept for the next event
    assert len(_cards(events)) == 1
    clock["now"] += 3
    session.emit(None, "c")
    assert [e["log"]["text"] for e in _cards(events)] == ["a", "c"]
    session.emit("searching", "d")  # a stage change always goes
    assert len(_cards(events)) == 3


# -- the budget -----------------------------------------------------------------------------


async def test_only_gathering_calls_count_and_sources_are_a_budget(m):
    session, events = _session(m)
    session.set_depth("quick")
    session.clarified = True
    session.set_plan("T", ["a"])
    session.start_plan()
    budget = m.budget.BuildBudgetMiddleware(session)

    async def ok(request):
        return ToolMessage(content="ok", tool_call_id=request.tool_call["id"])

    def req(name, cid):
        return SimpleNamespace(tool_call={"name": name, "id": cid, "args": {}}, runtime=SimpleNamespace(stream_writer=None))

    await budget.awrap_tool_call(req("research_note", "n1"), ok)
    await budget.awrap_tool_call(req("web_search", "s1"), ok)
    assert session.tool_calls == 1 and len(session.call_ids) == 2
    session.record_sources([{"id": f"{i:06x}", "url": f"https://s{i}.org/", "title": ""} for i in range(10)])
    refused = await budget.awrap_tool_call(req("web_search", "s2"), ok)
    assert refused.status == "error" and "write the report now" in refused.content
    assert session.exhausted_by == "sources"
    assert [e for e in _cards(events, "RESEARCH_PROGRESS") if e.get("exhaustedBy") == "sources"]
    assert (await budget.awrap_tool_call(req("write_file", "w1"), ok)).content == "ok"


async def test_pausing_tools_are_ask_rounds_with_the_clock_stopped(m):
    session, _ = _session(m)
    budget = m.budget.BuildBudgetMiddleware(session)

    async def pause(request):
        raise GraphInterrupt(())

    request = SimpleNamespace(tool_call={"name": "research_plan", "id": "p1", "args": {}},
                              runtime=SimpleNamespace(stream_writer=None))
    with pytest.raises(GraphInterrupt):
        await budget.awrap_tool_call(request, pause)
    assert session.paused and session.ask_rounds == 1 and session.tool_calls == 0


async def test_a_research_that_would_end_unasked_asks_first(m):
    session, _ = _session(m)
    budget = m.budget.BuildBudgetMiddleware(session)
    reply = AIMessage(content="Sure, what about?", id="a1")
    update = await budget.aafter_model({"messages": [reply]}, None)
    (call,) = update["messages"][0].tool_calls
    assert call["name"] == "research_clarify" and len(call["args"]["questions"]) == 2


# -- the normalizer ---------------------------------------------------------------------------


def test_research_card_events_go_through_and_card_tools_are_silent(m):
    norm = m.normalizer.AGUIStreamNormalizer(thread_id="t-research")
    value = {"researchId": "r1", "stage": "searching", "progress": 0.3,
             "counters": {"sources": 1, "toolCalls": 2, "elapsedS": 10, "outputTokens": 100},
             "limits": {"sources": 25, "toolCalls": 60, "seconds": 480, "outputTokens": 60000},
             "log": {"ts": 1, "text": "Searched", "kind": "search"}}
    (frame,) = norm.handle_chunk(("custom", {"mx_card_event": {"name": "RESEARCH_PROGRESS", "value": value}}))
    text = frame.decode("utf-8")
    event = next(json.loads(line[5:].strip()) for line in text.splitlines() if line.startswith("data:"))
    assert event["name"] == "RESEARCH_PROGRESS" and event["value"]["stage"] == "searching"
    bad = {**value, "stage": "dancing"}
    assert norm.handle_chunk(("custom", {"mx_card_event": {"name": "RESEARCH_PROGRESS", "value": bad}})) == []
    call = {"id": "n1", "name": "research_note", "args": {"text": "x"}}
    assert norm.handle_chunk(("updates", {"model": {"messages": [AIMessage(content="", tool_calls=[call])]}})) == []


# -- end to end ---------------------------------------------------------------------------------


class _Scripted(FakeMessagesListChatModel):
    """A fake chat model that replays scripted replies and takes any tools."""

    def bind_tools(self, tools, **kwargs):
        return self


def _call(name, **args):
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": f"call_{uuid.uuid4().hex[:10]}"}])


async def _leg(graph, payload, config):
    cards = []
    async for mode, chunk in graph.astream(payload, config, stream_mode=["updates", "custom"]):
        if mode == "custom" and isinstance(chunk, dict) and "mx_card_event" in chunk:
            cards.append(chunk)
    return cards, await graph.aget_state(config)


async def test_a_research_runs_from_questions_to_a_cited_report(m, monkeypatch):
    sources_mw = importlib.import_module("harness.middlewares.sources")

    async def keep_nothing(self, sources):
        return None

    # The conversation's source registry is Postgres; this run's citations need only the run's own.
    monkeypatch.setattr(sources_mw.SourcesMiddleware, "_keep", keep_nothing)
    run_id = f"r-e2e-{uuid.uuid4().hex[:6]}"
    m.session.forget_research_session(run_id)
    agent = m.agents.AGENT_REGISTRY["deep-research-v1"].build(config={"context": {
        **_context(run_id), "model_overrides": {"main": "anthropic:claude-x"},
        "research_policy": {"denyDomains": ["blocked.example"]},
    }})
    results = ("Title: EU AI Act\nURL: https://eur-lex.europa.eu/act\nContent: The act.\n\n"
               "Title: Spam\nURL: https://blocked.example/x\nContent: no.\n")
    agent.attach_tools([_search_tool(m, content=results)])
    files = FakeFiles()
    agent._conversation_files = files
    source = m.ids.source_id("https://eur-lex.europa.eu/act")
    model = _Scripted(responses=[
        _call("research_clarify", questions=[{"question": "Which angle?", "options": ["Law", "Business"]}]),
        _call("research_plan", title="EU AI Act", questions=["What does it require?", "When?"], scope="EU"),
        _call("web_search", query="EU AI act obligations"),
        _call("research_note", text="Found the act", question_id="p1", status="done"),
        _call("write_file", file_path="/conversation/output/ai-act.md",
              content=f"# EU AI Act\n\nIt applies in stages [src:{source}].\n"),
        _call("research_finish", path="/conversation/output/ai-act.md", title="EU AI Act",
              gist="The act applies in stages.", open_questions=["Exact fines?"]),
        AIMessage(content="Done: the act applies in stages; fines remain open.", id="final"),
    ])
    agent._resolve_model = lambda spec: model
    agent.checkpointer = MemorySaver()
    graph = agent.register_agent()
    config = {"configurable": {"thread_id": run_id}}

    cards, state = await _leg(graph, {"messages": [{"role": "user", "content": "EU AI act?"}]}, config)
    (pause,) = state.interrupts
    qs = pause.value["questions"]
    assert pause.value["type"] == "ask_user" and len(qs) == 3
    resume = m.ask.resume_value(pause.value, decision="approve", value={"answers": [
        {"id": qs[0]["id"], "selected": ["Law"]}, {"id": qs[1]["id"], "selected": ["Quick (about 3 min)"]},
        {"id": qs[2]["id"], "selected": ["Executive summary"]}]})
    more, state = await _leg(graph, Command(resume=resume), config)
    cards += more
    (pause,) = state.interrupts
    assert pause.value["questions"][0]["question"] == m.labels.plan_question("en")["question"]
    resume = m.ask.resume_value(pause.value, decision="approve", value={"answers": [{"id": "q1", "selected": ["Start"]}]})
    more, state = await _leg(graph, Command(resume=resume), config)
    cards += more
    assert state.interrupts == ()

    progress = [c["mx_card_event"]["value"] for c in cards if c["mx_card_event"]["name"] == "RESEARCH_PROGRESS"]
    stages = [p["stage"] for p in progress]
    assert stages[0] == "waiting" and "searching" in stages and stages[-1] == "done"
    assert progress[-1]["limits"]["toolCalls"] == 25 and progress[-1]["depth"] == "quick"
    assert any(p.get("blocked") == 1 for p in progress)
    (report,) = [c["mx_card_event"]["value"] for c in cards if c["mx_card_event"]["name"] == "RESEARCH_REPORT"]
    assert report["status"] == "done" and report["citedCount"] == 1 and report["sourceCount"] == 1
    text = files.files["/conversation/output/ai-act.md"].decode()
    assert "(https://eur-lex.europa.eu/act)" in text and "## Open questions" in text and "blocked.example" not in text
    assert state.values["messages"][-1].content.startswith("Done")


def test_cited_ids_follow_the_report_text_not_the_ledger(m):
    """The card numbers cited sources by their first link in the report: "[1]" is the first one cited."""
    session, _ = _session(m)
    session.record_sources([
        {"id": "aaa111", "url": "https://a.org/1", "title": "A"},
        {"id": "bbb222", "url": "https://b.org/2", "title": "B"},
        {"id": "ccc333", "url": "https://c.org/3", "title": "C"},
    ])
    text = "First ([B](https://b.org/2)), then ([A](https://a.org/1)) and again ([B](https://b.org/2))."
    assert session.cited(text) == ["bbb222", "aaa111"]
