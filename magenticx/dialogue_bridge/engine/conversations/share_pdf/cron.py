"""What a cron expression says, as the lists of times the words for it are chosen from."""
from __future__ import annotations

from dataclasses import dataclass

from croniter import croniter


@dataclass(frozen=True)
class CronTimes:
    """The five fields, each written out. ``any_day`` / ``any_weekday``: that field asks for nothing."""

    minutes: tuple[int, ...]
    hours: tuple[int, ...]
    days: tuple[int, ...]
    months: tuple[int, ...]
    weekdays: tuple[int, ...]
    any_day: bool
    any_weekday: bool

    def span(self) -> tuple[int, int] | None:
        """``(minutes between two runs, minutes past the hour)`` when it only repeats evenly, all day and every day."""
        if not (self.any_day and self.any_weekday and len(self.months) == 12):
            return None
        all_hours = len(self.hours) == 24
        minute_step = _even_step(self.minutes, 60)
        if all_hours and minute_step:
            return minute_step, 0
        hour_step = 1 if all_hours else _even_step(self.hours, 24)
        return (hour_step * 60, self.minutes[0]) if hour_step and len(self.minutes) == 1 else None


def _even_step(values: tuple[int, ...], whole: int) -> int | None:
    """The step between the values when they go evenly round the hour or the day, else ``None``."""
    step = whole // len(values)
    return step if len(values) > 1 and values == tuple(range(0, whole, step)) else None


def read_cron(expression: str) -> CronTimes | None:
    """The expression's fields, or ``None`` for anything but a plain five-field one."""
    try:
        fields, _ = croniter.expand(expression)
    except (ValueError, KeyError, AttributeError, TypeError):
        return None
    if len(fields) != 5:
        return None
    wholes = (range(60), range(24), range(1, 32), range(1, 13), range(7))
    values = [tuple(whole) if field == ["*"] else tuple(field) for field, whole in zip(fields, wholes, strict=True)]
    if not all(isinstance(value, int) for field in values for value in field):
        return None
    minutes, hours, days, months, weekdays = values
    return CronTimes(minutes, hours, days, months, tuple(sorted({day % 7 for day in weekdays})),
                     any_day=fields[2] == ["*"], any_weekday=fields[4] == ["*"])


__all__ = ["CronTimes", "read_cron"]
