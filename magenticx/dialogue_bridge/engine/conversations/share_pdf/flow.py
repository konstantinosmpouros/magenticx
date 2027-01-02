"""The document as rows that flow over pages.

Everything drawn becomes rows, top to bottom. A row is never cut; rows that
belong together (a heading and what follows it, the lines at a paragraph's ends)
move to the next page together; a panel that goes on over a page is closed at
the foot of one and opened again on the next, and a table repeats its header.
"""
from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass

from engine.conversations.share_pdf.canvas import Color, Page, Path
from engine.conversations.share_pdf.fonts import FontSet

MARGIN = 76.0
WIDTH = 641.7
#: Where the text of a page starts (under the running head, or at the top of the first) and where it must end.
FIRST_TOP = 60.0
TOP = 118.0
BOTTOM = 1046.0


@dataclass(frozen=True, eq=False)
class Panel:
    """A background shared by neighbouring rows, as tall as they are."""

    x: float
    width: float
    fill: Color | None = None
    outline: Color | None = None
    radius: float = 0.0
    above: float = 0.0
    below: float = 0.0
    #: A thin bar down its left side: a quotation.
    bar: Color | None = None


@dataclass(frozen=True)
class Row:
    """One strip of the document: ``draw`` gets the page and the strip's top.

    ``space`` is kept free over it, except at the top of a page. ``keep`` ties
    it to the next row. ``panels`` are the backgrounds it lies on, outermost
    first. ``header`` is drawn again over it when it opens a page.
    """

    height: float
    draw: Callable[[Page, float], None]
    space: float = 0.0
    keep: bool = False
    panels: tuple[Panel, ...] = ()
    header: tuple[Row, ...] = ()


class PagesFull(Exception):
    """The document reached the most pages it may have."""


@dataclass
class _OpenPanel:
    panel: Panel
    top: float
    #: How much the page had painted when it opened: its background goes under all that came after.
    place: int


class Flow:
    """Lays rows out on pages. ``new_page`` draws what every page after the first begins with."""

    def __init__(self, fonts: FontSet, new_page: Callable[[Page], None], most_pages: int) -> None:
        self.fonts = fonts
        self.pages: list[Page] = [Page(fonts)]
        self.most_pages: int | None = most_pages
        self._new_page = new_page
        #: How far down the current page the document has got.
        self.y = FIRST_TOP
        self._at_top = True
        self._open: list[_OpenPanel] = []

    @property
    def page(self) -> Page:
        return self.pages[-1]

    def add(self, rows: Iterable[Row]) -> None:
        """Place the rows; those tied together are placed as one."""
        group: list[Row] = []
        for row in rows:
            group.append(row)
            # A chain this long would not fit a page anyway.
            if not row.keep or len(group) > 60:
                self._place(group)
                group = []
        if group:
            self._place(group)

    def close(self) -> None:
        """End the panels still open."""
        self._match_panels(())

    def break_page(self) -> None:
        """Go on at the top of a new page."""
        if self.most_pages is not None and len(self.pages) >= self.most_pages:
            raise PagesFull
        going_on = [one.panel for one in self._open]
        self._match_panels(())
        self.pages.append(Page(self.fonts))
        self._new_page(self.page)
        self.y, self._at_top = TOP, True
        self._match_panels(tuple(going_on))

    def _place(self, group: list[Row]) -> None:
        needed = self._needed(group)
        if not self._at_top and self.y + needed > BOTTOM and needed <= BOTTOM - TOP:
            self._break_before(group[0])
        for row in group:
            if not self._at_top and self.y + self._needed([row]) > BOTTOM:
                self._break_before(row)
            self._draw(row)

    def _break_before(self, row: Row) -> None:
        # A panel that ends with the last row does not go on over the page.
        self._close_to(row.panels)
        self.break_page()
        for header in row.header:
            self._draw(header)

    def _needed(self, group: list[Row]) -> float:
        """The height the rows take from here, with the edges of the panels they open and close."""
        height, on = 0.0, tuple(one.panel for one in self._open)
        for row in group:
            height += sum(panel.below for panel in on if panel not in row.panels)
            height += sum(panel.above for panel in row.panels if panel not in on)
            height += row.space + row.height
            on = row.panels
        return height + sum(panel.below for panel in on)

    def _draw(self, row: Row) -> None:
        self._close_to(row.panels)
        if not self._at_top:
            self.y += row.space
        self._match_panels(row.panels)
        row.draw(self.page, self.y)
        self.y += row.height
        self._at_top = False

    def _close_to(self, panels: tuple[Panel, ...]) -> None:
        """Close the panels the next row is not on."""
        kept = 0
        while kept < len(self._open) and kept < len(panels) and self._open[kept].panel is panels[kept]:
            kept += 1
        while len(self._open) > kept:
            one = self._open.pop()
            self.y += one.panel.below
            self._paint(one)
            self._at_top = False

    def _match_panels(self, panels: tuple[Panel, ...]) -> None:
        self._close_to(panels)
        for panel in panels[len(self._open) :]:
            self._open.append(_OpenPanel(panel, self.y, len(self.page.steps)))
            self.y += panel.above

    def _paint(self, one: _OpenPanel) -> None:
        """Put a closed panel's background under what was drawn on it."""
        panel, height = one.panel, self.y - one.top
        under = Page(self.fonts)
        under.box(panel.x, one.top, panel.width, height, fill=panel.fill, outline=panel.outline, radii=panel.radius)
        if panel.bar is not None:
            under.fill(Path().rectangle(panel.x, one.top, 3, height, 1.5), panel.bar)
        self.page.steps[one.place : one.place] = under.steps


__all__ = ["BOTTOM", "FIRST_TOP", "MARGIN", "TOP", "WIDTH", "Flow", "PagesFull", "Panel", "Row"]
