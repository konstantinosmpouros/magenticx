"""The conversation as a document: its first page's head, the running head and foot, every turn, the sources.

:func:`render_conversation_pdf` is the entry point. It only draws: what it
needs from the database or the client (pictures, diagrams, sources, the
reader's language) is handed to it, and it opens no address and no file but
its own fonts and words.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from urllib.parse import urlsplit

from core.database import ConversationTable, MessageTable
from engine.conversations.share_pdf.blocks import BlockWriter
from engine.conversations.share_pdf.canvas import (
    INK, INK_FAINT, INK_SOFT, PAGE_HEIGHT, PANEL, RULE, Color, Page,
)
from engine.conversations.share_pdf.cards import CardWriter, hard_breaks
from engine.conversations.share_pdf.flow import BOTTOM, MARGIN, TOP, WIDTH, Flow, PagesFull, Panel, Row
from engine.conversations.share_pdf.fonts import FontSet, FontStyle
from engine.conversations.share_pdf.frames import Frame, baseline, spaced
from engine.conversations.share_pdf.inline import CITATION_MARK, safe_url
from engine.conversations.share_pdf.parts import (
    ChartPart, Compaction, FilePart, Interjection, LivePage, NewConversation, Part, Present, Questions,
    Report, Schedule, TaskEnd, TaskStart, TextPart, Workflow,
)
from engine.conversations.share_pdf.pictures import Picture
from engine.conversations.share_pdf.scope import AttachedFile, Ending, Turn, conversation_turns
from engine.conversations.share_pdf.typeset import Look
from engine.conversations.share_pdf.words import Words
from engine.conversations.share_pdf.writer import build_pdf
from schema import ConversationSource
from utils.citations import CitedSource, number_citations

#: A longer conversation ends here with a line that says so: a file of any size would help nobody.
_MOST_PAGES = 600
_BOLD = FontStyle(bold=True)
_TITLE = Look(size=33, leading=39, bold=True)
_META = Look(size=13, leading=20, color=INK_SOFT)
_WHO = Look(size=13, leading=22, bold=True)
_SOURCES_TITLE = Look(size=22, leading=30, bold=True)
_SOURCE_NAME = Look(size=13, leading=18.9, bold=True)
_SOURCE_SITE = Look(size=12, leading=17.4, color=INK_SOFT)
_TITLE_WIDTH = 590.0
_BETWEEN_TURNS = 28.0


@dataclass(frozen=True)
class Material:
    """What the document is drawn with besides the messages.

    ``pictures`` by attachment id; ``diagrams`` by the id of their source
    (``blocks.diagram_id``), as the client drew them; ``present`` by the id of a
    workflow or schedule, how it stands now.
    """

    words: Words = field(default_factory=Words)
    sources: Mapping[str, ConversationSource] = field(default_factory=dict)
    pictures: Mapping[str, Picture] = field(default_factory=dict)
    diagrams: Mapping[str, Picture] = field(default_factory=dict)
    present: Mapping[str, Present] = field(default_factory=dict)


def render_conversation_pdf(
    conversation: ConversationTable, messages: list[MessageTable], material: Material | None = None
) -> bytes:
    """The scoped messages as a PDF file. Citation markers become small numbers with the
    sources listed at the end; a marker whose source is not known is left out."""
    return _ConversationDocument(conversation, material or Material()).render(conversation_turns(messages))


class _ConversationDocument:
    """One conversation being laid out."""

    def __init__(self, conversation: ConversationTable, material: Material) -> None:
        self.material = material
        self.words = material.words
        self.fonts = FontSet.load()
        self.blocks = BlockWriter(self.fonts, self.words, material.diagrams)
        self.cards = CardWriter(self.blocks)
        self.agent = conversation.agent.name if conversation.agent else conversation.agent_name or self.words.say("agent")
        self.title = " ".join((conversation.title or "").split()) or self.words.say("untitled")
        self.date = conversation.updated_at or datetime.now(UTC)
        self.frame = Frame()
        self.flow = Flow(self.fonts, self._running_head, _MOST_PAGES)

    def render(self, turns: list[Turn]) -> bytes:
        self.date = next((turn.created_at for turn in reversed(turns) if turn.created_at), self.date)
        cited = self._number_citations(turns)
        self.flow.add(self._head(len(turns)))
        if not turns:
            self.flow.add(spaced(self.blocks.plain(self.words.say("empty"), _META, self.frame), _BETWEEN_TURNS))
        try:
            for turn in turns:
                self.flow.add(self._turn(turn))
            self._add_sources(cited)
        except PagesFull:
            self.flow.most_pages = None
            self.flow.add(spaced(self.cards.note(self.words.say("cut"), self.frame), 20))
        self.flow.close()
        for number, page in enumerate(self.flow.pages, start=1):
            self._foot(page, number)
        return build_pdf(self.flow.pages, self.fonts, title=self.title, language=self.words.language, created=datetime.now(UTC))

    def _number_citations(self, turns: list[Turn]) -> list[CitedSource]:
        """Put each citation's numbers into the texts, one numbering for the whole document."""
        places = [(turn, at, part) for turn in turns for at, part in enumerate(turn.parts) if isinstance(part, TextPart)]
        texts, cited = number_citations(
            [part.text for _, _, part in places], self.material.sources,
            lambda numbers: f"{CITATION_MARK}{','.join(map(str, numbers))}{CITATION_MARK}",
        )
        for (turn, at, part), text in zip(places, texts, strict=True):
            turn.parts[at] = replace(part, text=text)
        return cited

    # ---------------------------------------------------------------- every page
    def _text(self, page: Page, x: float, stands: float, text: str, size: float, color: Color, *, right: bool = False) -> None:
        text = self.fonts.printable(text)
        page.text(x - (self.fonts.width(text, size, FontStyle()) if right else 0), stands, text, size, color=color)

    def _running_head(self, page: Page) -> None:
        """What every page after the first begins with."""
        page.logo(MARGIN, 60, 17)
        date = self.words.date(self.date)
        room = WIDTH - self.fonts.width(date, 11.5, FontStyle()) - 50
        self.blocks.setter.one_line(self.title, Look(size=11.5, color=INK_FAINT), room).draw(page, MARGIN + 25, 72.7)
        self._text(page, MARGIN + WIDTH, 72.7, date, 11.5, INK_FAINT, right=True)
        page.rule(MARGIN, 89, WIDTH, RULE)

    def _foot(self, page: Page, number: int) -> None:
        stands = PAGE_HEIGHT - 40
        self._text(page, MARGIN, stands, "magenticx.com", 11.5, INK_FAINT)
        self._text(page, MARGIN + WIDTH, stands, f"{number} / {len(self.flow.pages)}", 11.5, INK_FAINT, right=True)

    def _head(self, messages: int) -> list[Row]:
        """The first page's head: the name, the title, one line about the conversation, a strong rule."""
        def brand(page: Page, top: float) -> None:
            page.logo(MARGIN, top, 34)
            page.text(MARGIN + 44, top + 22.8, "magenticX", 16, _BOLD, INK)

        meta = "\u00a0 ·\u00a0 ".join((
            self.words.say("with_agent", name=self.agent), self.words.date(self.date), self.words.count("messages", messages),
        ))
        title = self.blocks.setter.lines_of(self.title, _TITLE, _TITLE_WIDTH)
        if len(title) > 4:
            left_over = " ".join(line.text for line in title[3:])
            title = [*title[:3], self.blocks.setter.one_line(left_over, _TITLE, _TITLE_WIDTH)]
        rows = [Row(34, brand, keep=True)]
        rows += [
            Row(_TITLE.leading, lambda page, top, line=line: line.draw(page, MARGIN - 1, baseline(top, _TITLE.leading, _TITLE.size)),
                space=46 if number == 0 else 0, keep=True)
            for number, line in enumerate(title)
        ]
        rows += spaced(self.blocks.plain(meta, _META, self.frame, keep=True), 11)
        rows.append(Row(1.5, lambda page, top: page.rule(MARGIN, top, WIDTH, INK, 1.5), space=25))
        return rows

    # ---------------------------------------------------------------- turns
    def _time(self, moment: datetime | None) -> str:
        """A message's time; with its day when that is not the document's."""
        if moment is None:
            return ""
        same_day = self.words.local(moment).date() == self.words.local(self.date).date()
        return self.words.time(moment) if same_day else self.words.day_and_time(moment)

    def _turn(self, turn: Turn) -> list[Row]:
        return self._question(turn) if turn.sender != "ai" else self._answer(turn)

    def _question(self, turn: Turn) -> list[Row]:
        """The user's message on its grey panel."""
        panel = Panel(MARGIN, WIDTH, fill=PANEL, radius=14, above=15, below=17)
        frame = self.frame.on(panel, 20, 20)
        rows = [self._who(self.words.say("you"), turn.created_at, frame, logo=False)]
        about = self._about(turn)
        if about:
            rows += [replace(row, keep=True) for row in spaced(self.blocks.plain(about, replace(_META, size=12), frame), 2)]
        rows += spaced(self._parts(turn, frame) or self.blocks.plain(self.words.say("no_text"), _META, frame), 3)
        return spaced(rows, _BETWEEN_TURNS)

    def _about(self, turn: Turn) -> str:
        """What a message was written on: a passage of a document, or a part of a live page."""
        if turn.canvas_edit:
            passage = self.blocks.setter.one_line(str(turn.canvas_edit.get("selection") or ""), _META, WIDTH * 0.7).text
            return self.words.say("comment", passage=passage)
        if turn.page_ask:
            element = turn.page_ask.get("element")
            title, section = str(turn.page_ask.get("title") or ""), turn.page_ask.get("section")
            if not isinstance(element, dict):
                return title
            part = self.words.page_part(str(element.get("kind")), element.get("label"), section if isinstance(section, str) else None)
            return f"{title} · {part}" if title else part
        return ""

    def _answer(self, turn: Turn) -> list[Row]:
        who = self._who(turn.agent_name or self.agent, turn.created_at, self.frame, logo=True)
        rows = self._parts(turn, self.frame) or self.blocks.plain(self.words.say("no_text"), _META, self.frame)
        return spaced([who, *spaced(rows, 8)], _BETWEEN_TURNS)

    def _who(self, name: str, moment: datetime | None, frame: Frame, *, logo: bool) -> Row:
        """Who speaks, and when."""
        line = self.blocks.setter.one_line(name, _WHO, frame.width * 0.6)

        def draw(page: Page, top: float) -> None:
            if logo:
                page.logo(frame.x, top, 22)
            x = frame.x + (31 if logo else 0)
            stands = baseline(top, _WHO.leading, _WHO.size)
            line.draw(page, x, stands)
            self._text(page, x + line.width + 10, stands, self._time(moment), 12, INK_FAINT)

        return Row(_WHO.leading, draw, keep=True, panels=frame.panels)

    def _parts(self, turn: Turn, frame: Frame) -> list[Row]:
        """A turn's parts one under another."""
        pictures = {url: self.material.pictures[item.id] for url, item in turn.remote_pictures.items()
                    if item.id in self.material.pictures}
        rows: list[Row] = []
        below = 0.0
        at = 0
        parts = turn.parts
        if turn.command and turn.sender != "ai":
            first = parts[0].text if parts and isinstance(parts[0], TextPart) else ""
            parts = [TextPart(f"`/{turn.command.replace('`', '')}` {first}"), *parts[1 if first else 0 :]]
        while at < len(parts):
            part = parts[at]
            at += 1
            if isinstance(part, TextPart):
                text = part.text if turn.sender == "ai" else hard_breaks(part.text)
                made, above, after = self.blocks.markdown(text, frame, pictures), 0.0, 12.0
            elif isinstance(part, (AttachedFile, FilePart)):
                files: list[AttachedFile | FilePart] = [part]
                while at < len(parts) and isinstance(parts[at], (AttachedFile, FilePart)):
                    files.append(parts[at])
                    at += 1
                made, above, after = self._files(files, frame, uploaded=turn.sender != "ai"), 8.0, 14.0
            else:
                made, above, after = self._other(part, frame)
            if made:
                rows += spaced(made, max(below, above) if rows else 0.0)
                below = after
        return rows

    def _files(self, files: list[AttachedFile | FilePart], frame: Frame, *, uploaded: bool) -> list[Row]:
        """Pictures as pictures, every other file as a chip."""
        rows: list[Row] = []
        chips: list[tuple[str, str, str]] = []
        for file in files:
            if isinstance(file, FilePart):
                # The run showed it, but its copy was not kept.
                name = file.path.rpartition("/")[2]
                chips.append((name.rpartition(".")[2].upper()[:5] if "." in name else "", file.title or name, ""))
                continue
            picture = self.material.pictures.get(file.attachment.id)
            if picture is None:
                chips.append(self.cards.file(file.attachment))
            else:
                name = file.attachment.title or file.attachment.file_name
                rows += spaced(self.cards.picture(picture, name, frame, uploaded=uploaded), 12 if rows else 0)
        return [*rows, *spaced(self.cards.files(chips, frame), 12 if rows else 0)] if chips else rows

    def _present(self, part: Workflow | Schedule) -> Present:
        return self.material.present.get(part.id, Present())

    def _other(self, part: Part | Ending, frame: Frame) -> tuple[list[Row], float, float]:
        """Any part that is neither text nor a file: its rows, and the distance it keeps above and below."""
        cards = self.cards
        match part:
            case ChartPart():
                return cards.chart(part.chart, frame), 12.0, 18.0
            case Workflow():
                return cards.card(cards.workflow(part, self._present(part)), frame), 10.0, 14.0
            case Schedule():
                return cards.card(cards.schedule(part, self._present(part)), frame), 10.0, 14.0
            case Report():
                return cards.card(cards.report(part), frame), 10.0, 14.0
            case LivePage():
                return cards.card(cards.page(part), frame), 10.0, 14.0
            case NewConversation():
                return cards.card(cards.conversation(part), frame), 10.0, 14.0
            case Questions():
                return cards.questions(part, frame), 10.0, 16.0
            case Interjection():
                return cards.interjection(part, frame), 10.0, 16.0
            case TaskStart():
                return cards.task_start(part, frame), 6.0, 6.0
            case TaskEnd():
                return cards.task_end(part, frame), 16.0, 16.0
            case Compaction():
                return cards.note(self.words.say("compacted"), frame), 16.0, 16.0
            case Ending():
                return cards.note(self.words.say("failed" if part.failed else "stopped"), frame), 16.0, 16.0
        return [], 0.0, 0.0

    # ---------------------------------------------------------------- sources
    def _add_sources(self, cited: list[CitedSource]) -> None:
        """The cited sources, each a link; on a page of their own unless they all fit under the text."""
        if not cited:
            return
        rows = [replace(row, keep=True) for row in self.blocks.plain(self.words.say("sources"), _SOURCES_TITLE, self.frame)]
        note = self.blocks.plain(self.words.say("sources_note"), replace(self.frame.look, color=INK_SOFT), self.frame)
        rows += [replace(row, keep=True) for row in spaced(note, 6)]
        for number, source in enumerate(cited):
            rows.append(replace(self._source(source), space=8 if number == 0 else 0))
        needed = sum(row.height + row.space for row in rows)
        if needed > BOTTOM - self.flow.y - 44 or len(self.flow.pages) == 1 and needed > (BOTTOM - TOP) / 2:
            self.flow.break_page()
        self.flow.add(spaced(rows, 44))

    def _source(self, source: CitedSource) -> Row:
        url = safe_url(source.url)
        try:
            site = (urlsplit(source.url).hostname or "").removeprefix("www.")
        except ValueError:
            site = ""
        room = WIDTH - 26
        title = self.blocks.setter.lines_of(source.title, _SOURCE_NAME, room)[:3]
        height = 10 + len(title) * _SOURCE_NAME.leading + _SOURCE_SITE.leading + 11

        def draw(page: Page, top: float) -> None:
            y = top + 10
            self._text(page, MARGIN, baseline(y, _SOURCE_NAME.leading, _SOURCE_NAME.size), str(source.number), 13, INK_FAINT)
            for line in title:
                line.draw(page, MARGIN + 26, baseline(y, _SOURCE_NAME.leading, _SOURCE_NAME.size))
                y += _SOURCE_NAME.leading
            self._text(page, MARGIN + 26, baseline(y, _SOURCE_SITE.leading, _SOURCE_SITE.size), site, _SOURCE_SITE.size, INK_SOFT)
            if url:
                page.link(MARGIN, top + 6, WIDTH, height - 12, url)
            page.rule(MARGIN, top + height - 1, WIDTH, RULE)

        return Row(height, draw)


__all__ = ["Material", "render_conversation_pdf"]
