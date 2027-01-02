"""Every block of a message's Markdown as rows: text, headings, lists, quotes, code, formulas, pictures, diagrams."""
from __future__ import annotations

import hashlib
import re
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field, replace

from engine.conversations.share_pdf.canvas import (
    CODE_PANEL, INK, INK_FAINT, INK_SOFT, OUTLINE, RULE, WHITE, Color, Page, Path,
)
from engine.conversations.share_pdf.flow import BOTTOM, TOP, Panel, Row
from engine.conversations.share_pdf.fonts import FontSet, FontStyle
from engine.conversations.share_pdf.formulas import Box, read_formula
from engine.conversations.share_pdf.frames import Frame, baseline, drawn_over, line_rows, spaced
from engine.conversations.share_pdf.inline import Span, read_inline
from engine.conversations.share_pdf.markdown import (
    Block, Code, Footnote, Formula, Heading, Item, ItemList, Paragraph, Quote, Rule, Table, read_markdown,
)
from engine.conversations.share_pdf.pictures import Picture
from engine.conversations.share_pdf.tables import table_rows
from engine.conversations.share_pdf.typeset import Look, Typesetter
from engine.conversations.share_pdf.words import Words

_HEADINGS = {
    1: (Look(size=21, leading=28, bold=True), 24.0, 9.0),
    2: (Look(size=18.5, leading=26, bold=True), 22.0, 8.0),
    3: (Look(size=15, leading=23, bold=True), 16.0, 5.0),
}
_SMALL_HEADING = (Look(size=14.2, leading=22.4, bold=True, color=INK_SOFT), 14.0, 4.0)
_CODE = Look(size=12.3, leading=19.7)
_CODE_STYLE = FontStyle(code=True)
_LANGUAGE = Look(size=11, leading=19.7, color=INK_FAINT)
NOTE = Look(size=12, leading=17, color=INK_FAINT)
_FOOTNOTE = Look(size=12.3, leading=18.5, color=INK_SOFT)
_MARK: Color = (139, 139, 147)

_TALLEST = BOTTOM - TOP - 4 - 70
_TALLEST_PICTURE = 430.0
#: Names a code block's language is written by; any other is shown as its fence says it.
_LANGUAGES = {
    "py": "Python", "python": "Python", "js": "JavaScript", "javascript": "JavaScript", "ts": "TypeScript",
    "typescript": "TypeScript", "jsx": "JSX", "tsx": "TSX", "json": "JSON", "yaml": "YAML", "yml": "YAML", "html": "HTML",
    "css": "CSS", "sql": "SQL", "sh": "Shell", "shell": "Shell", "bash": "Bash", "powershell": "PowerShell", "java": "Java",
    "c": "C", "cpp": "C++", "c++": "C++", "csharp": "C#", "cs": "C#", "go": "Go", "rust": "Rust", "ruby": "Ruby", "php": "PHP",
    "kotlin": "Kotlin", "swift": "Swift", "r": "R", "xml": "XML", "markdown": "Markdown", "md": "Markdown", "toml": "TOML",
    "diff": "Diff", "dockerfile": "Dockerfile", "latex": "LaTeX", "mermaid": "Mermaid", "csv": "CSV",
}


def diagram_id(source: str) -> str:
    """The name both sides know a diagram by: the hash of its source, as the message's Markdown holds it."""
    return hashlib.sha256(source.strip().encode("utf-8", "ignore")).hexdigest()[:32]


@dataclass
class _Placed:
    """A block's rows with the distance it wants above and below."""

    rows: list[Row]
    above: float
    below: float


@dataclass
class BlockWriter:
    """Writes Markdown with one document's fonts, words, and the pictures the client drew of its diagrams."""

    fonts: FontSet
    words: Words
    diagrams: Mapping[str, Picture] = field(default_factory=dict)
    setter: Typesetter = field(init=False)
    _references: dict[str, str] = field(init=False, default_factory=dict)
    _pictures: Mapping[str, Picture] = field(init=False, default_factory=dict)

    def __post_init__(self) -> None:
        self.setter = Typesetter(self.fonts, self._inline_formula)

    def _inline_formula(self, source: str, size: float, color: Color) -> Box | None:
        return read_formula(source, size, color, self.fonts)

    def markdown(self, source: str, frame: Frame, pictures: Mapping[str, Picture] | None = None) -> list[Row]:
        """A message's text. ``pictures`` are the saved pictures its Markdown names, by address."""
        document = read_markdown(source)
        self._references, self._pictures = document.references, pictures or {}
        return self._blocks(document.blocks, frame)

    def plain(self, text: str, look: Look, frame: Frame, *, keep: bool = False, align: float = 0.0) -> list[Row]:
        """Words of our own or a title: no Markdown in it is read."""
        return line_rows(self.setter.lines_of(text, look, frame.width), look, frame, keep=keep, align=align)

    def _read(self, text: str) -> list[Span]:
        return read_inline(text, self._references)

    def _blocks(self, blocks: list[Block], frame: Frame, *, tight: bool = False) -> list[Row]:
        """The blocks one under another; of two distances that meet, the larger counts."""
        rows: list[Row] = []
        below, lead = 0.0, ""
        for block in blocks:
            placed = self._block(block, frame)
            if not placed.rows:
                continue
            above = max(below, placed.above) if rows else 0.0
            if lead and (lead.endswith(":") or isinstance(block, (Code, Formula, Table))):
                # A line that introduces something stands over it, never alone at a page's foot.
                rows[-1] = replace(rows[-1], keep=True)
            rows += spaced(placed.rows, min(above, 4.0) if tight else above)
            below = placed.below
            lead = block.text.rstrip() if isinstance(block, Paragraph) and len(placed.rows) <= 2 else ""
        return rows

    def _block(self, block: Block, frame: Frame) -> _Placed:
        match block:
            case Paragraph():
                return self._paragraph(block.text, frame)
            case Heading():
                look, above, below = _HEADINGS.get(block.level, _SMALL_HEADING)
                lines = self.setter.lines([replace(span, bold=False) for span in self._read(block.text)], look, frame.width)
                return _Placed([replace(row, keep=True) for row in line_rows(lines, look, frame)], above, below)
            case ItemList():
                return _Placed(self._list(block, frame), 0, 12)
            case Table():
                return _Placed(table_rows(block, frame, self.setter, self._read), 12, 18)
            case Code() if block.diagram and block.text.strip():
                return self._diagram(block, frame)
            case Code():
                return _Placed(self._code(block, frame), 10, 16)
            case Formula():
                return self._formula(block, frame)
            case Quote():
                panel = Panel(frame.x, frame.width, bar=OUTLINE, above=1, below=1)
                inner = replace(frame.on(panel, 17), look=replace(frame.look, color=INK_SOFT))
                return _Placed(self._blocks(block.blocks, inner), 8, 14)
            case Footnote():
                lines = self.setter.lines([Span(block.label, raised=True), Span(" "), *self._read(block.text)], _FOOTNOTE, frame.width)
                return _Placed(line_rows(lines, _FOOTNOTE, frame), 4, 4)
            case Rule():
                return _Placed([Row(1, lambda page, top: page.rule(frame.x, top, frame.width), panels=frame.panels)], 20, 20)

    # ---------------------------------------------------------------- text
    def _paragraph(self, text: str, frame: Frame) -> _Placed:
        """Text; a picture in it gets its own row between the words before and after it."""
        parts: list[list[Span] | Picture] = [[]]
        for span in self._read(text):
            picture = self._pictures.get(span.picture or "")
            if span.picture is None:
                parts[-1].append(span)
            elif picture is not None:
                parts += [picture, []]
            elif span.text.strip():
                # A picture we do not have is named, never fetched.
                parts[-1].append(replace(span, text=f"[{self.words.say('image')}: {span.text}]", picture=None))
        rows: list[Row] = []
        for part in parts:
            if isinstance(part, Picture):
                rows += spaced([self.picture_row(part, frame)], 8 if rows else 0)
            elif any(span.text.strip() for span in part):
                set_rows = line_rows(self.setter.lines(part, frame.look, frame.width), frame.look, frame)
                rows += spaced(set_rows, 8 if rows else 0)
        return _Placed(rows, 0, 11)

    # ---------------------------------------------------------------- lists
    def _list(self, block: ItemList, frame: Frame, depth: int = 0) -> list[Row]:
        numbers = [] if block.start is None else [f"{block.start + at}." for at in range(len(block.items))]
        style = FontStyle()
        widest = max((self.fonts.width(number, frame.look.size, style) for number in numbers), default=0.0)
        indent = max(19.0, widest + 8)
        rows: list[Row] = []
        for at, item in enumerate(block.items):
            inner = frame.inset(indent)
            made = self._item(item, inner, depth, tight=not block.loose) or line_rows(
                self.setter.lines([], frame.look, frame.width), frame.look, inner
            )
            mark = self._number_mark(numbers[at], frame, widest) if numbers and item.done is None else _mark(item, frame, depth)
            made[0] = drawn_over(made[0], mark)
            rows += spaced(made, 0 if not rows else 9 if block.loose else 4)
        return rows

    def _item(self, item: Item, frame: Frame, depth: int, *, tight: bool) -> list[Row]:
        rows: list[Row] = []
        for block in item.blocks:
            if isinstance(block, ItemList):
                rows += spaced(self._list(block, frame, depth + 1), 4 if rows else 0)
            else:
                plain = tight and isinstance(block, Paragraph)
                rows += spaced(self._blocks([block], frame), (4 if plain else 9) if rows else 0)
        return rows

    def _number_mark(self, number: str, frame: Frame, widest: float) -> Callable[[Page, float], None]:
        look = frame.look
        width = self.fonts.width(number, look.size, FontStyle())

        def draw(page: Page, top: float) -> None:
            page.text(frame.x + widest - width, baseline(top, look.leading, look.size), number, look.size, color=INK_SOFT)

        return draw

    # ---------------------------------------------------------------- code
    def _code(self, block: Code, frame: Frame) -> list[Row]:
        panel = Panel(frame.x, frame.width, fill=CODE_PANEL, outline=RULE, radius=10, above=13, below=13)
        inner = frame.on(panel, 17, 17)
        name = _LANGUAGES.get(block.language.lower(), block.language[:24])
        label = self.setter.one_line(name, _LANGUAGE, 140)
        room = inner.width
        lines = []
        for number, line in enumerate(self.fonts.printable(block.text).split("\n")):
            # The first line stops before the language's name.
            lines += self._wrapped_code(line, room - (label.width + 14 if number == 0 and name else 0), room)
        rows = [self._code_row(line, inner) for line in lines]
        if len(rows) > 1:
            rows[0], rows[-2] = replace(rows[0], keep=True), replace(rows[-2], keep=True)
        if name:
            rows[0] = drawn_over(rows[0], lambda page, top: label.draw(
                page, inner.x + room - label.width, baseline(top, _LANGUAGE.leading, _LANGUAGE.size)))
        return rows

    def _code_row(self, line: str, frame: Frame) -> Row:
        def draw(page: Page, top: float) -> None:
            page.text(frame.x, baseline(top, _CODE.leading, _CODE.size), line, _CODE.size, _CODE_STYLE, _CODE.color)

        return Row(_CODE.leading, draw, panels=frame.panels)

    def _wrapped_code(self, line: str, first: float, width: float) -> Iterator[str]:
        """A line of code cut where it is full, after a space or a mark when there is one; what goes on is indented."""
        line = line.rstrip()
        hang = " " * min(len(line) - len(line.lstrip()) + 2, 24)
        room = first
        while self.fonts.width(line[:400], _CODE.size, _CODE_STYLE) > room:
            used, count = 0.0, 0
            for character in line:
                used += self.fonts.width(character, _CODE.size, _CODE_STYLE)
                if used > room:
                    break
                count += 1
            breaks = [match.end() for match in re.finditer(r"[\s,;(){}\[\]/|&=.:-]", line[:count]) if match.end() > count * 0.6]
            count = max(breaks[-1] if breaks else count, len(hang) + 1)
            yield line[:count]
            line, room = hang + line[count:].lstrip(), width
        yield line

    # ---------------------------------------------------------------- what is drawn
    def _formula(self, block: Formula, frame: Frame) -> _Placed:
        """A formula in the middle of its own lines, smaller when it is wide; its source when it cannot be drawn."""
        size = frame.look.size * 1.12
        box = read_formula(block.text, size, frame.look.color, self.fonts)
        if box is not None and box.width > frame.width:
            size = max(size * frame.width / box.width * 0.99, 7.5)
            box = read_formula(block.text, size, frame.look.color, self.fonts)
        if box is None or box.width > frame.width:
            return _Placed(self._code(Code("latex", block.text), frame), 10, 16)
        made = box

        def draw(page: Page, top: float) -> None:
            made.draw(page, frame.x + (frame.width - made.width) / 2, top + made.ascent)

        return _Placed([Row(made.ascent + made.descent, draw, panels=frame.panels)], 15, 17)

    def _diagram(self, block: Code, frame: Frame) -> _Placed:
        """The client's drawing of a Mermaid diagram, whole on one page; without one, its text and a line that says so."""
        picture = self.diagrams.get(diagram_id(block.text))
        if picture is not None:
            return _Placed([self.picture_row(picture, frame, tallest=_TALLEST, density=2, centred=True)], 12, 18)
        note = self.plain(self.words.say("diagram_as_text"), NOTE, frame)
        return _Placed([*self._code(block, frame), *spaced(note, 6)], 10, 16)

    def picture_row(self, picture: Picture, frame: Frame, *, tallest: float = _TALLEST_PICTURE, density: float = 1.5,
                    centred: bool = False) -> Row:
        """A picture at its own size, or as large as the column and the page allow."""
        width, height = picture.pixel_width / density, picture.pixel_height / density
        scale = min(1.0, frame.width / width, tallest / height)
        width, height = width * scale, height * scale
        x = frame.x + ((frame.width - width) / 2 if centred else 0)
        return Row(height, lambda page, top: page.picture(picture, x, top, width, height, radius=0 if centred else 8),
                   panels=frame.panels)


def _mark(item: Item, frame: Frame, depth: int) -> Callable[[Page, float], None]:
    """An entry's mark: a box to tick for a task, else a dot, a ring, a square by how deep it is."""

    def draw(page: Page, top: float) -> None:
        middle = top + frame.look.leading / 2
        if item.done is not None:
            x, y = frame.x + 0.5, middle - 6
            page.box(x, y, 12.5, 12.5, fill=INK if item.done else None, outline=None if item.done else _MARK, radii=3.5)
            if item.done:
                tick = Path().move(x + 3.2, y + 6.5).line(x + 5.5, y + 8.9).line(x + 9.5, y + 4)
                page.stroke(tick, WHITE, 1.5, round_ends=True)
        elif depth % 3 == 0:
            page.fill(Path().circle(frame.x + 6, middle + 0.4, 2.5), _MARK)
        elif depth % 3 == 1:
            page.stroke(Path().circle(frame.x + 6, middle + 0.4, 2.2), _MARK, 1)
        else:
            page.fill(Path().rectangle(frame.x + 4, middle - 1.6, 4, 4), _MARK)

    return draw


__all__ = ["NOTE", "BlockWriter", "diagram_id"]
