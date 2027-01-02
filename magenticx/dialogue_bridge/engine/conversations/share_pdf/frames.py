"""The column a block is set in, and the rows every kind of block is made from."""
from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace

from engine.conversations.share_pdf.canvas import Page
from engine.conversations.share_pdf.flow import MARGIN, WIDTH, Panel, Row
from engine.conversations.share_pdf.typeset import Line, Look

#: The middle of a line's small letters sits this much of its size over the baseline.
_MIDDLE = 0.36


@dataclass(frozen=True)
class Frame:
    """Where a block goes: its left edge, its width and the panels it lies on."""

    x: float = MARGIN
    width: float = WIDTH
    panels: tuple[Panel, ...] = ()
    look: Look = Look()

    def inset(self, left: float, right: float = 0.0) -> Frame:
        return replace(self, x=self.x + left, width=max(40.0, self.width - left - right))

    def on(self, panel: Panel, left: float, right: float = 0.0) -> Frame:
        """The column inside a panel laid on this one."""
        return replace(self.inset(left, right), panels=(*self.panels, panel))


def baseline(top: float, leading: float, size: float) -> float:
    """Where a line of text stands in its strip."""
    return top + leading / 2 + size * _MIDDLE


def line_rows(lines: Sequence[Line], look: Look, frame: Frame, *, keep: bool = False, align: float = 0.0) -> list[Row]:
    """A paragraph's lines as rows, never one line alone at the foot or the top of a page."""
    return [
        _line_row(line, look, frame, align, keep=number == 0 and len(lines) > 1 or number == len(lines) - 2
                  or (keep and number == len(lines) - 1))
        for number, line in enumerate(lines)
    ]


def _line_row(line: Line, look: Look, frame: Frame, align: float, *, keep: bool) -> Row:
    above, below = line.reach()
    stands = baseline(0, look.leading, look.size)
    # A formula taller than its line pushes the lines over and under it away.
    over = max(0.0, above - stands + 2)
    under = max(0.0, below - (look.leading - stands) + 2)

    def draw(page: Page, top: float) -> None:
        line.draw(page, frame.x + (frame.width - line.width) * align, top + over + stands)

    return Row(look.leading + over + under, draw, keep=keep, panels=frame.panels)


def spaced(rows: list[Row], above: float) -> list[Row]:
    """The rows with their distance from what comes before them."""
    return [replace(rows[0], space=above), *rows[1:]] if rows else rows


def drawn_over(row: Row, draw: Callable[[Page, float], None]) -> Row:
    """The row with something more on it: a list's mark, a code block's language."""

    def both(page: Page, top: float) -> None:
        row.draw(page, top)
        draw(page, top)

    return replace(row, draw=both)


__all__ = ["Frame", "baseline", "drawn_over", "line_rows", "spaced"]
