"""A chart as its run stored it (``RENDER_CHART``), checked again, and the scales its marks are placed on.

The agents service already bounds and cleans what an agent plots. It is read
here with the same distrust as any stored value: an imported conversation
carries events we did not write.
"""
from __future__ import annotations

from dataclasses import dataclass
from math import ceil, floor, log10
from typing import Any, Literal, get_args

ChartType = Literal["bar", "line", "area", "pie", "radar", "radial", "scatter", "composed"]
MarkKind = Literal["bar", "line", "area"]

_MAX_SERIES = 8
_MAX_POINTS = 400
_MAX_TEXT = 200
_MOST_VALUE = 1e100


@dataclass(frozen=True)
class Series:
    """One plotted measure: a value for each point, ``None`` where the agent had none."""

    label: str
    values: list[float | None]
    kind: MarkKind = "bar"
    right: bool = False


@dataclass(frozen=True)
class Chart:
    """``names`` label the points; a scatter chart has their ``places`` on the x axis instead."""

    type: ChartType
    title: str
    subtitle: str
    x_name: str
    names: list[str]
    places: list[float]
    series: list[Series]
    stacked: bool = False
    horizontal: bool = False
    show_values: bool = False


def _number(value: Any) -> float | None:
    """A value that can be placed on a page; not one so large, or so near zero, that no scale of it can be worked out."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not abs(value) < _MOST_VALUE:  # so written, "not a number" fails it too
        return None
    return float(value) if abs(value) > 1 / _MOST_VALUE else 0.0


def _text(value: Any) -> str:
    return " ".join(str(value if value is not None else "").split())[:_MAX_TEXT]


def read_chart(value: Any) -> Chart | None:
    """The chart in an event's value, or ``None`` when it cannot be drawn."""
    if not isinstance(value, dict) or value.get("type") not in get_args(ChartType):
        return None
    kind, x_key = value["type"], value.get("x_key")
    asked, rows = value.get("series"), value.get("data")
    if not isinstance(x_key, str) or not isinstance(asked, list) or not isinstance(rows, list):
        return None
    points = [row for row in rows[:_MAX_POINTS] if isinstance(row, dict)]
    if kind == "scatter":
        points = [row for row in points if _number(row.get(x_key)) is not None]
    series = [
        Series(_text(one.get("label") or one["key"]), [_number(row.get(one["key"])) for row in points],
               _mark_of(kind, one), kind == "composed" and one.get("axis") == "right")
        for one in asked[:_MAX_SERIES] if isinstance(one, dict) and isinstance(one.get("key"), str)
    ]
    series = [one for one in series if any(number is not None for number in one.values)]
    if not series or not points:
        return None
    return Chart(
        kind, _text(value.get("title")), _text(value.get("subtitle")), _text(x_key.replace("_", " ")),
        [_text(row.get(x_key)) for row in points],
        [_number(row.get(x_key)) or 0.0 for row in points] if kind == "scatter" else [],
        series, bool(value.get("stacked")), kind == "bar" and bool(value.get("horizontal")), bool(value.get("show_values")),
    )


def _mark_of(kind: ChartType, series: dict[str, Any]) -> MarkKind:
    if kind == "composed":
        return series["type"] if series.get("type") in get_args(MarkKind) else "bar"
    return kind if kind in get_args(MarkKind) else "bar"


@dataclass(frozen=True)
class Scale:
    """A value axis from ``low`` to ``high`` with a tick at every round ``step``."""

    low: float
    high: float
    step: float

    def share(self, value: float) -> float:
        """Where a value lies, 0 at the low end and 1 at the high one."""
        return (value - self.low) / (self.high - self.low)

    def ticks(self) -> list[float]:
        return [self.low + number * self.step for number in range(round((self.high - self.low) / self.step) + 1)]


def scale_for(values: list[float], *, from_zero: bool = True, ticks: int = 5) -> Scale:
    """A scale of round numbers that holds the values; bars, lines and areas are always read from zero."""
    low, high = min(values, default=0.0), max(values, default=1.0)
    if from_zero or 0 <= low <= (high - low) * 0.5:
        low, high = min(low, 0.0), max(high, 0.0)
    if high - low < max(abs(high), abs(low)) * 1e-9 or high == low:
        low, high = (low - 1, high + 1) if high else (0.0, 1.0)
    rough = (high - low) / ticks
    size = 10.0 ** floor(log10(rough))
    step = next(size * part for part in (1, 2, 2.5, 5, 10) if size * part >= rough * 0.999)
    return Scale(floor(low / step + 1e-9) * step, ceil(high / step - 1e-9) * step, step)


def stacked_ends(columns: list[Series]) -> list[list[tuple[float, float] | None]]:
    """Where each series' part begins and ends when they are put on one another; what is under zero goes down."""
    points = len(columns[0].values) if columns else 0
    above, below = [0.0] * points, [0.0] * points
    ends: list[list[tuple[float, float] | None]] = []
    for series in columns:
        parts: list[tuple[float, float] | None] = []
        for at, value in enumerate(series.values):
            if value is None:
                parts.append(None)
                continue
            side = above if value >= 0 else below
            parts.append((side[at], side[at] + value))
            side[at] += value
        ends.append(parts)
    return ends


__all__ = ["Chart", "MarkKind", "Scale", "Series", "read_chart", "scale_for", "stacked_ends"]
