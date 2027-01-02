"""The words a conversation PDF adds by itself, its dates, counts and sizes, in the reader's language.

The words are in ``words/<language>.json``, one file for each interface
language with the same keys. What the chat also says (a workflow's state, how
often a schedule runs) is worded as in the interface's own catalogues.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime, tzinfo
from functools import lru_cache
from pathlib import Path
from typing import Any

from engine.conversations.share_pdf.cron import CronTimes, read_cron
from schema import UI_LANGUAGES

_FALLBACK = "en"
_FOLDER = Path(__file__).parent / "words"
#: Languages that count nothing as one thing ("0 message").
_ZERO_IS_ONE = ("fr", "pt")
#: Languages that write 1,234.5; the others write 1.234,5 (French with a space).
_DECIMAL_POINT = ("en",)


@lru_cache(maxsize=len(UI_LANGUAGES))
def _catalogue(language: str) -> dict[str, Any]:
    return json.loads((_FOLDER / f"{language}.json").read_text(encoding="utf-8"))


class Words:
    """One document's language and clock."""

    def __init__(self, language: str | None = None, zone: tzinfo = UTC) -> None:
        self.language = language if language in UI_LANGUAGES else _FALLBACK
        self.zone = zone
        self._words = _catalogue(self.language)

    def say(self, key: str, **values: object) -> str:
        return self._words[key].format(**values)

    def count(self, key: str, number: int) -> str:
        """"1 message" / "4 messages"."""
        one = number == 1 or (number == 0 and self.language in _ZERO_IS_ONE)
        return self.say(f"{key}_{'one' if one else 'other'}", count=self.number(number))

    def number(self, value: float, decimals: int | None = None) -> str:
        """A number with the language's separators; without ``decimals`` as many as it has, two at most."""
        if decimals is None:
            text = f"{value:,.2f}".rstrip("0").rstrip(".") if value % 1 else f"{value:,.0f}"
        else:
            text = f"{value:,.{decimals}f}"
        if self.language in _DECIMAL_POINT:
            return text
        group = "\u00a0" if self.language == "fr" else "."
        return text.replace(",", "\x00").replace(".", ",").replace("\x00", group)

    def size(self, size: int) -> str:
        """A file's size, as the chat's cards say it: "4 KB"."""
        amount, unit = float(size), "B"
        for larger in ("KB", "MB", "GB"):
            if amount < 1024:
                break
            amount, unit = amount / 1024, larger
        return f"{self.number(round(amount, 1) if amount < 10 and unit != 'B' else round(amount))}\u00a0{unit}"

    def took(self, milliseconds: float) -> str:
        """How long something took, in its largest unit."""
        seconds = max(1, round(milliseconds / 1000))
        if seconds < 60:
            return self.count("seconds", seconds)
        minutes = round(seconds / 60)
        return self.count("minutes", minutes) if minutes < 60 else self.count("hours", round(minutes / 60))

    def local(self, moment: datetime) -> datetime:
        """A stored moment (UTC, usually without saying so) on the reader's clock."""
        return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).astimezone(self.zone)

    def date(self, moment: datetime) -> str:
        return self._dated("date", moment)

    def _dated(self, key: str, moment: datetime) -> str:
        day = self.local(moment)
        return self.say(key, day=self._day_number(day.day), month=self._words["months"][day.month - 1], year=day.year)

    def _day_number(self, day: int) -> str:
        return "1er" if self.language == "fr" and day == 1 else str(day)

    def time(self, moment: datetime) -> str:
        return f"{self.local(moment):%H:%M}"

    def day_and_time(self, moment: datetime) -> str:
        """"29 December, 11:31"."""
        return f"{self._dated('date_short', moment)}, {self.time(moment)}"

    def page_part(self, kind: str, label: str | None, section: str | None) -> str:
        """The part of a live page a message is about: "Button “Food” in Category"."""
        kinds, quotes = self._words["ask_kind"], self._words["ask_quote"]
        said = kinds.get(kind, kinds["other"])
        if section == label:
            section = None
        if label:
            return quotes["namedIn" if section else "named"].format(kind=said, label=label, section=section)
        return quotes["kindIn"].format(kind=said, section=section) if section else said

    # ------------------------------------------------------------ how often something runs
    def cron(self, expression: str) -> str:
        """A cron expression in plain words, "At set times" when no short ones say it; never the expression."""
        times = read_cron(expression)
        return (times and (self._span(times) or self._days_at(times))) or self.say("set_times")

    def every(self, seconds: float) -> str:
        """A fixed interval: "Every 2 hours"."""
        return self._every_minutes(max(1, round(seconds / 60)), 0)

    def once(self, moment: datetime) -> str:
        return self.say("runs_once_on", when=self.said(moment))

    def said(self, moment: datetime) -> str:
        """A moment already on the clock it is meant for, like a schedule's next run."""
        return self.day_and_time(moment.replace(tzinfo=self.zone))

    def _every_minutes(self, minutes: int, at: int) -> str:
        if minutes == 1:
            return self.say("runs_every_minute")
        if minutes % 60:
            return self.say("runs_every_minutes", count=minutes)
        hours, past = minutes // 60, "_at" if at else ""
        if hours == 24 and not at:
            return self.say("runs_every_day")
        key = "runs_every_hour" if hours == 1 else "runs_every_hours"
        return self.say(key + past, count=hours, minute=f"{at:02d}")

    def _span(self, times: CronTimes) -> str | None:
        span = times.span()
        return self._every_minutes(*span) if span else None

    def _days_at(self, times: CronTimes) -> str | None:
        days = self._days(times)
        if days is None or len(times.minutes) != 1 or len(times.hours) > 4:
            return None
        clock = [f"{hour:02d}:{times.minutes[0]:02d}" for hour in times.hours]
        return self.say("runs_days_at", days=days, times=self._joined(clock))

    def _days(self, times: CronTimes) -> str | None:
        if len(times.months) != 12 or not (times.any_day or times.any_weekday):
            return None
        if not times.any_day:
            if len(times.days) > 3:
                return None
            return self.say("runs_monthly_on", days=self._joined([self._ordinal(day) for day in times.days]))
        if times.any_weekday or len(times.weekdays) == 7:
            return self.say("runs_every_day")
        if times.weekdays == (1, 2, 3, 4, 5):
            return self.say("runs_every_weekday")
        if times.weekdays == (0, 6):
            return self.say("runs_every_weekend")
        return self.say("runs_every_named", days=self._joined([self._words["weekdays"][d] for d in times.weekdays]))

    def _ordinal(self, number: int) -> str:
        """A day of the month as the language counts it: "1st", "22nd"."""
        ordinals = self._words["ordinals"]
        last = 0 if number // 10 == 1 else number % 10
        kind = {1: "one", 2: "two", 3: "few"}.get(last, "other") if self.language == "en" else "other"
        if self.language == "fr" and number == 1:
            kind = "one"
        return ordinals[kind].format(count=number)

    def _joined(self, items: list[str]) -> str:
        if len(items) < 2:
            return "".join(items)
        return self.say("list_and", rest=", ".join(items[:-1]), last=items[-1])


__all__ = ["Words"]
