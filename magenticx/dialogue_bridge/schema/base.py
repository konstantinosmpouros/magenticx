"""Shared schema building blocks: the Senders and EffortLevel literals, the UTC-serializing datetime annotation and the browser's time zone / locale hints used across every DTO module."""
import re
from typing import Annotated, Any, Literal, Optional
from zoneinfo import available_timezones
from pydantic import BaseModel, BeforeValidator, Field, PlainSerializer
from datetime import datetime, timezone


Senders = Literal["user", "ai"]

# The parts an answer's context is sorted into (the agents service's
# harness.middlewares.context_breakdown.PARTS — keep the two in step). The
# bridge keeps only these on the way in, so a stored breakdown always validates.
CONTEXT_PARTS: tuple[str, ...] = (
    "instructions", "platform", "personalization", "memory", "skills", "subagents",
    "tools", "mcp", "messages", "replies", "tool_results", "summary",
)
ContextPartName = Literal[
    "instructions", "platform", "personalization", "memory", "skills", "subagents",
    "tools", "mcp", "messages", "replies", "tool_results", "summary",
]


class ContextPart(BaseModel):
    """One part of an answer's context and the tokens it took."""

    part: ContextPartName
    tokens: int = Field(ge=0)

# How hard a reasoning model thinks on one turn, picked per message in the
# composer. The agents service owns which levels a model accepts (and maps them
# onto the provider's knob); the bridge only validates the word and carries it.
# The vocabulary is models.dev's (plan 47): "none" turns reasoning off where a
# model allows it, "max" is the top level some models offer.
EffortLevel = Literal["none", "minimal", "low", "medium", "high", "xhigh", "max"]


def _serialize_utc(value: datetime) -> str:
    """Serialize a datetime as UTC ISO-8601 with a ``Z`` suffix.

    Stored timestamps are naive UTC (Postgres ``Etc/UTC`` + naive ``DateTime``
    columns). Without an explicit offset the browser's ``new Date(...)`` parses
    them as *local* time and renders them unconverted; stamping UTC lets the
    client show each timestamp in the viewing user's own timezone.
    """
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


UTCDateTime = Annotated[datetime, PlainSerializer(_serialize_utc, return_type=str, when_used="json")]


# The IANA zones this host knows (``tzdata`` ships in the image). Read once at
# import: ``available_timezones()`` walks the zone database on every call.
_KNOWN_TIME_ZONES = frozenset(available_timezones())
# A BCP-47 language tag's shape ("el", "en-GB", "zh-Hant-TW"): letters first,
# then dash-separated alphanumeric subtags. Shape only — no registry lookup.
_LOCALE_SHAPE = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*")
_LOCALE_MAX_CHARS = 35


def known_time_zone(value: Any) -> Optional[str]:
    """``value`` when it names an IANA zone this host knows, else ``None``.

    The browser's time zone is a hint, never trusted: anything that is not a
    known zone name is dropped rather than refused, so a stale or odd browser
    never fails a send. Also re-checks a zone read back from the database.
    """
    if not isinstance(value, str):
        return None
    value = value.strip()
    return value if value in _KNOWN_TIME_ZONES else None


def locale_tag(value: Any) -> Optional[str]:
    """``value`` when it has a BCP-47 tag's shape (at most 35 characters), else ``None``.

    Like the time zone, a hint: a malformed value is ignored, never an error.
    """
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value or len(value) > _LOCALE_MAX_CHARS or not _LOCALE_SHAPE.fullmatch(value):
        return None
    return value


# Request fields for the browser's clock context (``timeZone`` / ``locale`` on
# every run start): an invalid value validates to ``None`` instead of a 422.
ClientTimeZone = Annotated[Optional[str], BeforeValidator(known_time_zone)]
ClientLocale = Annotated[Optional[str], BeforeValidator(locale_tag)]
