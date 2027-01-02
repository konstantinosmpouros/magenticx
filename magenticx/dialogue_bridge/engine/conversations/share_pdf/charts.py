"""The charts of an answer, drawn as shapes: every kind the chart tool has, with its axes, labels and legend.

They look like the chat's (the same order of colours, rounded bars, smooth
lines, a total in the ring's middle) with one difference: paper has no tooltip,
so a ring's legend says each part's value and share, every series is named,
and a colour that comes round again is a lighter shade of itself.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from math import cos, pi, sin

from engine.conversations.share_pdf.canvas import INK, INK_FAINT, INK_SOFT, RULE, WHITE, Color, Page, Path, Point
from engine.conversations.share_pdf.chart_data import Chart, MarkKind, Scale, Series, scale_for, stacked_ends
from engine.conversations.share_pdf.fonts import FontStyle
from engine.conversations.share_pdf.inline import Span
from engine.conversations.share_pdf.typeset import Line, Look, Typesetter
from engine.conversations.share_pdf.words import Words

#: The interface's light theme, ``--chart-1`` to ``--chart-5``, with the third last: on paper, where
#: no pointer names a line, it is too near the first to stand beside it.
_COLORS: tuple[Color, ...] = ((138, 70, 246), (16, 120, 198), (46, 138, 103), (221, 128, 14), (130, 78, 203))
_TRACK: Color = (240, 240, 243)
_AXIS: Color = (176, 176, 184)

_LABEL = Look(size=10.6, leading=13.5, color=INK_SOFT)
_VALUE = Look(size=10, leading=12, color=INK_SOFT)
_LEGEND = Look(size=11.4, leading=18, color=INK)
_PLOT_HEIGHT = 216.0
_ROUND_HEIGHT = 226.0
#: A bar chart lying down grows with its bars, up to this.
_MOST_HEIGHT = 760.0


def series_color(number: int) -> Color:
    """The colour of a series or a slice by its place; the second time round half way to white."""
    color = _COLORS[number % len(_COLORS)]
    for _ in range(min(number // len(_COLORS), 2)):
        color = tuple(round(part + (255 - part) * 0.45) for part in color)
    return color


@dataclass(frozen=True)
class _Area:
    """The plot's box, between its axes."""

    left: float
    top: float
    right: float
    bottom: float

    @property
    def width(self) -> float:
        return self.right - self.left

    @property
    def height(self) -> float:
        return self.bottom - self.top


@dataclass
class _Key:
    """One entry of the legend."""

    label: str
    color: Color
    kind: MarkKind = "bar"


@dataclass
class ChartDrawing:
    """One chart at a given width. ``height`` is known before it is drawn."""

    chart: Chart
    width: float
    setter: Typesetter
    words: Words
    height: float = field(init=False)
    _legend: list[list[tuple[float, _Key, Line]]] = field(init=False)
    _plot: float = field(init=False)
    _names: _Names | None = field(init=False, default=None)

    def __post_init__(self) -> None:
        self._legend = self._legend_rows()
        chart = self.chart
        if chart.type in ("pie", "radial", "radar"):
            self._plot = _ROUND_HEIGHT
        elif chart.horizontal:
            bars = len(chart.names) * (1 if chart.stacked else len(chart.series))
            self._plot = min(_MOST_HEIGHT, max(150.0, bars * 17 + len(chart.names) * 11)) + 20
        else:
            if chart.type != "scatter":
                self._names = _Names(chart.names, self._area(0, 0, 0).width / len(chart.names), self.setter)
            self._plot = _PLOT_HEIGHT + (self._names.height if self._names else 32)
        self.height = self._plot + 10 + len(self._legend) * _LEGEND.leading

    def draw(self, page: Page, x: float, y: float) -> None:
        match self.chart.type:
            case "pie":
                self._ring(page, x, y)
            case "radial":
                self._radial(page, x, y)
            case "radar":
                self._radar(page, x, y)
            case "scatter":
                self._scatter(page, x, y)
            case _ if self.chart.horizontal:
                self._lying_bars(page, x, y)
            case _:
                self._upright(page, x, y)
        self._draw_legend(page, x, y + self._plot + 10)

    # ---------------------------------------------------------------- words
    def _say(self, value: float) -> str:
        """A number as an axis or a label says it; millions and more in short."""
        for size, mark in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
            if abs(value) >= size * 10 or (abs(value) >= size and value % (size / 10) == 0):
                return f"{self.words.number(round(value / size, 2))}{mark}"
        return self.words.number(value) if abs(value) >= 0.01 or value == 0 else f"{value:.2g}"

    def _wide(self, text: str, look: Look = _LABEL) -> float:
        return self.setter.fonts.width(text, look.size, FontStyle(bold=look.bold))

    def _write(self, page: Page, text: str, x: float, baseline: float, align: float = 0.0, look: Look = _LABEL) -> None:
        """Write with ``align`` of the text's width left of ``x``: 0 starts there, 0.5 is centred, 1 ends there."""
        page.text(x - self._wide(text, look) * align, baseline, text, look.size, FontStyle(bold=look.bold), look.color)

    # ---------------------------------------------------------------- legend
    def _legend_rows(self) -> list[list[tuple[float, _Key, Line]]]:
        """The legend's entries in centred rows, each with its place from the left."""
        chart = self.chart
        if chart.type in ("pie", "radial"):
            values = [value or 0.0 for value in chart.series[0].values]
            total = sum(abs(value) for value in values)
            share = chart.type == "pie" and total > 0
            keys = [
                _Key(f"{name}\u00a0 {self._say(value)}" + (f" ({self.words.number(round(abs(value) * 100 / total, 1))}%)" if share else ""),
                     series_color(number))
                for number, (name, value) in enumerate(zip(chart.names, values, strict=True))
            ]
        else:
            keys = [_Key(one.label, series_color(number), one.kind) for number, one in enumerate(chart.series)]
        rows: list[list[tuple[float, _Key, Line]]] = [[]]
        at = 0.0
        for key in keys:
            line = self.setter.one_line(key.label, _LEGEND, self.width - 20)
            if rows[-1] and at + 15 + line.width > self.width:
                rows.append([])
                at = 0.0
            rows[-1].append((at, key, line))
            at += 15 + line.width + 20
        centred = []
        for row in rows:
            used = row[-1][0] + 15 + row[-1][2].width
            centred.append([(place + (self.width - used) / 2, key, line) for place, key, line in row])
        return centred

    def _draw_legend(self, page: Page, x: float, y: float) -> None:
        for number, row in enumerate(self._legend):
            baseline = y + number * _LEGEND.leading + 12.5
            for place, key, line in row:
                if key.kind == "line" and self.chart.type in ("line", "composed"):
                    page.stroke(Path().move(x + place, baseline - 4).line(x + place + 10, baseline - 4), key.color, 2.4, round_ends=True)
                else:
                    page.fill(Path().rectangle(x + place, baseline - 8.6, 9.5, 9.5, 2.5), key.color)
                line.draw(page, x + place + 15, baseline)

    # ---------------------------------------------------------------- upright charts
    def _axis_scale(self, *, right: bool) -> Scale | None:
        """The value axis of one side, or ``None`` when nothing is measured on it."""
        on_it = [one for one in self.chart.series if one.right == right]
        if not on_it:
            return None
        values = [value for one in on_it for value in one.values if value is not None]
        for kind in ("bar", "area"):
            if self.chart.stacked:
                parts = stacked_ends([one for one in on_it if one.kind == kind])
                values += [end for part in parts for ends in part if ends for end in ends]
        return scale_for(values)

    def _area(self, x: float, y: float, height: float) -> _Area:
        """The plot's box after its value axes took the room their labels need."""
        sides = []
        for right in (False, True):
            scale = self._axis_scale(right=right)
            sides.append(max(self._wide(self._say(tick)) for tick in scale.ticks()) + 10 if scale else 4.0)
        return _Area(x + sides[0], y + 14, x + self.width - sides[1], y + height)

    def _upright(self, page: Page, x: float, y: float) -> None:
        """Bars, lines and areas over named points, each side with its own axis."""
        chart, names = self.chart, self._names
        area = self._area(x, y, _PLOT_HEIGHT)
        scales = {right: self._axis_scale(right=right) for right in (False, True)}
        main = scales[False] or scales[True]
        self._grid(page, area, main)
        for right, scale in scales.items():
            for tick in scale.ticks() if scale else ():
                place = area.bottom - scale.share(tick) * area.height
                self._write(page, self._say(tick), area.right + 8 if right else area.left - 8, place + 3.6, 0 if right else 1)
        slot = area.width / len(chart.names)
        labels: list[Callable[[], None]] = []
        for kind in ("area", "bar", "line"):
            for right, scale in scales.items():
                drawn = [(number, one) for number, one in enumerate(chart.series) if one.kind == kind and one.right == right]
                if drawn and scale:
                    draw = self._bars if kind == "bar" else self._curves
                    draw(page, area, slot, scale, drawn, labels)
        base = area.bottom - main.share(0) * area.height
        page.rule(area.left, base - 0.5, area.width, _AXIS)
        for label in labels:
            label()
        if names:
            names.draw(page, area.left, area.bottom + 6)

    def _grid(self, page: Page, area: _Area, scale: Scale) -> None:
        for tick in scale.ticks():
            place = area.bottom - scale.share(tick) * area.height
            page.stroke(Path().move(area.left, place).line(area.right, place), RULE, 1, dash="3 3")

    def _ends(self, drawn: list[tuple[int, Series]]) -> list[list[tuple[float, float] | None]]:
        """Each mark's two ends on the value axis: from zero, or on the one before it."""
        if self.chart.stacked:
            return stacked_ends([one for _, one in drawn])
        return [[None if value is None else (0.0, value) for value in one.values] for _, one in drawn]

    def _bars(self, page: Page, area: _Area, slot: float, scale: Scale, drawn: list[tuple[int, Series]],
              labels: list[Callable[[], None]]) -> None:
        # Bars of the two axes stand side by side, never in front of each other.
        columns = [number for number, one in enumerate(self.chart.series) if one.kind == "bar"]
        together = 1 if self.chart.stacked else len(columns)
        gap = min(3.0, slot * 0.04)
        wide = min(46.0, slot * 0.76 / together - gap)
        ends = self._ends(drawn)
        last = _last_parts(ends)
        for place, (number, _) in enumerate(drawn):
            column = 0 if self.chart.stacked else columns.index(number)
            for point, part in enumerate(ends[place]):
                if part is None or part[0] == part[1]:
                    continue
                left = area.left + slot * (point + 0.5) + (column - together / 2) * (wide + gap) + gap / 2
                one, two = (area.bottom - scale.share(value) * area.height for value in part)
                top, tall = min(one, two), abs(one - two)
                corner = min(4.0, wide / 2, tall) if not self.chart.stacked or last[point][part[1] >= 0] == place else 0.0
                radii = (corner, corner, 0, 0) if part[1] >= part[0] else (0, 0, corner, corner)
                page.fill(Path().rectangle(left, top, max(wide, 0.6), tall, radii), series_color(number))
                if self.chart.show_values:
                    self._bar_label(page, labels, part, left + wide / 2, top, tall, slot / together if not self.chart.stacked else wide)

    def _bar_label(self, page: Page, labels: list[Callable[[], None]], part: tuple[float, float], middle: float, top: float,
                   tall: float, room: float) -> None:
        text = self._say(part[1] - part[0])
        if self._wide(text, _VALUE) > room + 6:
            return
        if not self.chart.stacked:
            baseline = top - 4 if part[1] >= 0 else top + tall + 11
            labels.append(lambda: self._write(page, text, middle, baseline, 0.5, _VALUE))
        elif tall >= 15:
            labels.append(lambda: self._write(page, text, middle, top + tall / 2 + 3.6, 0.5, Look(size=10, color=WHITE, bold=True)))

    def _curves(self, page: Page, area: _Area, slot: float, scale: Scale, drawn: list[tuple[int, Series]],
                labels: list[Callable[[], None]]) -> None:
        """Lines and areas through the middle of each point's slot; a missing value is a gap."""
        ends = self._ends(drawn) if drawn[0][1].kind == "area" else [
            [None if value is None else (0.0, value) for value in one.values] for _, one in drawn
        ]
        for (number, one), parts in zip(drawn, ends, strict=True):
            color = series_color(number)
            for run in _runs(parts):
                tops = [(area.left + slot * (point + 0.5), area.bottom - scale.share(part[1]) * area.height) for point, part in run]
                if one.kind == "area" and len(run) > 1:
                    floor = [(at[0], area.bottom - scale.share(part[0]) * area.height) for at, (_, part) in zip(tops, run, strict=True)]
                    shape = _smooth(Path().move(*tops[0]), tops)
                    shape.line(*floor[-1])
                    page.fill(_smooth(shape, floor[::-1]).close(), color, 0.18)
                if len(run) > 1:
                    page.stroke(_smooth(Path().move(*tops[0]), tops), color, 2, round_ends=True)
                # Few enough points are marked, so the reader sees which values are real.
                if len(run) == 1 or len(parts) <= 16:
                    for at in tops:
                        page.fill(Path().circle(*at, 2.9), WHITE)
                        page.fill(Path().circle(*at, 2.2), color)
                if self.chart.show_values and len(parts) <= 24:
                    for at, (_, part) in zip(tops, run, strict=True):
                        text = self._say(part[1] - part[0])
                        labels.append(lambda at=at, text=text: self._write(page, text, at[0], at[1] - 7, 0.5, _VALUE))

    # ---------------------------------------------------------------- bars lying down
    def _lying_bars(self, page: Page, x: float, y: float) -> None:
        chart = self.chart
        scale = self._axis_scale(right=False)
        room = min(190.0, max(self._wide(name) for name in chart.names) + 4)
        end = self._wide(self._say(scale.ticks()[-1])) / 2 + (18 if chart.show_values and not chart.stacked else 4)
        area = _Area(x + room + 8, y + 4, x + self.width - end, y + self._plot - 20)
        slot = area.height / len(chart.names)
        for tick in scale.ticks():
            place = area.left + scale.share(tick) * area.width
            page.stroke(Path().move(place, area.top).line(place, area.bottom), RULE, 1, dash="3 3")
            self._write(page, self._say(tick), place, area.bottom + 15, 0.5)
        drawn = list(enumerate(chart.series))
        together = 1 if chart.stacked else len(drawn)
        gap = min(3.0, slot * 0.06)
        thick = min(24.0, slot * 0.76 / together - gap)
        ends = self._ends(drawn)
        last = _last_parts(ends)
        for number, parts in enumerate(ends):
            column = 0 if chart.stacked else number
            for point, part in enumerate(parts):
                if part is None or part[0] == part[1]:
                    continue
                top = area.top + slot * (point + 0.5) + (column - together / 2) * (thick + gap) + gap / 2
                one, two = (area.left + scale.share(value) * area.width for value in part)
                left, long = min(one, two), abs(one - two)
                corner = min(4.0, thick / 2, long) if not chart.stacked or last[point][part[1] >= 0] == number else 0.0
                radii = (0, corner, corner, 0) if part[1] >= part[0] else (corner, 0, 0, corner)
                page.fill(Path().rectangle(left, top, long, max(thick, 0.6), radii), series_color(number))
                text = self._say(part[1] - part[0])
                if not chart.show_values or thick < 9:
                    continue
                if not chart.stacked:
                    self._write(page, text, two + (5 if part[1] >= 0 else -5), top + thick / 2 + 3.6, 0 if part[1] >= 0 else 1, _VALUE)
                elif self._wide(text, _VALUE) + 8 < long:
                    self._write(page, text, left + long / 2, top + thick / 2 + 3.6, 0.5, Look(size=10, color=WHITE, bold=True))
        page.rule(area.left + scale.share(0) * area.width - 0.5, area.top, 1, _AXIS, area.height)
        every = max(1, round(12.5 / slot + 0.49))
        for point in range(0, len(chart.names), every):
            lines = self.setter.lines([Span(chart.names[point])], _LABEL, room)[: 2 if slot >= 28 else 1]
            if len(lines) == 1 or slot < 28:
                lines = [self.setter.one_line(chart.names[point], _LABEL, room)]
            first = area.top + slot * (point + 0.5) + 3.6 - (len(lines) - 1) * _LABEL.leading / 2
            for number, line in enumerate(lines):
                line.draw(page, area.left - 8 - line.width, first + number * _LABEL.leading)

    # ---------------------------------------------------------------- scatter
    def _scatter(self, page: Page, x: float, y: float) -> None:
        chart = self.chart
        down = scale_for([value for one in chart.series for value in one.values if value is not None], from_zero=False)
        across = scale_for(chart.places, from_zero=False, ticks=7)
        left = max(self._wide(self._say(tick)) for tick in down.ticks()) + 10
        area = _Area(x + left, y + 14, x + self.width - self._wide(self._say(across.high)) / 2 - 2, y + _PLOT_HEIGHT)
        self._grid(page, area, down)
        for tick in down.ticks():
            self._write(page, self._say(tick), area.left - 8, area.bottom - down.share(tick) * area.height + 3.6, 1)
        for tick in across.ticks():
            self._write(page, self._say(tick), area.left + across.share(tick) * area.width, area.bottom + 15, 0.5)
        page.rule(area.left, area.bottom - 0.5, area.width, _AXIS)
        self._write(page, chart.x_name, area.left + area.width / 2, area.bottom + 30, 0.5, Look(size=10.6, color=INK_FAINT))
        for number, one in enumerate(chart.series):
            for place, value in zip(chart.places, one.values, strict=True):
                if value is not None:
                    at = area.left + across.share(place) * area.width, area.bottom - down.share(value) * area.height
                    page.fill(Path().circle(*at, 4), series_color(number), 0.82)

    # ---------------------------------------------------------------- round charts
    def _ring(self, page: Page, x: float, y: float) -> None:
        """A ring with the total in its middle; its slices start at the top and go round like a clock."""
        values = [max(value or 0.0, 0.0) for value in self.chart.series[0].values]
        total = sum(values)
        middle, center, outer = x + self.width / 2, y + _ROUND_HEIGHT / 2, _ROUND_HEIGHT / 2 - 8
        if total <= 0:
            page.fill(Path().ring(middle, center, outer * 0.56, outer, 0, 2 * pi), _TRACK)
            return
        at = 0.0
        for number, value in enumerate(values):
            turn = 2 * pi * value / total
            if turn > 0:
                page.fill(Path().ring(middle, center, outer * 0.56, outer, at, at + turn), series_color(number))
            at += turn
        if sum(value > 0 for value in values) > 1:
            at = 0.0
            for value in values:
                edge = Path().move(middle + outer * 0.55 * sin(at), center - outer * 0.55 * cos(at))
                page.stroke(edge.line(middle + outer * 1.01 * sin(at), center - outer * 1.01 * cos(at)), WHITE, 1.6)
                at += 2 * pi * value / total
        self._write(page, self._say(total), middle, center + 7, 0.5, Look(size=20, bold=True))

    def _radial(self, page: Page, x: float, y: float) -> None:
        """Bars bent round one middle; the longest goes three quarters of the way."""
        values = [max(value or 0.0, 0.0) for value in self.chart.series[0].values]
        most = max(values) or 1.0
        middle, center, outer = x + self.width / 2, y + _ROUND_HEIGHT / 2, _ROUND_HEIGHT / 2 - 6
        step = outer * 0.75 / len(values)
        thick = min(16.0, step * 0.72)
        for number, value in enumerate(values):
            radius = outer * 0.25 + step * (number + 0.5)
            track = Path().arc(middle, center, radius, 0, 1.5 * pi)
            page.stroke(track, _TRACK, thick, round_ends=True)
            if value:
                page.stroke(Path().arc(middle, center, radius, 0, max(0.001, 1.5 * pi * value / most)), series_color(number), thick, round_ends=True)

    def _radar(self, page: Page, x: float, y: float) -> None:
        chart, points = self.chart, len(self.chart.names)
        middle, center, outer = x + self.width / 2, y + _ROUND_HEIGHT / 2 + 2, _ROUND_HEIGHT / 2 - 24
        scale = scale_for([value for one in chart.series for value in one.values if value is not None], ticks=4)

        def at(point: int, share: float) -> Point:
            angle = 2 * pi * point / points
            return middle + outer * share * sin(angle), center - outer * share * cos(angle)

        for tick in scale.ticks()[1:]:
            page.stroke(Path().polyline([at(point, scale.share(tick)) for point in range(points)]).close(), RULE)
        for point, name in enumerate(chart.names):
            page.stroke(Path().move(middle, center).line(*at(point, 1)), RULE)
            place = at(point, 1 + 9 / outer)
            side = sin(2 * pi * point / points)
            line = self.setter.one_line(name, _LABEL, self.width / 2 - outer - 14 if abs(side) > 0.1 else self.width * 0.6)
            shift = 0.5 if abs(side) < 0.1 else 0.0 if side > 0 else 1.0
            line.draw(page, place[0] - line.width * shift, place[1] + 3.6 - 3.5 * cos(2 * pi * point / points))
        for number, one in enumerate(chart.series):
            corners = [at(point, scale.share(value or 0.0)) for point, value in enumerate(one.values)]
            page.fill(Path().polyline(corners).close(), series_color(number), 0.2)
            page.stroke(Path().polyline(corners).close(), series_color(number), 2, round_ends=True)
        for tick in scale.ticks()[1:]:
            self._write(page, self._say(tick), middle + 4, center - outer * scale.share(tick) + 10, 0, Look(size=8.6, color=INK_SOFT))


class _Names:
    """The names under an upright chart: level on one or two lines, or slanted when they would touch."""

    def __init__(self, names: list[str], slot: float, setter: Typesetter) -> None:
        self.slot = slot
        self.setter = setter
        room = slot - 7
        self.level = [setter.lines([Span(name)], _LABEL, max(room, 1)) for name in names]
        fits = all(len(lines) <= 2 and all(line.width <= room for line in lines) for lines in self.level) and not any(
            " " not in name and len(lines) > 1 for name, lines in zip(names, self.level, strict=True)
        )
        self.slanted = [] if fits else [setter.one_line(name, _LABEL, 104) for name in names]
        self.every = max(1, round(17.0 / slot + 0.49)) if self.slanted else 1
        if self.slanted:
            self.height = max(line.width for line in self.slanted) * sin(0.7) + 16
        else:
            self.height = max(len(lines) for lines in self.level) * _LABEL.leading + 6

    def draw(self, page: Page, x: float, y: float) -> None:
        for point in range(0, len(self.level), self.every):
            middle = x + self.slot * (point + 0.5)
            if self.slanted:
                line = self.slanted[point]
                page.turned_text(middle + 4 - line.width * cos(0.7), y + 8 + line.width * sin(0.7), line.text, _LABEL.size, 0.7, _LABEL.color)
                continue
            for number, line in enumerate(self.level[point]):
                line.draw(page, middle - line.width / 2, y + 10 + number * _LABEL.leading)


def _last_parts(ends: list[list[tuple[float, float] | None]]) -> list[dict[bool, int]]:
    """For each point, which series ends its stack over zero (``True``) and under it: only that one is rounded."""
    last: list[dict[bool, int]] = [{} for _ in ends[0]]
    for number, parts in enumerate(ends):
        for point, part in enumerate(parts):
            if part is not None and part[0] != part[1]:
                last[point][part[1] >= 0] = number
    return last


def _runs(parts: list[tuple[float, float] | None]) -> list[list[tuple[int, tuple[float, float]]]]:
    """The unbroken stretches of a series, each point with its number."""
    runs: list[list[tuple[int, tuple[float, float]]]] = [[]]
    for point, part in enumerate(parts):
        if part is None:
            runs.append([])
        else:
            runs[-1].append((point, part))
    return [run for run in runs if run]


def _smooth(path: Path, points: list[Point]) -> Path:
    """On through the points with a curve that never goes over or under them (d3's ``curveMonotoneX``, the chat's)."""
    if len(points) < 2:
        return path
    gaps = [(two[0] - one[0], two[1] - one[1]) for one, two in zip(points, points[1:])]
    slopes = [down / across for across, down in gaps]
    tangents = [slopes[0]]
    for (before, _), (after, _), one, two in zip(gaps, gaps[1:], slopes, slopes[1:]):
        weighted = (one * after + two * before) / (before + after)
        tangents.append(0.0 if one * two <= 0 else min(abs(one), abs(two), 0.5 * abs(weighted)) * 2 * (1 if one > 0 else -1))
    tangents.append(slopes[-1])
    for number, (one, two) in enumerate(zip(points, points[1:])):
        third = (two[0] - one[0]) / 3
        path.curve((one[0] + third, one[1] + tangents[number] * third), (two[0] - third, two[1] - tangents[number + 1] * third), two)
    return path


__all__ = ["ChartDrawing", "series_color"]
