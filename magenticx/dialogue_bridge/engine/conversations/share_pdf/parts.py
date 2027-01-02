"""What an answer showed besides its words, read from its run's stored events.

The chat draws an answer from its run's events: text, charts, files, a
workflow being built, a schedule, a report, questions with their answers. The
document says the same, each once and in its place, as it stood when the
answer ended. Steps of work (thinking, searches, tool calls) are not part of
what was answered and are left out, and so is every tool name, id and path.
"""
from __future__ import annotations

import json
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal

from core.database import MessageTable
from engine.conversations.share_pdf.chart_data import Chart, read_chart

_MOST_PARTS = 400
_MOST_TEXT = 600

Event = dict[str, Any]


@dataclass(frozen=True)
class TextPart:
    """Markdown the agent wrote."""

    text: str


@dataclass(frozen=True)
class ChartPart:
    chart: Chart


@dataclass(frozen=True)
class FilePart:
    """A file handed over, by the path the run gave it; the message's attachment has the rest."""

    path: str
    title: str


@dataclass(frozen=True)
class TaskEnd:
    """A background agent's work that ended."""

    name: str
    status: str
    milliseconds: float | None = None


@dataclass(frozen=True)
class TaskStart:
    """Work an agent gave to another."""

    name: str
    about: str


@dataclass(frozen=True)
class Workflow:
    """``starts``: what begins it, as its first step says (``uses`` of the board, with its ``kind`` and ``label``).
    ``state`` is how the answer left it: how it stands now is ``Present``'s to say."""

    id: str
    name: str
    steps: list[str]
    step_count: int
    state: Literal["on", "needs", "waiting", "declined", "unfinished", "ready", "stopped"]
    existing: bool
    starts: Event


@dataclass(frozen=True)
class Schedule:
    """``when`` is what the agent asked for: a ``cron``, a moment (``once``) or ``every_minutes``.
    ``state`` is how the answer left it: how it stands now is ``Present``'s to say."""

    id: str
    title: str
    when: Event
    state: Literal["made", "declined", "unfinished"]


@dataclass(frozen=True)
class Present:
    """How a workflow or schedule stands while the document is made (``present.load_present``).

    ``state`` is a key of the document's words, empty when none of them fits. ``times`` is
    when it runs (``cron``, ``everySeconds`` or ``runAt``), on the clock it is set to, like ``next_run``.
    """

    state: str = ""
    times: Event = field(default_factory=dict)
    next_run: datetime | None = None


@dataclass(frozen=True)
class Report:
    """A piece of research. ``sources`` is how many it found, as the chat's card counts them, when it ended with a report."""

    title: str
    deep: bool
    status: str
    sources: int | None


@dataclass(frozen=True)
class LivePage:
    """``version`` is ``None`` when it never got ready."""

    title: str
    version: int | None


@dataclass(frozen=True)
class Questions:
    """What the agent asked and what was answered: each answer's chosen options and words, ``None`` when skipped."""

    asked: list[tuple[str, str | None]]


@dataclass(frozen=True)
class Interjection:
    """What the user wrote while the agent worked."""

    text: str


@dataclass(frozen=True)
class NewConversation:
    title: str


@dataclass(frozen=True)
class Compaction:
    """The conversation before this point was shortened for the model."""


Part = (
    TextPart | ChartPart | FilePart | TaskEnd | TaskStart | Workflow | Schedule | Report | LivePage | Questions
    | Interjection | NewConversation | Compaction
)


def _words(value: Any, most: int = _MOST_TEXT) -> str:
    """A stored value as one line of plain words."""
    return " ".join(re.sub(r"[\x00-\x1f\x7f]", " ", value[: most * 4]).split())[:most] if isinstance(value, str) else ""


def _record(value: Any) -> Event:
    return value if isinstance(value, dict) else {}


def _records(value: Any) -> list[Event]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _parsed(text: str) -> Event:
    """A tool's arguments or result, when they are a JSON object."""
    try:
        return _record(json.loads(text))
    except (ValueError, RecursionError):
        return {}


def readable_name(slug: Any) -> str:
    """An agent's name for people: "web-researcher" as "Web researcher"."""
    name = _words(slug, 80).replace("-", " ").replace("_", " ").strip()
    return name[:1].upper() + name[1:]


@dataclass
class _Call:
    """One tool call, until its result says what came of it."""

    name: str
    place: int
    arguments: str = ""
    result: str | None = None


@dataclass
class _EventReader:
    """Goes over a run's events once. A thing shown again (a page's next version, a rebuilt workflow) moves to its last place."""

    parts: list[Part | None] = field(default_factory=list)
    places: dict[str, int] = field(default_factory=dict)
    graphs: dict[str, Event] = field(default_factory=dict)
    calls: dict[str, _Call] = field(default_factory=dict)
    questions: dict[str, tuple[int, list[Event]]] = field(default_factory=dict)
    asked_calls: dict[str, list[str]] = field(default_factory=dict)
    rejected: set[str] = field(default_factory=set)
    modes: dict[str, bool] = field(default_factory=dict)
    text: list[str] | None = None

    def read(self, events: list[Any]) -> list[Part]:
        for event in events:
            if not isinstance(event, dict) or len(self.parts) > _MOST_PARTS:
                continue
            kind = event.get("type")
            if kind == "CUSTOM":
                self._custom(str(event.get("name")), _record(event.get("value")))
            elif isinstance(kind, str):
                self._standard(kind, event)
        self._end_text()
        for call in self.calls.values():
            self._settle(call)
        return [part for part in self.parts if part is not None]

    def _put(self, part: Part, key: str | None = None) -> None:
        self._end_text()
        if key is not None:
            earlier = self.places.get(key)
            if earlier is not None:
                self.parts[earlier] = None
            self.places[key] = len(self.parts)
        self.parts.append(part)

    def _end_text(self) -> None:
        if self.text is not None:
            text = "".join(self.text).strip()
            self.text = None
            if text:
                self.parts.append(TextPart(text))

    # ---------------------------------------------------------------- AG-UI's own events
    def _standard(self, kind: str, event: Event) -> None:
        call_id = str(event.get("toolCallId"))
        match kind:
            case "TEXT_MESSAGE_START":
                self._end_text()
                self.text = []
            case "TEXT_MESSAGE_CONTENT" | "TEXT_MESSAGE_CHUNK":
                if self.text is None:
                    self.text = []
                self.text.append(str(event.get("delta") or ""))
            case "TEXT_MESSAGE_END":
                self._end_text()
            case "TOOL_CALL_START" if event.get("toolCallName") in ("create_schedule", "update_schedule", "start_conversation"):
                self._end_text()
                if call_id not in self.calls:
                    self.calls[call_id] = _Call(event["toolCallName"], len(self.parts))
                    self.parts.append(None)
            case "TOOL_CALL_ARGS" if call_id in self.calls:
                self.calls[call_id].arguments += str(event.get("delta") or "")
            case "TOOL_CALL_RESULT" if call_id in self.calls:
                self.calls[call_id].result = str(event.get("content") or "")
            case _ if kind in ("TASK_LAUNCHED", "TASK_SUBAGENT", "TASK_SETTLED_INLINE"):
                self._custom(kind, _record(event.get("value")) or event)

    def _settle(self, call: _Call) -> None:
        """A schedule or a new conversation, by what its call gave back."""
        made, asked = _parsed(call.result or ""), _parsed(call.arguments)
        # Older runs stored the call's name beside its arguments.
        asked = _record(asked.get("args")) or asked
        title = _words(made.get("title")) or _words(asked.get("new_title")) or _words(asked.get("title"))
        if call.name == "start_conversation":
            if made.get("status") == "started" and title:
                self.parts[call.place] = NewConversation(title)
            return
        if made.get("status") in ("created", "updated"):
            state = "made"
        elif call.name in self.rejected:
            state = "declined"
        else:
            # A call that failed and was tried again is not a second schedule.
            state = "unfinished"
            if call.result is not None:
                return
        when = _record(asked.get("when")) or _record(made.get("when"))
        self.parts[call.place] = Schedule(_words(made.get("id")), title, when, state)

    # ---------------------------------------------------------------- the platform's events
    def _custom(self, name: str, value: Event) -> None:
        match name:
            case "RENDER_CHART":
                chart = read_chart(value)
                if chart is not None:
                    self._put(ChartPart(chart), f"chart:{value.get('chart_id')}")
            case "PRESENT_ARTIFACT" if isinstance(value.get("path"), str):
                self._put(FilePart(value["path"], _words(value.get("title"))), f"file:{value['path']}")
            case "WORKFLOW_BUILD":
                self._workflow_build(value)
            case "WORKFLOW_DRAFT":
                self._workflow_draft(value)
            case "RESEARCH_PROGRESS" | "RESEARCH_REPORT":
                self._research(value, ended=name == "RESEARCH_REPORT")
            case "PAGE_STARTED" | "PAGE_READY":
                self._page(value, ready=name == "PAGE_READY")
            case "TASK_LAUNCHED" if value.get("action", "start") == "start":
                self._put(TaskStart(readable_name(value.get("name")), _words(value.get("description"))), f"task:{value.get('task_id')}")
            case "TASK_SETTLED_INLINE":
                self._put(TaskEnd(readable_name(value.get("name")), str(value.get("status"))), f"end:{value.get('task_id')}")
            case "USER_INTERJECTION" if isinstance(value.get("text"), str):
                self._put(Interjection(value["text"]))
            case "CONTEXT_COMPACTION" if value.get("phase") == "done":
                self._put(Compaction())
            case "HITL_INTERRUPT":
                self._interrupt(_record(value.get("interrupt")))
            case "BRIDGE_HITL_RESOLVED":
                self._resolved(value)

    def _workflow_build(self, value: Event) -> None:
        build = str(value.get("buildId"))
        graph = _record(value.get("graph"))
        if graph.get("nodes"):
            self.graphs[build] = graph
        if value.get("stage") in ("stopped", "failed") and f"flow:{build}" not in self.places:
            self._put(self._workflow(build, _words(value.get("name")), "stopped", value), f"flow:{build}")

    def _workflow_draft(self, value: Event) -> None:
        build, approval = str(value.get("buildId")), value.get("approval")
        if value.get("status") == "stopped" and not value.get("live"):
            state = "stopped"
        elif value.get("live"):
            state = "on"
        else:
            state = {"waiting": "waiting", "approved": "needs", "declined": "declined"}.get(str(approval), "ready")
        self._put(self._workflow(build, _words(value.get("name")), state, value), f"flow:{build}")

    def _workflow(self, build: str, name: str, state: Any, value: Event) -> Workflow:
        nodes = _records(self.graphs.get(build, {}).get("nodes"))
        first = next((node for node in nodes if str(node.get("kind")).startswith("trigger.")), {})
        steps = [_words(node.get("label"), 80) for node in nodes if node is not first]
        count = value.get("steps")
        return Workflow(
            _words(value.get("workflowId")), name, [step for step in steps if step], count if isinstance(count, int) else len(steps), state,
            value.get("existing") is True, {"kind": first.get("kind"), "label": _words(first.get("label"), 80), **_record(first.get("uses"))},
        )

    def _research(self, value: Event, *, ended: bool) -> None:
        key = str(value.get("documentPath") or value.get("researchId"))
        if "mode" in value:
            self.modes[key] = value["mode"] == "deep"
        status = str(value.get("status") if ended else value.get("stage"))
        count = value.get("sourceCount")
        title = _words(value.get("title"))
        earlier = self.parts[self.places["research"]] if "research" in self.places else None
        if isinstance(earlier, Report):
            if not ended and earlier.sources is not None:
                return
            title = title or earlier.title
        deep = self.modes.get(key, any(self.modes.values()))
        self._put(Report(title, deep, status, count if ended and isinstance(count, int) else None), "research")

    def _page(self, value: Event, *, ready: bool) -> None:
        key = f"page:{value.get('folder')}"
        version = value.get("version") if ready else None
        earlier = self.parts[self.places[key]] if key in self.places else None
        if not ready and isinstance(earlier, LivePage) and earlier.version:
            return
        self._put(LivePage(_words(value.get("title")), version if isinstance(version, int) else None), key)

    def _interrupt(self, interrupt: Event) -> None:
        key, asked = str(interrupt.get("id")), _record(interrupt.get("value"))
        questions = _records(asked.get("questions")) if asked.get("type") == "ask_user" else []
        if questions and key not in self.questions:
            self._put(Questions([(_words(question.get("question")), None) for question in questions]))
            self.questions[key] = len(self.parts) - 1, questions
        self.asked_calls[key] = [str(one.get("name")) for one in _records(asked.get("action_requests"))]

    def _resolved(self, value: Event) -> None:
        key = str(value.get("interrupt_id"))
        decisions = _records(value.get("decisions"))
        for at, name in enumerate(self.asked_calls.get(key, [])):
            decision = decisions[at].get("decision") if at < len(decisions) else value.get("decision")
            (self.rejected.add if decision == "reject" else self.rejected.discard)(name)
        if key not in self.questions:
            return
        place, questions = self.questions[key]
        answers = {str(answer.get("id")): answer for answer in _records(value.get("answers"))}
        self.parts[place] = Questions([
            (_words(question.get("question")), _answer(answers.get(str(question.get("id")), {}))) for question in questions
        ])


def _answer(answer: Event) -> str | None:
    chosen = answer.get("selected")
    said = [_words(one) for one in chosen if isinstance(one, str)] if isinstance(chosen, list) else []
    return ", ".join(one for one in (*said, _words(answer.get("text"))) if one) or None


def _squeezed(text: str) -> str:
    return re.sub(r"\s+", "", text)


def answer_parts(message: MessageTable) -> list[Part]:
    """One answer's run as the document shows it.

    The stored text is what the answer says. The events give its order with
    the cards, and its paragraphs (older answers stored their model calls run
    together), but only while they hold the very same words: an edited or an
    imported answer keeps its own text, with the cards after it.
    """
    stored = message.content or ""
    events = message.raw_events if isinstance(message.raw_events, list) else []
    parts = _EventReader().read(events)
    written = "".join(part.text for part in parts if isinstance(part, TextPart))
    if _squeezed(written) == _squeezed(stored):
        return list(_joined(parts))
    rest = [part for part in parts if not isinstance(part, TextPart)]
    return [*([TextPart(stored)] if stored.strip() else []), *rest]


def _joined(parts: list[Part]) -> Iterator[Part]:
    """Texts that follow each other as one, so that a list or a table across two model calls stays one."""
    waiting: list[str] = []
    for part in parts:
        if isinstance(part, TextPart):
            waiting.append(part.text)
            continue
        if waiting:
            yield TextPart("\n\n".join(waiting))
            waiting = []
        yield part
    if waiting:
        yield TextPart("\n\n".join(waiting))


__all__ = [
    "ChartPart", "Compaction", "FilePart", "Interjection", "LivePage", "NewConversation", "Part", "Questions", "Report",
    "Schedule", "TaskEnd", "TaskStart", "TextPart", "Workflow", "answer_parts", "readable_name",
]
