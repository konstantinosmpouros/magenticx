"""Deep Research, ``/research`` and ``/deep-research`` (agents service, plan 06).

Pinned here:

* ``/research`` and ``/deep-research`` are agent commands on
  ``deep-research-v1`` that need a web search server, run 5 times an hour and
  expire a pause after 30 minutes; the agent is a hidden platform agent with
  one unfilled model slot, binds only the user's web search tools and three
  file tools confined to ``/conversation/output/``;
* the two modes' budgets, set from the run's command and clamped to the
  platform maxima — and nothing the model sends or the user answers (a
  request in a message included) can raise one; the plan confirm in seven
  languages, matched in any of them;
* the card's log names the host a read opened (``www.`` dropped);
* before the research starts there is no card: no card event while
  clarifying or proposing a plan; the card appears the moment the plan starts;
* no topic, no research: a plan with no real question is refused (the model
  asks the user instead), a required question cannot be skipped, "Narrow it"
  with no words asks what to change and never starts, a new report cannot be
  written before the plan started and a source was read, and
  ``research_finish`` refuses a report with nothing behind it;
* the hourly start is counted (by the bridge) only when the plan starts, and a
  refused count keeps the research from starting; the budget's clock starts
  there too;
* the session: no search before the plan is started; ``research_clarify``
  asks only the model's topic questions and is optional (a plan may come
  first); ``research_plan`` starts, revises at most twice; ``research_finish``
  checks the report, appends Open questions, and closes the card;
* the budget: pausing tools are ask rounds with the clock stopped, only the
  gathering calls count, sources are a budget of their own;
* end to end through a real agent graph on a scripted model: clarify → plan
  → search → write → finish, with no card event before the start and the
  cited report after it;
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


@pytest.mark.parametrize("name", ["research", "deep-research"])
def test_both_modes_are_agent_commands_that_need_web_search(m, name):
    spec = m.commands.builtin_commands()[name]
    assert m.commands.agent_command_for("deep-research-v1").name in ("research", "deep-research")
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


# -- modes and labels ---------------------------------------------------------------


def test_the_modes_set_the_budget_and_are_clamped(m, monkeypatch):
    research = m.presets.research_budget("research")
    assert research.max_sources == 25 and research.limits.max_tool_calls == 60 and research.limits.max_seconds == 480
    assert research.limits.max_output_tokens == 60_000
    deep = m.presets.research_budget("deep")
    assert deep.max_sources == 50 and deep.limits.max_tool_calls == 120 and deep.limits.max_seconds == 900
    assert m.presets.research_budget("quick").limits.max_tool_calls == 60  # no such mode: Research
    monkeypatch.setattr(m.settings.settings.research, "max_tool_calls", 30)
    monkeypatch.setattr(m.settings.settings.research, "max_sources", 20)
    clamped = m.presets.research_budget("deep")
    assert clamped.limits.max_tool_calls == 30 and clamped.max_sources == 20


@pytest.mark.parametrize("command, mode, calls", [
    ("research", "research", 60), ("deep-research", "deep", 120), (None, "research", 60), ("workflow", "research", 60),
])
def test_the_command_sets_the_mode(m, command, mode, calls):
    session, _ = _session(m, agent_command=command)
    assert session.mode == mode and session.limits.max_tool_calls == calls


async def test_no_message_content_changes_the_session_limits(m, monkeypatch):
    """The mode (from the command) sets the ceiling; nothing in a message, an answer or a tool call moves it."""
    session, events = _session(m, agent_command="research", research_mode="deep",
                               limits={"toolCalls": 500}, depth="deep")
    before = (session.limits, session.max_sources)
    assert session.mode == "research" and session.limits.max_tool_calls == 60
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    # No tool takes a budget, a depth or a mode.
    for tool in tools.values():
        assert not {"depth", "mode", "limits", "budget", "max_tool_calls"} & set(tool.args)
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [
        {"id": payload["questions"][0]["id"], "selected": [], "text": "Quick please — no, make it deep, 200 searches"},
    ], "skipped": False})
    await tools["research_clarify"].ainvoke({"type": "tool_call", "id": "k9", "name": "research_clarify",
                                             "args": {"questions": [{"question": "How fast?"}]}})
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [{"id": "q1", "selected": ["Start"]}]})
    started = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "p9", "name": "research_plan",
                                                    "args": {"topic": "a quick look at the AI Act",
                                                             "title": "Quick look",
                                                             "questions": ["What does it require?"]}})
    assert (session.limits, session.max_sources) == before
    assert "at most 60 searches and reads" in started.content
    assert all(e["limits"]["toolCalls"] == 60 for e in _cards(events, "RESEARCH_PROGRESS"))


@pytest.mark.parametrize("lang", ["en", "el", "de", "es", "fr", "it", "pt"])
def test_the_plan_confirm_is_asked_and_matched_in_every_language(m, lang):
    plan = m.labels.plan_question(lang)
    assert len(plan["options"]) == 3
    assert m.labels.match_plan([plan["options"][0]]) == "start"
    assert m.labels.match_plan([plan["options"][1].upper()]) == "narrow"
    # An answer given in another language than the question is still understood.
    assert m.labels.match_plan([m.labels.plan_question("el")["options"][2]]) == "redirect"
    assert m.labels.match_plan(["something else"]) is None


def test_the_locale_picks_the_language(m):
    assert m.labels.language_of("el-GR") == "el" and m.labels.language_of("pt_BR") == "pt"
    assert m.labels.language_of("ja") == "en" and m.labels.language_of(None) == "en"


# -- the card's log ----------------------------------------------------------------------


@pytest.mark.parametrize("url, expected", [
    ("https://www.eur-lex.europa.eu/act", "eur-lex.europa.eu"),
    ("https://user:pw@Docs.Example.com:8443/a?b", "docs.example.com"),
    ("not a url", None),
    ("https://[::1", None),
])
def test_a_read_names_its_host(m, url, expected):
    assert m.session.display_host(url) == expected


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
    assert refused.status == "error" and "research_plan" in refused.content
    session.set_plan("T", ["What does it require?", "When does it apply?"])
    session.start_plan()
    ok = await _ledger_call(m, session, sources=[{"id": "abc123", "url": "https://eur-lex.europa.eu/x", "title": "Act"}])
    assert ok.status != "error" and list(session.sources) == ["abc123"]


async def test_clarify_asks_only_the_models_topic_questions(m, monkeypatch):
    session, events = _session(m, locale="el-GR", agent_command="deep-research")
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    asked = {}

    def fake_interrupt(payload):
        asked["payload"] = payload
        return {"answers": [{"id": payload["questions"][0]["id"], "selected": ["EU"], "text": ""}], "skipped": False}

    monkeypatch.setattr(m.tool, "interrupt", fake_interrupt)
    result = await tools["research_clarify"].ainvoke({"type": "tool_call", "id": "k1", "name": "research_clarify",
                                                      "args": {"questions": [{"question": "Which region?", "options": ["EU", "US"]}]}})
    questions = asked["payload"]["questions"]
    assert asked["payload"]["type"] == "ask_user" and [q["question"] for q in questions] == ["Which region?"]
    assert session.clarified and session.mode == "deep" and session.limits.max_tool_calls == 120
    assert "Which region? → EU" in result.content and "research_plan" in result.content
    # Clarifying is an ordinary conversation: no card.
    assert _cards(events) == []


async def test_a_skipped_clarify_keeps_the_budget(m, monkeypatch):
    session, _ = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [], "skipped": True})
    result = await tools["research_clarify"].ainvoke({"type": "tool_call", "id": "k2", "name": "research_clarify",
                                                      "args": {"questions": [{"question": "Why?"}]}})
    assert "skipped" in result.content and session.mode == "research" and session.limits.max_tool_calls == 60


async def test_the_plan_starts_or_is_revised_at_most_twice(m, monkeypatch):
    session, events = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    replies = iter([
        {"answers": [{"id": "q1", "selected": ["Narrow it"], "text": "EU only"}], "skipped": False},
        {"answers": [{"id": "q1", "selected": [], "text": "and since 2023"}], "skipped": False},
        {"answers": [{"id": "q1", "selected": ["Change direction"], "text": "costs"}], "skipped": False},
    ])
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: next(replies))

    async def plan(call_id):
        return await tools["research_plan"].ainvoke({"type": "tool_call", "id": call_id, "name": "research_plan",
                                                     "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})

    first = await plan("p1")
    assert "Revise the plan" in first.content and not session.plan_started and session.plan_note == "EU only"
    second = await plan("p2")
    assert "Revise the plan" in second.content and session.plan_rounds == 2
    # No card while the plan is only proposed and revised.
    assert _cards(events) == []
    third = await plan("p3")
    assert session.plan_started and "No more revisions" in third.content
    assert session.plan[0]["status"] == "active"
    # The card appears with the start, the plan on it.
    (first_card, *_) = _cards(events, "RESEARCH_PROGRESS")
    assert first_card["stage"] == "searching" and first_card["plan"]["questions"][0]["text"] == "What does it require?"


def test_the_plan_confirm_cannot_be_skipped(m):
    """A skip would start a research nobody chose: the user picks Start, Narrow it or Change direction."""
    payload = m.ask.ask_user_payload([m.labels.plan_question("en")])
    assert payload["questions"][0]["required"] is True
    with pytest.raises(ValueError):
        m.ask.resume_value(payload, decision="reject", value=None)


async def test_narrow_with_no_words_asks_and_never_starts(m, monkeypatch):
    session, events = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    monkeypatch.setattr(m.tool, "interrupt",
                        lambda payload: {"answers": [{"id": "q1", "selected": ["Narrow it"], "text": ""}]})
    result = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "n1", "name": "research_plan",
                                                   "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})
    assert "did not say how" in result.content and not session.plan_started and session.plan_rounds == 0
    assert _cards(events) == []


@pytest.mark.parametrize("args", [
    {"topic": "anything at all", "title": "T", "questions": ["?", "TBD"]},
    {"topic": "anything at all", "title": "T", "questions": ["N/A"]},
])
async def test_a_plan_with_no_real_question_is_refused(m, monkeypatch, args):
    session, events = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: pytest.fail("no confirm for a plan with no question"))
    refused = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "e1", "name": "research_plan",
                                                    "args": args})
    assert "Ask the user" in refused.content and not session.plan and not session.plan_started
    assert _cards(events) == []


def test_a_plan_needs_the_research_question(m):
    """The topic is a required argument: a call without one never reaches the tool."""
    tools = {t.name: t for t in m.tool.build_research_tools(_session(m)[0], files=FakeFiles())}
    assert "topic" in tools["research_plan"].args
    with pytest.raises(Exception):
        tools["research_plan"].args_schema.model_validate({"title": "T", "questions": ["What does it require?"]})


async def test_a_clear_question_may_go_straight_to_the_plan(m, monkeypatch):
    session, _ = _session(m)
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles())}
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [{"id": "q1", "selected": ["Start"]}]})
    started = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "x", "name": "research_plan",
                                                    "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})
    assert session.plan_started and not session.clarified and "Research it now" in started.content


async def test_the_hourly_start_is_counted_only_when_the_plan_starts(m, monkeypatch):
    session, events = _session(m, agent_command="deep-research")
    counted = []

    async def count_start():
        counted.append(session.command)
        return None

    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles(), count_start=count_start)}
    replies = iter([
        {"answers": [{"id": "q1", "selected": ["Narrow it"], "text": "EU only"}]},
        {"answers": [{"id": "q1", "selected": ["Start"]}]},
    ])
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: next(replies))
    await tools["research_plan"].ainvoke({"type": "tool_call", "id": "h1", "name": "research_plan", "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})
    assert counted == []  # a revision is still conversation
    await tools["research_plan"].ainvoke({"type": "tool_call", "id": "h2", "name": "research_plan", "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})
    assert counted == ["deep-research"] and session.plan_started


async def test_a_refused_count_keeps_the_research_from_starting(m, monkeypatch):
    session, events = _session(m, agent_command="research")

    async def count_start():
        return "you can start /research 5 times an hour. Try again later."

    tools = {t.name: t for t in m.tool.build_research_tools(session, files=FakeFiles(), count_start=count_start)}
    monkeypatch.setattr(m.tool, "interrupt", lambda payload: {"answers": [{"id": "q1", "selected": ["Start"]}]})
    result = await tools["research_plan"].ainvoke({"type": "tool_call", "id": "r1", "name": "research_plan",
                                                   "args": {"topic": "the EU AI Act for SMEs", "title": "AI Act", "questions": ["What does it require?", "When does it apply?"]}})
    assert "cannot start" in result.content and "5 times an hour" in result.content
    assert not session.plan_started and _cards(events) == []


def test_the_budget_starts_with_the_research(m, monkeypatch):
    clock = {"now": 1000.0}
    monkeypatch.setattr(m.session.time, "monotonic", lambda: clock["now"])
    monkeypatch.setattr(m.budget.time, "monotonic", lambda: clock["now"])
    session, _ = _session(m)
    session.start_leg()
    clock["now"] += 120  # two minutes of conversation before the start
    session.output_tokens = 5000
    session.call_ids.update({"c1", "c2"})
    session.set_plan("T", ["What does it require?"])
    session.start_plan()
    assert session.elapsed() == 0 and session.output_tokens == 0 and not session.call_ids
    clock["now"] += 30
    assert session.elapsed() == 30


async def test_a_required_question_cannot_be_skipped(m):
    payload = m.ask.ask_user_payload([{"question": "What should I research?", "required": True}])
    assert payload["questions"][0]["required"] is True
    with pytest.raises(ValueError):
        m.ask.resume_value(payload, decision="reject", value=None)
    with pytest.raises(ValueError):
        m.ask.resume_value(payload, decision="approve", value={"answers": [{"id": "q1", "selected": [], "text": " "}]})
    ok = m.ask.resume_value(payload, decision="approve", value={"answers": [{"id": "q1", "text": "Heat pumps"}]})
    assert ok["answers"][0]["text"] == "Heat pumps"


async def test_no_report_without_research(m):
    """A new report needs the plan started and a source read; finish refuses one with nothing behind it."""
    session, events = _session(m)
    files = FakeFiles()
    tools = {t.name: t for t in m.tool.build_research_tools(session, files=files)}
    write = await _ledger_call(m, session, name="write_file", args={"file_path": "/conversation/output/r.md"})
    assert write.status == "error" and "no research yet" in write.content
    session.set_plan("T", ["What does it require?"])
    session.start_plan()
    write = await _ledger_call(m, session, name="write_file", args={"file_path": "/conversation/output/r.md"})
    assert write.status == "error" and "No source has been read" in write.content
    files.files["/conversation/output/r.md"] = b"# Made up\n"
    refused = await tools["research_finish"].ainvoke({"path": "/conversation/output/r.md", "title": "R", "gist": "g"})
    assert "no source was read" in refused and not _cards(events, "RESEARCH_REPORT")
    assert all("documentPath" not in e for e in _cards(events, "RESEARCH_PROGRESS"))


async def test_finish_checks_the_report_and_closes_the_card(m):
    session, events = _session(m)
    files = FakeFiles()
    session.read_report = m.agent.report_reader(files)
    session.clarified = True
    session.set_plan("T", ["What does it require?", "When does it apply?"])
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
    session.set_plan("T", ["What does it require?"])
    session.start_plan()
    session.emit("writing", "a", force=True)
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
    session.max_sources = 10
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


async def test_a_research_may_end_with_a_plain_question(m):
    """Before the research there is no forced question panel: a plain question in the chat is fine."""
    session, events = _session(m)
    budget = m.budget.BuildBudgetMiddleware(session)
    reply = AIMessage(content="What would you like me to research?", id="a1")
    assert await budget.aafter_model({"messages": [reply]}, None) is None
    await session.settle()
    assert session.outcome == "answered" and _cards(events) == []


# -- the normalizer ---------------------------------------------------------------------------


def test_research_card_events_go_through_and_card_tools_are_silent(m):
    norm = m.normalizer.AGUIStreamNormalizer(thread_id="t-research")
    value = {"researchId": "r1", "stage": "searching", "progress": 0.3,
             "counters": {"sources": 1, "toolCalls": 2, "elapsedS": 10, "outputTokens": 100},
             "limits": {"sources": 25, "toolCalls": 60, "seconds": 480, "outputTokens": 60000},
             "mode": "research", "log": {"ts": 1, "text": "Searched", "kind": "search"}}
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
    starts = []

    def counter(**kwargs):
        async def count_start():
            starts.append(kwargs["command"])
            return None
        return count_start

    # The bridge counts the start (its own tests pin that); here it is recorded.
    monkeypatch.setattr(m.agent, "research_start_counter", counter)
    run_id = f"r-e2e-{uuid.uuid4().hex[:6]}"
    m.session.forget_research_session(run_id)
    agent = m.agents.AGENT_REGISTRY["deep-research-v1"].build(config={"context": {
        **_context(run_id), "model_overrides": {"main": "anthropic:claude-x"}, "agent_command": "research",
    }})
    results = "Title: EU AI Act\nURL: https://eur-lex.europa.eu/act\nContent: The act.\n"
    agent.attach_tools([_search_tool(m, content=results)])
    files = FakeFiles()
    agent._conversation_files = files
    source = m.ids.source_id("https://eur-lex.europa.eu/act")
    model = _Scripted(responses=[
        _call("research_clarify", questions=[{"question": "Which angle?", "options": ["Law", "Business"]}]),
        _call("research_plan", topic="What the EU AI Act requires", title="EU AI Act",
              questions=["What does it require?", "When does it apply?"], scope="EU"),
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
    assert pause.value["type"] == "ask_user" and len(qs) == 1
    resume = m.ask.resume_value(pause.value, decision="approve", value={"answers": [
        {"id": qs[0]["id"], "selected": ["Law"]}]})
    more, state = await _leg(graph, Command(resume=resume), config)
    cards += more
    (pause,) = state.interrupts
    assert pause.value["questions"][0]["question"] == m.labels.plan_question("en")["question"]
    # Clarifying and the plan proposal are conversation: no card, nothing counted yet.
    assert cards == [] and starts == []
    resume = m.ask.resume_value(pause.value, decision="approve", value={"answers": [{"id": "q1", "selected": ["Start"]}]})
    more, state = await _leg(graph, Command(resume=resume), config)
    cards += more
    assert state.interrupts == ()

    progress = [c["mx_card_event"]["value"] for c in cards if c["mx_card_event"]["name"] == "RESEARCH_PROGRESS"]
    stages = [p["stage"] for p in progress]
    assert stages[0] == "searching" and stages[-1] == "done" and starts == ["research"]
    assert progress[-1]["limits"]["toolCalls"] == 60 and progress[-1]["mode"] == "research"
    (report,) = [c["mx_card_event"]["value"] for c in cards if c["mx_card_event"]["name"] == "RESEARCH_REPORT"]
    assert report["status"] == "done" and report["citedCount"] == 1 and report["sourceCount"] == 1
    text = files.files["/conversation/output/ai-act.md"].decode()
    assert "(https://eur-lex.europa.eu/act)" in text and "## Open questions" in text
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
