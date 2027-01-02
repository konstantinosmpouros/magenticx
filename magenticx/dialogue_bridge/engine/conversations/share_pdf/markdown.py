"""The block half of the Markdown a conversation PDF draws: headings, lists, tables, code, quotes, formulas.

The parser reads the text once, line by line, and keeps what each block
contains as nodes; the text inside them is read later (``inline``). It follows
what the chat shows (GitHub's Markdown, ``$$`` formulas, ``•`` as a bullet).
Nesting is bounded, and a fence nobody closed ends with its text.
"""
from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, field

#: Lists and quotes deeper than this are read as plain paragraphs.
_MAX_DEPTH = 8
_MAX_COLUMNS = 24
_MAX_REFERENCES = 500

_FENCE = re.compile(r"^(\s*)(`{3,}|~{3,})\s*([^`]*)$")
_RULE = re.compile(r"^\s{0,3}([-*_])(?:\s*\1){2,}\s*$")
_HEADING = re.compile(r"^\s{0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$")
_UNDERLINE = re.compile(r"^\s{0,3}(=+|-+)\s*$")
_QUOTE = re.compile(r"^\s{0,3}>\s?")
_ITEM = re.compile(r"^(\s*)([-*+•]|\d{1,9}[.)])(\s+|$)")
_TASK = re.compile(r"^\[([ xX])\]\s+")
_SEPARATOR = re.compile(r"^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$")
_FOOTNOTE = re.compile(r"^\s{0,3}\[\^([^\]\s]{1,60})\]:\s*(.*)$")
_REFERENCE = re.compile(r"^\s{0,3}\[([^\]^][^\]]{0,200})\]:\s*<?([^\s>]{1,2000})>?(?:\s+[\"'(].*)?\s*$")


@dataclass(frozen=True)
class Paragraph:
    text: str


@dataclass(frozen=True)
class Heading:
    level: int
    text: str


@dataclass(frozen=True)
class Code:
    """A fenced block; ``diagram`` when its language is Mermaid."""

    language: str
    text: str

    @property
    def diagram(self) -> bool:
        return self.language.lower() == "mermaid"


@dataclass(frozen=True)
class Formula:
    """A ``$$`` block: its LaTeX."""

    text: str


@dataclass(frozen=True)
class Rule:
    """A horizontal line."""


@dataclass(frozen=True)
class Footnote:
    label: str
    text: str


@dataclass(frozen=True)
class Table:
    """``right`` names the columns the author set to the right."""

    header: list[str]
    rows: list[list[str]]
    right: frozenset[int] = frozenset()


@dataclass(frozen=True)
class Item:
    """One entry of a list; ``done`` is set when it is a task."""

    blocks: list[Block]
    done: bool | None = None


@dataclass(frozen=True)
class ItemList:
    """A list; ``start`` is the first number of a numbered one. ``loose``: its entries stand apart."""

    items: list[Item]
    start: int | None = None
    loose: bool = False


@dataclass(frozen=True)
class Quote:
    blocks: list[Block]


Block = Paragraph | Heading | Code | Formula | Rule | Footnote | Table | ItemList | Quote


@dataclass
class Document:
    """A message's blocks, and the addresses its reference links use."""

    blocks: list[Block]
    references: dict[str, str] = field(default_factory=dict)


def split_cells(line: str) -> list[str]:
    """A table row's cells; a pipe that is escaped or inside code does not divide."""
    cells, cell, in_code, at = [], "", False, 0
    line = line.strip()
    line = line[1:] if line.startswith("|") else line
    while at < len(line):
        character = line[at]
        if character == "\\" and line[at + 1 : at + 2] == "|":
            cell, at = cell + "|", at + 2
            continue
        if character == "`":
            in_code = not in_code and "`" in line[at + 1 :]
        if character == "|" and not in_code:
            cells.append(cell.strip())
            cell = ""
        else:
            cell += character
        at += 1
    if cell.strip():
        cells.append(cell.strip())
    return cells[:_MAX_COLUMNS]


class _Parser:
    """Reads one container's lines (the message, a list entry or a quote) into blocks."""

    def __init__(self, lines: list[str], references: dict[str, str], depth: int = 0) -> None:
        self.lines = lines
        self.references = references
        self.depth = depth
        self.at = 0
        self.paragraph: list[str] = []
        self.blocks: list[Block] = []

    def parse(self) -> list[Block]:
        while self.at < len(self.lines):
            line = self.lines[self.at]
            if not line.strip():
                self._end_paragraph()
                self.at += 1
            elif not (self._fence(line) or self._formula(line) or self._short(line) or self._table(line)
                      or self._container(line) or self._indented(line)):
                self.paragraph.append(line.lstrip())
                self.at += 1
        self._end_paragraph()
        return self.blocks

    def _end_paragraph(self) -> None:
        if self.paragraph:
            self.blocks.append(Paragraph("\n".join(self.paragraph).rstrip()))
            self.paragraph = []

    def _add(self, block: Block, lines: int = 1) -> bool:
        self._end_paragraph()
        self.blocks.append(block)
        self.at += lines
        return True

    def _fence(self, line: str) -> bool:
        opening = _FENCE.match(line)
        if opening is None:
            return False
        indent, fence = len(opening.group(1)), opening.group(2)
        end = self.at + 1
        while end < len(self.lines):
            closing = self.lines[end].strip()
            if len(closing) >= len(fence) and not closing.strip(fence[0]):
                break
            end += 1
        body = [_outdented(one, indent) for one in self.lines[self.at + 1 : end]]
        language = (opening.group(3).split() or [""])[0].strip("{}.")
        return self._add(Code(language, "\n".join(body).rstrip()), end + 1 - self.at)

    def _formula(self, line: str) -> bool:
        """A formula on lines of its own; ``$$`` among other words belongs to the paragraph."""
        text = line.strip()
        if not text.startswith("$$"):
            return False
        if len(text) > 4 and text.endswith("$$") and "$$" not in text[2:-2]:
            return self._add(Formula(text[2:-2].strip()))
        if "$$" in text[2:]:
            return False
        for end in range(self.at + 1, len(self.lines)):
            closing = self.lines[end].rstrip()
            if closing.endswith("$$"):
                body = [text[2:], *self.lines[self.at + 1 : end], closing[:-2]]
                return self._add(Formula("\n".join(body).strip()), end + 1 - self.at)
            if "$$" in closing:
                break
        return False

    def _short(self, line: str) -> bool:
        """The blocks that are one line, or the line under a paragraph that makes it a heading."""
        underline = _UNDERLINE.match(line)
        if underline is not None and self.paragraph:
            text = " ".join(self.paragraph)
            self.paragraph = []
            return self._add(Heading(1 if underline.group(1)[0] == "=" else 2, text))
        if _RULE.match(line):
            return self._add(Rule())
        heading = _HEADING.match(line)
        if heading is not None:
            return self._add(Heading(len(heading.group(1)), heading.group(2) or "")) if heading.group(2) else self._skip()
        footnote = _FOOTNOTE.match(line)
        if footnote is not None:
            return self._add(Footnote(*footnote.groups()))
        reference = None if self.paragraph else _REFERENCE.match(line)
        if reference is not None and len(self.references) < _MAX_REFERENCES:
            self.references.setdefault(" ".join(reference.group(1).lower().split()), reference.group(2))
            return self._skip()
        return False

    def _skip(self) -> bool:
        self.at += 1
        return True

    def _table(self, line: str) -> bool:
        if "|" not in line or self.at + 1 >= len(self.lines):
            return False
        separator = self.lines[self.at + 1]
        if "-" not in separator or not _SEPARATOR.match(separator):
            return False
        header, rules = split_cells(line), split_cells(separator)
        if len(rules) != len(header):
            return False
        end = self.at + 2
        while end < len(self.lines) and self.lines[end].strip() and "|" in self.lines[end]:
            end += 1
        rows = [(split_cells(one) + [""] * len(header))[: len(header)] for one in self.lines[self.at + 2 : end]]
        right = frozenset(at for at, rule in enumerate(rules) if rule.endswith(":") and not rule.startswith(":"))
        return self._add(Table(header, rows, right), end - self.at)

    def _container(self, line: str) -> bool:
        if self.depth >= _MAX_DEPTH:
            return False
        if _QUOTE.match(line):
            inner = []
            while self.at < len(self.lines) and _QUOTE.match(self.lines[self.at]):
                inner.append(_QUOTE.sub("", self.lines[self.at], count=1))
                self.at += 1
            return self._add(Quote(self._inside(inner)), 0)
        item = _ITEM.match(line)
        # "2026. ..." in the middle of a sentence does not start a list; only 1 interrupts a paragraph.
        if item is None or (self.paragraph and item.group(2)[0].isdigit() and item.group(2)[:-1] != "1"):
            return False
        return self._add(self._list(item), 0)

    def _inside(self, lines: list[str]) -> list[Block]:
        return _Parser(lines, self.references, self.depth + 1).parse()

    def _list(self, first: re.Match[str]) -> ItemList:
        """The entries from here on that are of this list: same kind of mark, about the same place."""
        numbered, indent = first.group(2)[0].isdigit(), len(first.group(1))
        items: list[Item] = []
        loose = False
        blank = False
        while self.at < len(self.lines):
            mark = _ITEM.match(self.lines[self.at])
            if (mark is None or mark.group(2)[0].isdigit() != numbered or len(mark.group(1)) > indent + 3
                    or _RULE.match(self.lines[self.at])):
                break
            loose = loose or blank
            lines, blank = self._item_lines(mark)
            task = _TASK.match(lines[0])
            if task is not None:
                lines[0] = lines[0][task.end() :]
            items.append(Item(self._inside(lines), None if task is None else task.group(1) != " "))
        return ItemList(items, int(first.group(2)[:-1]) if numbered else None, loose)

    def _item_lines(self, mark: re.Match[str]) -> tuple[list[str], bool]:
        """One entry's lines, without its indent, and whether an empty line follows it."""
        own = len(mark.group(1))
        lines = [self.lines[self.at][mark.end() :]]
        # What belongs to the entry is indented; models write two to four spaces, whatever the mark's width.
        inner = own + min(len(mark.group(2)) + max(1, len(mark.group(3))), 4)
        self.at += 1
        blank = False
        while self.at < len(self.lines):
            line = self.lines[self.at]
            if not line.strip():
                blank = True
                self.at += 1
                continue
            indent = len(line) - len(line.lstrip())
            if indent <= own and (blank or _starts_block(line)):
                break
            if indent < own + 2 and (_ITEM.match(line) or blank):
                break
            if blank:
                lines.append("")
                blank = False
            lines.append(_outdented(line, inner))
            self.at += 1
        return lines, blank

    def _indented(self, line: str) -> bool:
        """Code by its four spaces, as Markdown had it before fences."""
        if self.paragraph or not line.startswith("    "):
            return False
        end = self.at
        while end < len(self.lines) and (self.lines[end].startswith("    ") or not self.lines[end].strip()):
            end += 1
        return self._add(Code("", "\n".join(_outdented(one, 4) for one in self.lines[self.at : end]).strip("\n")), end - self.at)


def _outdented(line: str, spaces: int) -> str:
    return line[min(spaces, len(line) - len(line.lstrip())) :]


def _starts_block(line: str) -> bool:
    return any(pattern.match(line) for pattern in (_ITEM, _HEADING, _QUOTE, _FENCE, _RULE))


def read_markdown(source: str) -> Document:
    """A message's Markdown as blocks."""
    lines = source.replace("\r\n", "\n").replace("\r", "\n").expandtabs(4).split("\n")
    references: dict[str, str] = {}
    return Document(_Parser(lines, references).parse(), references)


def diagrams_in(blocks: list[Block]) -> Iterator[Code]:
    """Every Mermaid block, in reading order, those inside lists and quotes too."""
    for block in blocks:
        if isinstance(block, Code) and block.diagram and block.text.strip():
            yield block
        elif isinstance(block, Quote):
            yield from diagrams_in(block.blocks)
        elif isinstance(block, ItemList):
            for item in block.items:
                yield from diagrams_in(item.blocks)


__all__ = [
    "Block", "Code", "Document", "Footnote", "Formula", "Heading", "Item", "ItemList", "Paragraph", "Quote", "Rule",
    "Table", "diagrams_in", "read_markdown", "split_cells",
]
