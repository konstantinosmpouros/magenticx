"""Markdown tables: columns as wide as their words need, wrapped cells, numbers to the right.

A row is never divided between pages (unless it alone is taller than most of
one), and the header is repeated on every page the table goes on to.
"""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import replace

from engine.conversations.share_pdf.canvas import INK, INK_SOFT, RULE, Page
from engine.conversations.share_pdf.flow import Row
from engine.conversations.share_pdf.frames import Frame, baseline
from engine.conversations.share_pdf.inline import Span
from engine.conversations.share_pdf.markdown import Table
from engine.conversations.share_pdf.typeset import Line, Look, Typesetter

_NUMBER = re.compile(
    r"[~≈<>≤≥±]?\s?[-+−–]?\s?[€$£¥]?\s?\d[\d.,\s]*(?:\s?(?:%|‰|€|\$|£|¥|[A-Za-zΑ-ωά-ώμµ°²³/]{1,6}))?(?:\s?\([-+−]?[\d.,]+\s?%?\))?"
)
_EMPTY = ("", "-", "–", "—", "n/a", "N/A")
_GAP = 16.0
_PADDING = 8.0
#: Text sizes tried in turn until every column has room for its longest word.
_SIZES = (13.2, 12.2, 11.2, 10.2, 9.2)
#: How much of a word a narrow column must hold before the text gets smaller instead.
_LONG_WORD = 170.0
#: A row with more lines than this is divided: it could fill a page by itself.
_MOST_LINES = 24
_MEASURED_ROWS = 300

ReadInline = Callable[[str], list[Span]]


class _Layout:
    """One table's columns at a text size."""

    def __init__(self, table: Table, cells: list[list[list[Span]]], setter: Typesetter, width: float, size: float) -> None:
        self.setter = setter
        self.body = Look(size=size, leading=round(size * 1.5, 1))
        self.head = Look(size=min(12.0, size * 0.92), leading=round(size * 1.4, 1), color=INK_SOFT, bold=True)
        columns = range(len(table.header))
        measured = [(row, self.head if number == 0 else self.body) for number, row in enumerate(cells[:_MEASURED_ROWS])]
        self.natural = [max(self._widest(row[at], look, whole=True) for row, look in measured) for at in columns]
        self.least = [min(_LONG_WORD, max(self._widest(row[at], look, whole=False) for row, look in measured)) for at in columns]
        self.room = width - _GAP * (len(table.header) - 1)
        self.fits = sum(self.least) <= self.room
        self.widths = self._shared()

    def _widest(self, spans: list[Span], look: Look, *, whole: bool) -> float:
        """How wide a cell is on one line, or (not ``whole``) its longest word."""
        pieces = [spans] if whole else [[replace(span, text=word)] for span in spans for word in span.text.split()[:200]]
        return max((line.width for piece in pieces for line in self.setter.lines(piece, look, 1e6)), default=0.0)

    def _shared(self) -> list[float]:
        """The room, shared: every column its longest word, then what its text asks for."""
        natural, least = self.natural, self.least
        if sum(natural) <= self.room:
            spare = (self.room - sum(natural)) / max(sum(natural), 1)
            return [width * (1 + spare) for width in natural]
        if not self.fits:
            return [width * self.room / sum(least) for width in least]
        wish = [most - few for most, few in zip(natural, least, strict=True)]
        # Long texts share by the root of their length: one of them must not take all the room.
        weights = [value ** 0.5 for value in wish]
        free = self.room - sum(least)
        widths = list(least)
        for _ in range(4):
            hungry = [at for at, width in enumerate(widths) if natural[at] - width > 0.5]
            total = sum(weights[at] for at in hungry)
            if not hungry or free < 0.5:
                break
            given = [min(free * weights[at] / total, natural[at] - widths[at]) for at in hungry]
            for at, more in zip(hungry, given, strict=True):
                widths[at] += more
            free -= sum(given)
        return widths


def table_rows(table: Table, frame: Frame, setter: Typesetter, read: ReadInline) -> list[Row]:
    """The table as rows: its header, then one for each of its own."""
    cells = [[read(cell) for cell in row] for row in (table.header, *table.rows)]
    layouts = (_Layout(table, cells, setter, frame.width, size) for size in _SIZES)
    layout = next((one for one in layouts if one.fits), None) or _Layout(table, cells, setter, frame.width, _SIZES[-1])
    right = [at in table.right or _is_number_column(table, at) for at in range(len(table.header))]
    header: tuple[Row, ...] = ()
    if any(name.strip() for name in table.header):
        header = tuple(_strips(cells[0], layout.head, layout, right, frame, last=False, head=True))
    rows = [replace(row, keep=True) for row in header]
    for number, row in enumerate(cells[1:], start=1):
        strips = _strips(row, layout.body, layout, right, frame, last=number == len(cells) - 1)
        rows += [replace(strip, header=header) for strip in strips]
    return rows


def _is_number_column(table: Table, column: int) -> bool:
    values = [re.sub(r"[*_`]|\x0f[\d,]*\x0f", "", row[column]).strip() for row in table.rows]
    filled = [value for value in values if value not in _EMPTY]
    return bool(filled) and all(_NUMBER.fullmatch(value) for value in filled)


def _strips(row: list[list[Span]], look: Look, layout: _Layout, right: list[bool], frame: Frame, *, last: bool,
            head: bool = False) -> list[Row]:
    """One table row; several strips when it is too tall to stay whole."""
    lines = [layout.setter.lines(spans, look, width + 0.1) for spans, width in zip(row, layout.widths, strict=True)]
    tallest = max(len(cell) for cell in lines)
    return [
        _strip([cell[at : at + _MOST_LINES] for cell in lines], look, layout.widths, right, frame,
               opens=at == 0, closes=at + _MOST_LINES >= tallest, last=last, head=head)
        for at in range(0, tallest, _MOST_LINES)
    ]


def _strip(cells: list[list[Line]], look: Look, widths: list[float], right: list[bool], frame: Frame, *, opens: bool,
           closes: bool, last: bool, head: bool) -> Row:
    above, below = _PADDING if opens else 0.0, _PADDING if closes else 0.0
    # A formula in a cell makes its line as tall as it needs.
    tallest = max(len(cell) for cell in cells)
    extra = []
    for number in range(tallest):
        reaches = [cell[number].reach() for cell in cells if number < len(cell)]
        stands = baseline(0, look.leading, look.size)
        extra.append((max(0.0, max(up for up, _ in reaches) - stands + 1),
                      max(0.0, max(down for _, down in reaches) - (look.leading - stands) + 1)))
    height = above + below + tallest * look.leading + sum(up + down for up, down in extra)

    def draw(page: Page, top: float) -> None:
        x = frame.x
        for cell, width, to_right in zip(cells, widths, right, strict=True):
            y = top + above
            for line, (up, down) in zip(cell, extra):
                line.draw(page, x + (width - line.width if to_right else 0), baseline(y + up, look.leading, look.size))
                y += look.leading + up + down
            x += width + _GAP
        if closes and head:
            page.rule(frame.x, top + height - 1.3, frame.width, INK, 1.3)
        elif closes and not last:
            page.rule(frame.x, top + height - 1, frame.width, RULE)

    return Row(height, draw, panels=frame.panels)


__all__ = ["table_rows"]
