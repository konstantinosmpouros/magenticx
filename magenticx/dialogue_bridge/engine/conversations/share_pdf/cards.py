"""The small things around an answer's text: files, pictures, charts, and the cards of the work it did.

Each is one quiet box that says what it is in words: a workflow with when it
runs and its steps, a schedule with how often, a report with its sources,
questions with what was answered.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from pathlib import PurePosixPath
from typing import Any

from core.database import AttachmentTable
from engine.conversations.share_pdf.blocks import NOTE, BlockWriter
from engine.conversations.share_pdf.canvas import INK, INK_FAINT, INK_SOFT, OUTLINE, PANEL, RULE, WHITE, Page, Path
from engine.conversations.share_pdf.chart_data import Chart
from engine.conversations.share_pdf.charts import ChartDrawing
from engine.conversations.share_pdf.flow import Panel, Row
from engine.conversations.share_pdf.frames import Frame, baseline, spaced
from engine.conversations.share_pdf.parts import (
    Interjection, LivePage, NewConversation, Present, Questions, Report, Schedule, TaskEnd, TaskStart,
    Workflow,
)
from engine.conversations.share_pdf.pictures import Picture
from engine.conversations.share_pdf.typeset import Line, Look

_NAME = Look(size=12.8, leading=17.3, bold=True)
_FACT = Look(size=11.5, leading=15.5, color=INK_FAINT)
_TITLE = Look(size=13.6, leading=18.5, bold=True)
_DETAIL = Look(size=12, leading=17, color=INK_SOFT)
_CHART_TITLE = Look(size=14, leading=20, bold=True)
_LABEL = Look(size=12, leading=17, bold=True)
_BADGE = Look(size=9.5, leading=12, color=WHITE, bold=True)
_CHIP_HEIGHT = 51.0
_TALLEST_UPLOAD = 300.0

Icon = Callable[[Page, float, float], None]


@dataclass(frozen=True)
class Card:
    """What one card says: its name, how it stands now, and its lines."""

    icon: Icon
    title: str
    state: str
    facts: Sequence[str]
    details: Sequence[str] = ()


def _file_type(name: str, mime: str) -> str:
    """"XLSX": the name's ending, else the second half of its type."""
    ending = PurePosixPath(name).suffix.lstrip(".") or mime.rpartition("/")[2].rpartition(".")[2].rpartition("+")[2]
    return "".join(character for character in ending.upper() if character.isalnum())[:5]


class CardWriter:
    """Draws the cards with the writer of the text around them."""

    def __init__(self, blocks: BlockWriter) -> None:
        self.blocks = blocks
        self.words = blocks.words
        self.setter = blocks.setter

    # ---------------------------------------------------------------- files and pictures
    def file(self, attachment: AttachmentTable) -> tuple[str, str, str]:
        """A file's type, name and size as its chip says them."""
        name = attachment.file_name or self.words.say("file")
        size = self.words.size(attachment.size_bytes) if attachment.size_bytes else ""
        return _file_type(name, attachment.mime_type or ""), attachment.title or name, size

    def files(self, files: list[tuple[str, str, str]], frame: Frame) -> list[Row]:
        """Chips beside each other, as many on a row as fit."""
        rows: list[list[tuple[float, float, Callable[[Page, float, float], None]]]] = [[]]
        at = 0.0
        for kind, name, size in files:
            width, draw = self._chip(kind, name, size, frame.width)
            if rows[-1] and at + width > frame.width:
                rows.append([])
                at = 0.0
            rows[-1].append((at, width, draw))
            at += width + 10
        return [replace(self._chip_row(row, frame), space=0 if number == 0 else 9) for number, row in enumerate(rows) if row]

    def _chip_row(self, chips: list[tuple[float, float, Callable[[Page, float, float], None]]], frame: Frame) -> Row:
        def draw(page: Page, top: float) -> None:
            for at, width, draw_chip in chips:
                page.box(frame.x + at, top, width, _CHIP_HEIGHT, fill=WHITE, outline=OUTLINE, radii=11)
                draw_chip(page, frame.x + at, top)

        return Row(_CHIP_HEIGHT, draw, panels=frame.panels)

    def _chip(self, kind: str, name: str, size: str, most: float) -> tuple[float, Callable[[Page, float, float], None]]:
        badge = self.setter.one_line(kind or "·", _BADGE, 60)
        wide = max(29.0, badge.width + 12)
        title = self.setter.one_line(name, _NAME, most - wide - 37)
        fact = self.setter.one_line(size, _FACT, most - wide - 37)

        def draw(page: Page, x: float, top: float) -> None:
            page.fill(Path().rectangle(x + 10, top + 12, wide, 27, 6), INK)
            badge.draw(page, x + 10 + (wide - badge.width) / 2, top + 29)
            text = x + 10 + wide + 11
            if size:
                title.draw(page, text, baseline(top + 9, _NAME.leading, _NAME.size))
                fact.draw(page, text, baseline(top + 26.3, _FACT.leading, _FACT.size))
            else:
                title.draw(page, text, baseline(top, _CHIP_HEIGHT, _NAME.size))

        return wide + 37 + max(title.width, fact.width), draw

    def picture(self, picture: Picture, name: str, frame: Frame, *, uploaded: bool) -> list[Row]:
        """A picture with its name under it."""
        shown = self.blocks.picture_row(picture, frame, **({"tallest": _TALLEST_UPLOAD} if uploaded else {}))
        return [replace(shown, keep=True), *spaced([self._line(self.setter.one_line(name, NOTE, frame.width), NOTE, frame)], 5)]

    def _line(self, line: Line, look: Look, frame: Frame) -> Row:
        return Row(look.leading, lambda page, top: line.draw(page, frame.x, baseline(top, look.leading, look.size)),
                   panels=frame.panels)

    # ---------------------------------------------------------------- charts
    def chart(self, chart: Chart, frame: Frame) -> list[Row]:
        """A chart in its own box, with its title; whole on one page."""
        inner = frame.inset(20, 20)
        titles = self.setter.lines_of(chart.title or self.words.say("chart"), _CHART_TITLE, inner.width)[:3]
        subtitles = self.setter.lines_of(chart.subtitle, _DETAIL, inner.width)[:3] if chart.subtitle else []
        drawing = ChartDrawing(chart, inner.width, self.setter, self.words)
        head = len(titles) * _CHART_TITLE.leading + len(subtitles) * _DETAIL.leading
        height = 16 + head + 12 + drawing.height + 14

        def draw(page: Page, top: float) -> None:
            page.box(frame.x, top, frame.width, height, outline=OUTLINE, radii=12)
            y = top + 16
            for lines, look in ((titles, _CHART_TITLE), (subtitles, _DETAIL)):
                for line in lines:
                    line.draw(page, inner.x, baseline(y, look.leading, look.size))
                    y += look.leading
            drawing.draw(page, inner.x, y + 12)

        return [Row(height, draw, panels=frame.panels)]

    # ---------------------------------------------------------------- cards
    def card(self, card: Card, frame: Frame) -> list[Row]:
        """One boxed card: a dark tile with its sign, the name, its state at the right, and what it says under them."""
        left, room = 58.0, frame.width - 58 - 17
        state = self.setter.one_line(card.state, _DETAIL, 220)
        title = self.setter.lines_of(card.title, _TITLE, room - (state.width + 18 if card.state else 0))[:2]
        facts = self.setter.one_line("\u00a0 ·\u00a0 ".join(fact for fact in card.facts if fact), _DETAIL, room)
        details = [line for text in card.details if text for line in self.setter.lines_of(text, _DETAIL, room)[:4]]
        text_height = len(title) * _TITLE.leading + _DETAIL.leading + (4 + len(details) * _DETAIL.leading if details else 0)
        height = max(58.0, text_height + 23)

        def draw(page: Page, top: float) -> None:
            page.box(frame.x, top, frame.width, height, fill=WHITE, outline=OUTLINE, radii=12)
            page.fill(Path().rectangle(frame.x + 13, top + 13, 32, 32, 8), INK)
            card.icon(page, frame.x + 21, top + 21)
            y = top + (height - text_height) / 2
            state.draw(page, frame.x + frame.width - 17 - state.width, baseline(y, _TITLE.leading, _DETAIL.size))
            for line in title:
                line.draw(page, frame.x + left, baseline(y, _TITLE.leading, _TITLE.size))
                y += _TITLE.leading
            for number, line in enumerate((facts, *details)):
                y += 4 if number == 1 else 0
                line.draw(page, frame.x + left, baseline(y, _DETAIL.leading, _DETAIL.size))
                y += _DETAIL.leading

        return [Row(height, draw, panels=frame.panels)]

    def _state(self, left: str, now: Present) -> str:
        """What ended in the answer itself stays so; anything else only as it stands now."""
        state = left if left in ("declined", "unfinished", "stopped") else now.state
        return self.words.say(state) if state else ""

    def workflow(self, flow: Workflow, now: Present) -> Card:
        return Card(
            _flow_icon, flow.name or self.words.say("workflow"), self._state(flow.state, now),
            [self.words.say("workflow") if flow.name else "", self._begins({**flow.starts, **now.times}),
             self.words.count("steps", flow.step_count) if flow.step_count else ""],
            ["\u00a0 →\u00a0 ".join(flow.steps)],
        )

    def _begins(self, starts: Mapping[str, Any]) -> str:
        """When a workflow runs: its own schedule, by hand, or after another."""
        if starts.get("kind") == "trigger.manual":
            return self.words.say("begins_manual")
        if starts.get("kind") == "trigger.workflow":
            return self.words.say("begins_after")
        # An older answer kept no times: its first step's own words say them.
        return self._times(starts) or (str(starts.get("label") or "") if starts.get("kind") == "trigger.schedule" else "")

    def _times(self, times: Mapping[str, Any]) -> str:
        return self._how_often(times.get("cron"), times.get("everySeconds"), times.get("runAt"))

    def _how_often(self, cron: Any, seconds: Any, once: Any) -> str:
        if isinstance(cron, str) and cron.strip():
            return self.words.cron(cron)
        if isinstance(seconds, (int, float)) and seconds > 0:
            return self.words.every(seconds)
        moment = _moment(once)
        return self.words.once(moment) if moment else ""

    def schedule(self, schedule: Schedule, now: Present) -> Card:
        when, minutes = schedule.when, schedule.when.get("every_minutes")
        often = self._times(now.times) or self._how_often(when.get("cron"), minutes * 60 if isinstance(minutes, (int, float)) else None, when.get("once"))
        once = "runAt" in now.times or when.get("once")
        return Card(
            _calendar_icon, schedule.title or self.words.say("schedule"), self._state(schedule.state, now),
            [self.words.say("schedule") if schedule.title else "", often,
             f"{self.words.say('next_run')}: {self.words.said(now.next_run)}" if now.next_run and not once else ""],
        )

    def report(self, report: Report) -> Card:
        kind = self.words.say("deep_research" if report.deep else "research")
        if report.sources is not None or report.status in ("done", "partial"):
            state = "report_partial" if report.status == "partial" else "report_done"
        else:
            state = {"failed": "report_failed", "answered": "report_answered"}.get(report.status, "report_stopped")
        sources = self.words.count("sources", report.sources) if report.sources else ""
        return Card(_report_icon, report.title or kind, self.words.say(state), [kind if report.title else "", sources])

    def page(self, page: LivePage) -> Card:
        kind = self.words.say("live_page")
        fact = self.words.say("version", number=page.version) if page.version else self.words.say("page_stopped")
        return Card(_page_icon, page.title or kind, "", [kind if page.title else "", fact])

    def conversation(self, started: NewConversation) -> Card:
        return Card(_bubble_icon, started.title, "", [self.words.say("new_conversation")])

    # ---------------------------------------------------------------- words between the work
    def questions(self, questions: Questions, frame: Frame) -> list[Row]:
        """What the agent asked, each with what the user chose."""
        panel = Panel(frame.x, frame.width, outline=OUTLINE, radius=12, above=13, below=14)
        inner = frame.on(panel, 18, 18)
        rows = [replace(row, keep=True) for row in self.blocks.plain(self.words.say("questions"), _LABEL, inner)]
        answer_look = Look(size=13.6, leading=20, bold=True)
        for question, answer in questions.asked:
            rows += spaced(self.blocks.plain(question, replace(_DETAIL, size=12.8, leading=18.5), inner, keep=True), 8)
            said = answer or self.words.say("no_answer")
            rows += self.blocks.plain(said, answer_look if answer else replace(answer_look, bold=False, color=INK_FAINT), inner)
        return rows

    def interjection(self, said: Interjection, frame: Frame) -> list[Row]:
        """What the user wrote meanwhile, in the same grey as their messages, a little to the right."""
        panel = Panel(frame.x + 60, frame.width - 60, fill=PANEL, radius=12, above=11, below=11)
        inner = frame.on(panel, 77, 17)
        label = [replace(row, keep=True) for row in self.blocks.plain(self.words.say("interjection"), _LABEL, inner)]
        return [*label, *spaced(self.blocks.markdown(hard_breaks(said.text), inner), 3)]

    def task_start(self, task: TaskStart, frame: Frame) -> list[Row]:
        """Work given to another agent: who and what, on one line."""
        name = self.setter.one_line(task.name or self.words.say("subagent"), replace(_LABEL, color=INK), frame.width * 0.45)
        about = self.setter.one_line(task.about, _DETAIL, frame.width - name.width - 30)

        def draw(page: Page, top: float) -> None:
            stands = baseline(top, _DETAIL.leading, _DETAIL.size)
            branch = Path().move(frame.x + 4, top + 1).line(frame.x + 4, top + 6).curve(
                (frame.x + 4, top + 9), (frame.x + 4, top + 9), (frame.x + 13, top + 9))
            page.stroke(branch, INK_FAINT, 1.2)
            name.draw(page, frame.x + 19, stands)
            about.draw(page, frame.x + 19 + name.width + 8, stands)

        return [Row(_DETAIL.leading, draw, panels=frame.panels)]

    def task_end(self, task: TaskEnd, frame: Frame) -> list[Row]:
        name = task.name or self.words.say("subagent")
        if task.status in ("error", "failed"):
            text = self.words.say("task_failed", name=name)
        elif task.status in ("cancelled", "stopped"):
            text = self.words.say("task_stopped", name=name)
        elif task.milliseconds is not None:
            text = self.words.say("task_finished_in", name=name, took=self.words.took(task.milliseconds))
        else:
            text = self.words.say("task_finished", name=name)
        return self.note(text, frame)

    def note(self, text: str, frame: Frame) -> list[Row]:
        """A quiet line in the middle, between two thin rules."""
        line = self.setter.one_line(text, NOTE, frame.width - 60)
        side = (frame.width - line.width) / 2 - 8

        def draw(page: Page, top: float) -> None:
            for x in (frame.x, frame.x + frame.width - side):
                page.rule(x, top + NOTE.leading / 2, side, RULE)
            line.draw(page, frame.x + side + 8, baseline(top, NOTE.leading, NOTE.size))

        return [Row(NOTE.leading, draw, panels=frame.panels)]


def hard_breaks(text: str) -> str:
    """A person's text: each of their line breaks is one, which Markdown alone would join."""
    return "\n".join(line if line.lstrip().startswith("|") else f"{line.rstrip()}  " if line.strip() else "" for line in text.split("\n"))


def _moment(value: Any) -> datetime | None:
    """A stored time: ISO, or a schedule's "Monday 2027-01-04 08:00"."""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text[0].isalpha():
        text = text.partition(" ")[2]
    try:
        return datetime.fromisoformat(text)
    except ValueError:
        return None


# -------------------------------------------------------------------- signs, 16 pixels wide, white on the dark tile
def _strokes(page: Page, *paths: Path) -> None:
    for path in paths:
        page.stroke(path, WHITE, 1.4, round_ends=True)


def _flow_icon(page: Page, x: float, y: float) -> None:
    _strokes(page, Path().rectangle(x + 1, y + 1, 5.5, 5.5, 1.4), Path().rectangle(x + 9.5, y + 9.5, 5.5, 5.5, 1.4),
             Path().move(x + 3.8, y + 6.5).line(x + 3.8, y + 10.5).curve((x + 3.8, y + 12.3), (x + 3.8, y + 12.3), (x + 9.5, y + 12.3)))


def _calendar_icon(page: Page, x: float, y: float) -> None:
    _strokes(page, Path().rectangle(x + 1.5, y + 2.5, 13, 12, 2), Path().move(x + 1.5, y + 6.5).line(x + 14.5, y + 6.5),
             Path().move(x + 5, y + 1).line(x + 5, y + 3.8), Path().move(x + 11, y + 1).line(x + 11, y + 3.8))


def _report_icon(page: Page, x: float, y: float) -> None:
    _strokes(page, Path().rectangle(x + 2.5, y + 1, 11, 14, 2), *(
        Path().move(x + 5.5, y + row).line(x + end, y + row) for row, end in ((5, 10.5), (8, 10.5), (11, 8.5))))


def _page_icon(page: Page, x: float, y: float) -> None:
    _strokes(page, Path().rectangle(x + 1, y + 2, 14, 12, 2), Path().move(x + 1, y + 5.8).line(x + 15, y + 5.8))
    page.fill(Path().circle(x + 3.6, y + 4, 0.8), WHITE)


def _bubble_icon(page: Page, x: float, y: float) -> None:
    _strokes(page, Path().rectangle(x + 1, y + 1.8, 14, 9.8, 2.6), Path().move(x + 4.5, y + 11.6).line(x + 4.5, y + 14.6).line(x + 8, y + 11.6))


__all__ = ["Card", "CardWriter", "hard_breaks"]
