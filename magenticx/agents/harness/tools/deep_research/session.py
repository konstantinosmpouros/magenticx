"""One Deep Research run: its budget, plan, source ledger and card (plan 06 §3.3–§3.6).

A research is one answer of the ``deep-research-v1`` agent (``research_id`` =
the run id). Everything its tools need is bound from the **run context**,
never from the model: the owner, the conversation, the report a follow-up
revises (``command_target.result_id``, a path under ``/conversation/output/``
the bridge read from the replied answer's card events), the user's language
(``locale``, for the session's fixed questions) and research preferences
(``research_policy``: default depth and format, the deny/allow lists).

The stages, and who moves them:

==============  ==========================================================
``clarifying``  ``research_clarify`` asks the model's drill-down questions
                plus the session's fixed depth and format questions
``waiting``     the run is paused on the user (``waitingFor``: ``answers``
                or ``plan``); the wall clock is stopped
``planning``    the answers are in; the model drafts the plan
                (``research_plan``), which pauses on a light confirm
``searching``   the plan is started; web searches run
``reading``     a page read (extract / crawl) runs
``writing``     the report is being written, or a budget was reached and
                gathering is refused ("write it now")
``done``        ``research_finish`` (or the hard stop) closed the report
``failed``      nothing could be written
==============  ==========================================================

**Budget** (:mod:`harness.tools.deep_research.presets`): the depth the user
picked sets :class:`BuildLimits` and the source ceiling. ``tool_calls`` counts
the *gathering* calls only (searches and reads that ran); every call of the
run is still capped (:data:`presets.MAX_TOTAL_CALLS_FACTOR`) so a model
looping on notes stops too. Sources are the distinct source ids the
``SOURCES`` stamps named (one per normalised URL).

**The card** is this session: every stage change, plan change and gathering
call writes a ``RESEARCH_PROGRESS`` card event (log-only updates throttled to
one per :data:`THROTTLE_SECONDS`), the outcome one ``RESEARCH_REPORT``. The
run's legs (the pauses and their ``/resume``) share one session, kept in a
bounded in-process map by run id — the same single-replica assumption as the
Workflow builder's.
"""
from __future__ import annotations

import time
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from core.logging import get_logger
from harness.agui.cards import write_card_event
from harness.agui.events import (
    MAX_RESEARCH_CITED,
    MAX_RESEARCH_OPEN_QUESTIONS,
    MAX_RESEARCH_PLAN_QUESTIONS,
    MAX_RESEARCH_TIERS,
    RESEARCH_PROGRESS_EVENT_TYPE,
    RESEARCH_REPORT_EVENT_TYPE,
)
from harness.conversation_files.paths import OUTPUT_PREFIX, InvalidPath, normalise
from harness.middlewares.build_budget import BudgetedBuild
from harness.tools.deep_research import labels
from harness.tools.deep_research.policy import ResearchPolicy, parse_policy
from harness.tools.deep_research.presets import (
    DEFAULT_DEPTH,
    DEFAULT_TEMPLATE,
    MAX_TOTAL_CALLS_FACTOR,
    TOTAL_CALLS_HEADROOM,
    normalise_depth,
    normalise_template,
    research_budget,
)
from harness.tools.deep_research.trust import normalise_host, tier_of

logger = get_logger(__name__)

#: Sessions kept in memory (a run's legs share one; a restart loses only counters).
MAX_SESSIONS = 256
#: Least time between two log-only progress events (stage/plan changes always go).
THROTTLE_SECONDS = 2.0

CLARIFY_TOOL_NAME = "research_clarify"
PLAN_TOOL_NAME = "research_plan"
NOTE_TOOL_NAME = "research_note"
FINISH_TOOL_NAME = "research_finish"
CARD_TOOL_NAMES: tuple[str, ...] = (CLARIFY_TOOL_NAME, PLAN_TOOL_NAME, NOTE_TOOL_NAME, FINISH_TOOL_NAME)
#: The report's file tools (deepagents' own, confined to ``/conversation/output/``).
FILE_TOOL_NAMES: tuple[str, ...] = ("read_file", "write_file", "edit_file")
#: What a spent budget still allows: writing the report and closing it.
TERMINAL_TOOL_NAMES: frozenset[str] = frozenset({*FILE_TOOL_NAMES, NOTE_TOOL_NAME, FINISH_TOOL_NAME})

#: ``BudgetedBuild.soft_spent`` names → the card's ``exhaustedBy``.
_EXHAUSTED_BY = {"calls": "tool_calls", "time": "time", "tokens": "tokens", "sources": "sources"}
#: How a budget's end reads in the card's log.
_EXHAUSTED_TEXT = {
    "sources": "Source budget reached · writing the report",
    "tool_calls": "Search budget reached · writing the report",
    "time": "Time budget reached · writing the report",
    "tokens": "Token budget reached · writing the report",
}
_PROGRESS = {
    "clarifying": 0.03, "planning": 0.08, "searching": 0.12, "reading": 0.12, "writing": 0.85,
    "done": 1.0, "failed": 1.0,
}
#: Words that make a tool a page read rather than a search (Tavily, Brave, Exa, Firecrawl …).
_READ_WORDS = ("extract", "crawl", "fetch", "read", "scrape", "map", "browse", "content", "page")
_QUERY_KEYS = ("query", "q", "search_query", "queries", "question", "prompt", "text")
_URL_KEYS = ("url", "urls", "link", "links", "href", "page", "website")


def gathering_kind(tool_name: str) -> str:
    """``read`` for a page read (extract, crawl, fetch …), ``search`` for anything else."""
    lowered = tool_name.lower()
    return "read" if any(word in lowered for word in _READ_WORDS) else "search"


def call_query(args: Mapping[str, Any]) -> str:
    """The search text a call names (first query-like argument), cut for a log line."""
    for key in _QUERY_KEYS:
        value = args.get(key)
        if isinstance(value, list):
            value = next((item for item in value if isinstance(item, str)), None)
        if isinstance(value, str) and value.strip():
            return " ".join(value.split())[:120]
    return ""


def call_urls(args: Mapping[str, Any]) -> list[str]:
    """Every URL-like string a call's arguments carry (top level and one list deep)."""
    found: list[str] = []
    for key, value in args.items():
        values = value if isinstance(value, list) else [value]
        for item in values[:50]:
            if isinstance(item, str) and (key in _URL_KEYS or item.strip().lower().startswith(("http://", "https://"))):
                found.append(item.strip())
    return found


@dataclass
class LedgerSource:
    """One source the research was shown (by id): where it is from and how far to trust it."""

    id: str
    url: str
    host: str
    title: str
    tier: str


@dataclass
class ResearchSession(BudgetedBuild):
    """One research run (see the module docstring)."""

    run_id: str = ""
    owner_user_id: str = ""
    conversation_id: str = ""
    lang: str = "en"
    #: The report a follow-up revises (from the bridge), checked before use.
    target_path: str | None = None
    #: The user's defaults (Settings → Research), used when an answer is skipped.
    default_depth: str = DEFAULT_DEPTH
    default_template: str = DEFAULT_TEMPLATE
    #: The user's source rules (enforced by ``ResearchPolicyMiddleware``).
    policy: ResearchPolicy = field(default_factory=ResearchPolicy)
    #: The user's allow list (trust tier ``primary``).
    allow_domains: tuple[str, ...] = ()
    depth: str = DEFAULT_DEPTH
    template: str = DEFAULT_TEMPLATE
    max_sources: int = 25
    stage: str = "clarifying"
    waiting_for: str | None = None
    title: str = ""
    plan: list[dict[str, str]] = field(default_factory=list)
    plan_note: str = ""
    plan_rounds: int = 0
    clarified: bool = False
    plan_started: bool = False
    #: Whether this run can pause on the user (an interactive run).
    can_ask: bool = False
    #: The tool names of the user's web search servers this run bound.
    gathering_tools: frozenset[str] = frozenset()
    #: Gathering calls that ran (searches and reads); the budget's ``tool_calls``.
    gather_ids: set[str] = field(default_factory=set)
    sources: dict[str, LedgerSource] = field(default_factory=dict)
    #: Search hits the deny/allow lists dropped (the card's "Blocked n").
    blocked: int = 0
    document_path: str | None = None
    #: Whether this run wrote the report (a follow-up that only answers in chat did not).
    edited: bool = False
    exhausted_by: str | None = None
    outcome: str | None = None
    #: Pausing card-tool calls already announced (a resume re-runs the call: emit once).
    announced_calls: set[str] = field(default_factory=set)
    #: Reads the report's text (``path → text or None``); bound by the agent to the run's files.
    read_report: Callable[[str], Any] | None = None
    _last_emit: float = 0.0
    _plan_dirty: bool = False
    _tiers_sent: set[str] = field(default_factory=set)
    _pending_log: dict[str, Any] | None = None

    terminal_tools: frozenset[str] = TERMINAL_TOOL_NAMES
    ask_tool: str = CLARIFY_TOOL_NAME
    pausing_tools: frozenset[str] = frozenset({CLARIFY_TOOL_NAME, PLAN_TOOL_NAME})

    @property
    def research_id(self) -> str:
        return self.run_id

    # -- budget ----------------------------------------------------------------
    def set_template(self, template: str) -> None:
        """Set the report format — called by the session's own tools only."""
        self.template = normalise_template(template, self.default_template)

    def set_depth(self, depth: str) -> None:
        """Set the depth (and with it the limits) — called by the session's own tools only."""
        self.depth = normalise_depth(depth, self.default_depth)
        budget = research_budget(self.depth)
        self.limits = budget.limits
        self.max_sources = budget.max_sources

    @property
    def tool_calls(self) -> int:
        """Gathering calls that ran (the card tools and file tools are not the budget's)."""
        return len(self.gather_ids)

    def soft_spent(self) -> str | None:
        """``sources`` once the ledger holds the ceiling, else the shared budgets."""
        if self.plan_started and len(self.sources) >= self.max_sources:
            return "sources"
        return super().soft_spent()

    def hard_spent(self) -> str | None:
        """The shared hard limits, plus every call of the run past its own cap."""
        if len(self.call_ids) >= self.limits.max_tool_calls * MAX_TOTAL_CALLS_FACTOR + TOTAL_CALLS_HEADROOM:
            return "calls"
        return super().hard_spent()

    def on_tool_call(self, name: str, call_id: str) -> None:
        """A gathering call passed the budget: count it, and show it as the stage."""
        if name in self.gathering_tools:
            self.gather_ids.add(call_id)

    def soft_refusal(self, spent: str) -> str:
        what = _EXHAUSTED_BY.get(spent, spent).replace("_", " ")
        return (
            f"The research budget is reached ({what}). Stop searching and reading: write the report now "
            "from what you found (write_file to /conversation/output/), list what you could not resolve under "
            "Open questions, then call research_finish."
        )

    async def on_budget_spent(self, spent: str) -> None:
        """The first time a budget is reached: the card says so and moves to writing."""
        if self.exhausted_by is not None:
            return
        self.exhausted_by = _EXHAUSTED_BY.get(spent, "tool_calls")
        logger.info("research_budget_reached", "A research reached a budget", research_id=self.research_id,
                    exhausted_by=self.exhausted_by, tool_calls=self.tool_calls, sources=len(self.sources),
                    seconds=round(self.elapsed(), 1))
        self.emit("writing", _EXHAUSTED_TEXT[self.exhausted_by], kind="budget")

    # -- gathering -------------------------------------------------------------
    def gathering_allowed(self) -> str | None:
        """Why a search or read must not run yet (``None`` = it may)."""
        if not self.plan_started:
            if not self.clarified and self.target_path is None and self.can_ask:
                return "Ask the clarifying questions first (research_clarify), then propose the plan (research_plan)."
            return "Propose the plan with research_plan first; searching starts once the user starts it."
        return None

    def record_sources(self, sources: list[Mapping[str, Any]]) -> int:
        """Add a result's sources to the ledger; the number that were new."""
        new = 0
        for source in sources:
            source_id, url = source.get("id"), source.get("url")
            if not isinstance(source_id, str) or not isinstance(url, str) or source_id in self.sources:
                continue
            host = normalise_host(url) or ""
            self.sources[source_id] = LedgerSource(
                id=source_id, url=url, host=host, title=str(source.get("title") or "")[:200],
                tier=tier_of(url, allow_domains=self.allow_domains),
            )
            new += 1
        return new

    def gathered(self, name: str, args: Mapping[str, Any], *, results: int, new_sources: int, error: bool) -> None:
        """One gathering call ended: the card's log line and the stage it reads as."""
        kind = gathering_kind(name)
        stage = "reading" if kind == "read" else "searching"
        if error:
            text = "A search failed · continuing with what was found"
            kind = "error"
        elif kind == "read":
            hosts = [h for h in (normalise_host(u) for u in call_urls(args)) if h]
            where = ", ".join(dict.fromkeys(hosts)) or "a page"
            text = f"Read {where}"[:300]
        else:
            query = call_query(args)
            text = (f'Searched "{query}" · {results} result{"s" if results != 1 else ""}' if query
                    else f"Searched · {results} results")
            if new_sources and results:
                text += f" · {new_sources} new"
        self.emit(stage if self.exhausted_by is None else "writing", text, kind=kind)

    # -- the plan ----------------------------------------------------------------
    def set_plan(self, title: str, questions: list[str], note: str = "") -> None:
        """Store a proposed plan: questions numbered ``p1``…, all pending."""
        self.title = " ".join(title.split())[:120] or self.title
        self.plan = [
            {"id": f"p{index}", "text": " ".join(text.split())[:200], "status": "pending"}
            for index, text in enumerate(questions[:MAX_RESEARCH_PLAN_QUESTIONS], start=1) if text.strip()
        ]
        if note:
            self.plan_note = " ".join(note.split())[:500]
        self._plan_dirty = True

    def start_plan(self, note: str = "") -> None:
        """The user started the plan: searching may begin (and the first question is active)."""
        if note:
            self.plan_note = " ".join(note.split())[:500]
        self.plan_started = True
        if self.plan and all(q["status"] == "pending" for q in self.plan):
            self.plan[0]["status"] = "active"
        self._plan_dirty = True

    def mark_question(self, question_id: str, status: str) -> bool:
        """Set one plan question's status; ``False`` for an unknown id or status."""
        if status not in ("pending", "active", "done", "skipped"):
            return False
        for question in self.plan:
            if question["id"] == question_id:
                question["status"] = status
                self._plan_dirty = True
                return True
        return False

    # -- the report --------------------------------------------------------------
    def report_path(self, path: object) -> str | None:
        """``path`` as a report path this run may write: normalised, under output/, ``.md``."""
        if not isinstance(path, str):
            return None
        try:
            resolved = normalise(path.strip())
        except InvalidPath:
            return None
        return resolved if resolved.startswith(OUTPUT_PREFIX) and resolved.endswith(".md") else None

    def wrote(self, path: object) -> None:
        """The report file was written: remember it (the bridge captures it even on a stop)."""
        resolved = self.report_path(path)
        if resolved is None:
            return
        first = not self.edited or self.document_path != resolved
        self.document_path = resolved
        self.edited = True
        if first:
            text = "Revising the report" if self.target_path == resolved else "Writing the report"
            self.emit("writing", text, kind="write", force=True)

    def finish_plan(self) -> None:
        """Close the plan's statuses at the end: the active question is done; untouched ones are
        done when the model never marked any (it researched them all), else skipped."""
        touched = any(q["status"] != "pending" for q in self.plan)
        for question in self.plan:
            if question["status"] == "active" or (not touched and question["status"] == "pending"):
                question["status"] = "done"
            elif question["status"] == "pending":
                question["status"] = "skipped"
        if self.plan:
            self._plan_dirty = True

    def cited(self, text: str) -> list[str]:
        """The ledger sources the report links to, in order of first link (markers became links when it was written).

        The order numbers them on the card's Sources tab ("[1]" is the first
        source the report cites), so it follows the text, not the ledger.
        """
        found = ((text.find(source.url), source_id) for source_id, source in self.sources.items())
        return [source_id for _, source_id in sorted(pair for pair in found if pair[0] >= 0)][:MAX_RESEARCH_CITED]

    def emit_report(self, *, status: str, gist: str, open_questions: list[str], cited: list[str]) -> None:
        """The ``RESEARCH_REPORT`` event: the tile the card morphs into."""
        if self.document_path is None:
            return
        write_card_event(self.writer, RESEARCH_REPORT_EVENT_TYPE, {
            "researchId": self.research_id,
            "documentPath": self.document_path,
            "title": (self.title or self.document_path.rsplit("/", 1)[-1])[:120],
            "template": self.template,
            "gist": " ".join(gist.split())[:400],
            "sourceCount": len(self.sources),
            "citedCount": len(cited),
            "citedIds": cited,
            "openQuestions": [" ".join(q.split())[:200] for q in open_questions if q.strip()][:MAX_RESEARCH_OPEN_QUESTIONS],
            "status": status,
            **({"exhaustedBy": self.exhausted_by} if self.exhausted_by else {}),
        })

    # -- the card ----------------------------------------------------------------
    def progress(self) -> float:
        """0–1 for the card's bar: by stage, and while gathering by the most-spent budget."""
        if self.stage in ("searching", "reading"):
            limits = self.limits
            share = max(
                self.tool_calls / max(1, limits.max_tool_calls),
                len(self.sources) / max(1, self.max_sources),
                self.elapsed() / max(1.0, limits.max_seconds),
            )
            return round(min(0.8, 0.12 + 0.68 * share), 3)
        if self.stage == "waiting":
            return 0.1 if self.waiting_for == "plan" else 0.05
        return _PROGRESS.get(self.stage, 0.0)

    @property
    def quiet(self) -> bool:
        """A follow-up that has neither planned nor written (yet): no card events."""
        return self.target_path is not None and not self.plan and not self.edited and not self.clarified

    def emit(self, stage: str | None = None, text: str | None = None, *, kind: str = "note",
             waiting_for: str | None = None, force: bool = False) -> None:
        """A ``RESEARCH_PROGRESS`` event (see the module docstring for the throttle)."""
        changed = stage is not None and (stage != self.stage or waiting_for != self.waiting_for)
        if stage is not None:
            self.stage = stage
            self.waiting_for = waiting_for if stage == "waiting" else None
        log = {"ts": int(time.time() * 1000), "text": " ".join(text.split())[:300], "kind": kind} if text else None
        if self.quiet:
            return
        now = time.monotonic()
        if not (changed or force or self._plan_dirty) and now - self._last_emit < THROTTLE_SECONDS:
            # Too soon for a log-only update: keep the line for the next event.
            self._pending_log = log or self._pending_log
            return
        log = log or self._pending_log
        self._pending_log = None
        self._last_emit = now
        value: dict[str, Any] = {
            "researchId": self.research_id,
            "stage": self.stage,
            "counters": {"sources": len(self.sources), "toolCalls": self.tool_calls,
                         "elapsedS": int(self.elapsed()), "outputTokens": self.output_tokens},
            "limits": {"sources": self.max_sources, "toolCalls": self.limits.max_tool_calls,
                       "seconds": int(self.limits.max_seconds), "outputTokens": self.limits.max_output_tokens},
            "progress": self.progress(),
        }
        if self.waiting_for:
            value["waitingFor"] = self.waiting_for
        if self.title:
            value["title"] = self.title
        if self.document_path:
            value["documentPath"] = self.document_path
        if self.clarified or self.target_path:
            value["depth"] = self.depth
            value["template"] = self.template
        if log:
            value["log"] = log
        if self._plan_dirty and self.plan:
            value["plan"] = {"questions": [dict(q) for q in self.plan], **({"note": self.plan_note} if self.plan_note else {})}
            self._plan_dirty = False
        tiers = [{"id": s.id, "tier": s.tier} for s in self.sources.values() if s.id not in self._tiers_sent]
        if tiers:
            tiers = tiers[:MAX_RESEARCH_TIERS]
            self._tiers_sent.update(t["id"] for t in tiers)
            value["sourceTiers"] = tiers
        if self.blocked:
            value["blocked"] = self.blocked
        if self.exhausted_by:
            value["exhaustedBy"] = self.exhausted_by
        write_card_event(self.writer, RESEARCH_PROGRESS_EVENT_TYPE, value)

    # -- BudgetedBuild -----------------------------------------------------------
    async def on_ask(self) -> None:
        """The pausing tools announce themselves (they know what they ask)."""
        return None

    def must_ask_first(self) -> bool:
        """A new research that can ask must clarify before it may end."""
        return self.can_ask and not self.clarified and self.target_path is None and self.document_path is None

    def opening_questions(self) -> list[dict[str, Any]]:
        """Generic drill-down questions; the session appends depth and format itself."""
        return labels.opening_questions(self.lang)

    async def _report_text(self) -> str | None:
        if self.document_path is None or self.read_report is None:
            return None
        try:
            return await self.read_report(self.document_path)
        except (OSError, RuntimeError, ValueError) as exc:
            logger.warning("research_report_unreadable", "Could not read the research report",
                           research_id=self.research_id, error_type=type(exc).__name__)
            return None

    async def force_stop(self, reason: str) -> str:
        """A hard limit: present the draft as a stopped report, or fail the card."""
        self.exhausted_by = self.exhausted_by or _EXHAUSTED_BY.get(reason, "tool_calls")
        self.finished = True
        text = await self._report_text()
        logger.info("research_stopped", "A research stopped at a hard limit", research_id=self.research_id,
                    reason=reason, has_report=text is not None)
        if text is None:
            self.outcome = "failed"
            self.emit("failed", "Stopped at the research's limit before a report was written", kind="error", force=True)
            return "I stopped: the research reached its limit before I could write the report. Try again with a narrower question."
        self.outcome = "stopped"
        self.emit_report(status="stopped", gist="", open_questions=[], cited=self.cited(text))
        self.emit("done", "Stopped at the research's limit · the draft report is kept", kind="budget", force=True)
        return "I stopped at the research's limit. The draft report is kept: open it to see what I found so far."

    async def settle(self) -> None:
        """The agent ended without ``research_finish``: close the card from what exists."""
        if self.outcome is not None:
            return
        text = await self._report_text() if (self.edited or not self.quiet) else None
        if text is not None and (self.edited or self.plan_started):
            self.finish_plan()
            self.outcome = "partial" if self.exhausted_by else "done"
            self.emit_report(status=self.outcome, gist="", open_questions=[], cited=self.cited(text))
            self.emit("done", "Report ready", kind="write", force=True)
            return
        if self.errors and self.plan_started:
            self.outcome = "failed"
            self.emit("failed", "Something went wrong, so no report was written", kind="error", force=True)
        elif not self.quiet:
            # It replied without researching (a question answered, or the user declined): not a failure.
            self.outcome = "answered"
            self.emit("done", "No report written · answered in chat", force=True)
        else:
            self.outcome = "answered"
        logger.info("research_ended_without_report", "A research ended without a report",
                    research_id=self.research_id, outcome=self.outcome, ask_rounds=self.ask_rounds)


_SESSIONS: OrderedDict[str, ResearchSession] = OrderedDict()


def research_session_for(context: Mapping[str, Any], *, gathering_tools: frozenset[str] = frozenset()) -> ResearchSession | None:
    """The run's research session (one per run id, shared by its legs), or ``None``
    without a user, a conversation and a run id."""
    user_id, conversation_id, run_id = context.get("user_id"), context.get("conversation_id"), context.get("run_id")
    if not (user_id and conversation_id and run_id):
        return None
    session = _SESSIONS.get(str(run_id))
    if session is not None and session.owner_user_id == str(user_id):
        _SESSIONS.move_to_end(str(run_id))
        if gathering_tools:
            session.gathering_tools = gathering_tools
        return session
    policy = parse_policy(context)
    session = ResearchSession(
        run_id=str(run_id),
        owner_user_id=str(user_id),
        conversation_id=str(conversation_id),
        lang=labels.language_of(context.get("locale")),
        policy=policy,
        default_depth=policy.default_depth,
        default_template=policy.default_template,
        allow_domains=policy.allow,
        template=policy.default_template,
        gathering_tools=gathering_tools,
    )
    session.set_depth(policy.default_depth)
    target = context.get("command_target")
    target_path = session.report_path(target.get("result_id")) if isinstance(target, Mapping) else None
    if target_path is not None:
        session.target_path = target_path
        session.document_path = target_path
    _SESSIONS[str(run_id)] = session
    while len(_SESSIONS) > MAX_SESSIONS:
        _SESSIONS.popitem(last=False)
    return session


def forget_research_session(run_id: str) -> None:
    """Drop a research's session (tests; a finished run's session ages out on its own)."""
    _SESSIONS.pop(run_id, None)


__all__ = [
    "CARD_TOOL_NAMES",
    "CLARIFY_TOOL_NAME",
    "FILE_TOOL_NAMES",
    "FINISH_TOOL_NAME",
    "MAX_SESSIONS",
    "NOTE_TOOL_NAME",
    "PLAN_TOOL_NAME",
    "TERMINAL_TOOL_NAMES",
    "THROTTLE_SECONDS",
    "LedgerSource",
    "ResearchSession",
    "call_query",
    "call_urls",
    "forget_research_session",
    "gathering_kind",
    "research_session_for",
]
