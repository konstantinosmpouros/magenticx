"""When a schedule runs, as the agent says it, checked before its user is asked to approve it.

The bridge holds the same rules and has the last word. They are here too
because an approval card for a time that cannot be is a question wasted, and
because the card can only show in words what the standard five cron fields say.
"""
from __future__ import annotations

import re
from datetime import datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from croniter import croniter
from pydantic import BaseModel, ConfigDict, Field, model_validator

from utils.cron import cron_gap_minutes

#: The least time between two runs, as the bridge has it (``SCHEDULER_MIN_INTERVAL_SECONDS``).
MIN_MINUTES = 5
MAX_MINUTES = 366 * 24 * 60
_LOCAL_MOMENT = r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$"

_MONTHS = ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")
_DAYS = ("sun", "mon", "tue", "wed", "thu", "fri", "sat")
#: Each field's least and most, and the names it takes for its numbers.
_FIELDS: tuple[tuple[int, int, dict[str, int]], ...] = (
    (0, 59, {}), (0, 23, {}), (1, 31, {}),
    (1, 12, {name: number for number, name in enumerate(_MONTHS, start=1)}),
    (0, 7, {name: number for number, name in enumerate(_DAYS)}),
)
_PART = re.compile(r"(?:\*|(\w+)(?:-(\w+))?)(?:/[1-9]\d?)?")


def is_plain_cron(expr: str) -> bool:
    """Whether ``expr`` is five standard fields: numbers or names, lists, ranges upwards, steps.

    What the interface can read too (``shared/lib/schedule.ts``). The cron
    library takes more (``L``, ``#``, seconds), which no card could show.
    """
    fields = expr.lower().split()
    if len(fields) != len(_FIELDS) or not croniter.is_valid(expr):
        return False
    for field, (least, most, names) in zip(fields, _FIELDS, strict=True):
        for part in field.split(","):
            found = _PART.fullmatch(part)
            if found is None:
                return False
            ends = [names.get(end, int(end) if end.isdecimal() else -1) for end in found.groups() if end is not None]
            if ends != sorted(ends) or any(not least <= end <= most for end in ends):
                return False
    return True


class When(BaseModel):
    """Exactly one of `once`, `every_minutes` and `cron`."""

    model_config = ConfigDict(extra="forbid")

    once: str | None = Field(None, pattern=_LOCAL_MOMENT, description=(
        "One time only: the local date and time, 2027-03-01T09:00. Needs `timezone`."))
    every_minutes: int | None = Field(None, ge=MIN_MINUTES, le=MAX_MINUTES, description=(
        "Again and again, this many minutes apart, counted from now. For a time of day use `cron`."))
    cron: str | None = Field(None, max_length=120, description=(
        "At set times: five cron fields (minute hour day month weekday), '0 8 * * 1-5' for weekdays at 8:00. "
        "Only numbers or names, lists, ranges and steps. Needs `timezone`."))
    timezone: str | None = Field(None, max_length=64, description=(
        "The IANA time zone of `once` or `cron`: the user's, from the <context> line of their message, like "
        "Europe/Athens. If it is not there, ask them where they are; never assume one."))

    @model_validator(mode="after")
    def _can_be(self) -> When:
        if sum(value is not None for value in (self.once, self.every_minutes, self.cron)) != 1:
            raise ValueError("give exactly one of once, every_minutes and cron")
        if self.every_minutes is not None:
            return self
        if not self.timezone:
            raise ValueError("timezone is needed with once and cron")
        try:
            zone = ZoneInfo(self.timezone)
        except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
            raise ValueError(f"{self.timezone!r} is not an IANA time zone") from exc
        if self.once is not None:
            try:
                moment = datetime.fromisoformat(self.once).replace(tzinfo=zone)
            except ValueError as exc:
                raise ValueError("once is not a real date and time") from exc
            if moment <= datetime.now(zone):
                raise ValueError("once is in the past")
        elif not is_plain_cron(self.cron):
            raise ValueError(
                "cron must be five plain fields: numbers or names, lists, ranges upwards (fri-sun is fri,sat,sun) and "
                "steps. What it cannot say, such as every second week or the last Friday, a schedule cannot do: tell "
                "the user and offer the nearest"
            )
        elif cron_gap_minutes(self.cron) < MIN_MINUTES:
            raise ValueError(f"a schedule can run every {MIN_MINUTES} minutes at most")
        return self


__all__ = ["MIN_MINUTES", "When", "is_plain_cron"]
