"""The run's clock and the user's zone: a context line on the new user message.

The model has no clock. Without one it answers "what happened this week"
against its training cutoff and dates a document with whatever year it
assumes; stated in UTC only, it also gets "tonight" and "tomorrow morning"
wrong for anyone far from Greenwich. So each run tells it the time, in the
user's own zone when the run knows it (the bridge sends their browser's, or
their last known one), with a place hint taken from the zone's city name.

**Where the time goes, and why there.** It used to be the last section of the
system prompt. A provider caches a request's prefix — tools, system prompt,
then the conversation — so a minute-resolution stamp in the system prompt
changed the prefix every minute and threw away the cache for the *whole
history* behind it (measured: same minute 99-100% cached input tokens, a new
minute 55%). Now the time rides the **new human message** of each run, as a
``<context>…</context>`` line in front of what the user typed
(:func:`stamp_run_input`). That message is stored in the agent's checkpoint
as it was sent, so every later turn replays it byte for byte: the system
prompt and every earlier message stay one stable, cacheable prefix. The
system prompt only explains the convention, in stable words (``method_prompt``).

The time itself is always the agents service's clock; the zone and locale only
say how to read it. Both come from the run context and are checked again here,
fail-closed: anything that is not a zone this host knows, or not shaped like a
language tag, is dropped and the line falls back to UTC only.

The line also says which app the message was sent from, the website or the
mobile app, when the run knows it: the user moves between the two in one
conversation, and what each has differs (``platform_prompt``).

The line is metadata, not the user's words. Wherever agents reads a human
message's text back out of the checkpoint for something other than the model's
own context (the summarizer's input), it is removed with
:func:`strip_context_prefix` / :func:`without_context_block`. The UI never sees
it: the chat is read from the bridge's database, which stores what the user
typed.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones

from langchain_core.messages import BaseMessage, HumanMessage

# Read once: ``available_timezones()`` walks the zone database on every call.
_KNOWN_TIME_ZONES = frozenset(available_timezones())
# "el", "en-GB", "zh-Hant-TW": letters first, then dash-separated subtags.
_LOCALE_SHAPE = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*")
_LOCALE_MAX_CHARS = 35

#: The IANA areas whose last segment is a real place ("Europe/Athens" →
#: Athens). Others ("Etc/GMT+3", "US/Eastern", "UTC") name no city.
_PLACE_AREAS = frozenset({
    "Africa", "America", "Antarctica", "Asia", "Atlantic", "Australia", "Europe", "Indian", "Pacific",
})

#: The apps a message can be sent from, as the bridge names them, and how the
#: line and ``platform_prompt`` call them.
_CLIENTS = {"web": "the website", "app": "the mobile app"}

CONTEXT_OPEN = "<context>"
CONTEXT_CLOSE = "</context>"

#: The line this module puts in front of a message, and the blank line after
#: it. One line, never containing a newline or ``<``, so it is found exactly.
_CONTEXT_PREFIX = re.compile(r"\A<context>[^<\n]*</context>(?:\r?\n){0,2}")


def parse_time_zone(raw: Any) -> Optional[str]:
    """``raw`` when it names an IANA zone this host knows, else ``None``."""
    if not isinstance(raw, str):
        return None
    value = raw.strip()
    return value if value in _KNOWN_TIME_ZONES else None


def parse_locale(raw: Any) -> Optional[str]:
    """``raw`` when it has a BCP-47 tag's shape (at most 35 characters), else ``None``."""
    if not isinstance(raw, str):
        return None
    value = raw.strip()
    if not value or len(value) > _LOCALE_MAX_CHARS or not _LOCALE_SHAPE.fullmatch(value):
        return None
    return value


def parse_client(raw: Any) -> Optional[str]:
    """``raw`` when it names an app of ours (``web`` or ``app``), else ``None``."""
    return raw if isinstance(raw, str) and raw in _CLIENTS else None


def _utc_offset(offset: timedelta | None) -> str:
    """``UTC+02:00`` / ``UTC-03:30`` for a zone's current offset."""
    minutes = int((offset or timedelta()).total_seconds() // 60)
    sign = "+" if minutes >= 0 else "-"
    hours, mins = divmod(abs(minutes), 60)
    return f"UTC{sign}{hours:02d}:{mins:02d}"


def _place(time_zone: str) -> str | None:
    """The city a zone is named after, or ``None`` when its name has no city."""
    parts = time_zone.split("/")
    if len(parts) < 2 or parts[0] not in _PLACE_AREAS:
        return None
    return parts[-1].replace("_", " ")


def _day(moment: datetime) -> str:
    """``Saturday, 5 December 2026`` — no zero-padded day."""
    return f"{moment.strftime('%A')}, {moment.day} {moment.strftime('%B %Y')}"


def _as_utc(now: datetime) -> datetime:
    """``now`` in UTC; a naive datetime is taken to be UTC already."""
    return now.astimezone(timezone.utc) if now.tzinfo else now.replace(tzinfo=timezone.utc)


def _local_parts(utc: datetime, time_zone: str) -> list[str]:
    """The local time with its zone and offset, then the UTC time beside it."""
    local = utc.astimezone(ZoneInfo(time_zone))
    utc_part = utc.strftime("%H:%M")
    if local.date() != utc.date():
        # Across midnight the UTC clock alone would read as the wrong day.
        utc_part = f"{utc.strftime('%A')}, {utc.day} {utc.strftime('%B')}, {utc_part}"
    return [
        f"Sent {_day(local)}, {local.strftime('%H:%M')} ({time_zone}, {_utc_offset(local.utcoffset())})"
        f" — {utc_part} UTC"
    ]


def render_context_block(
    now: datetime, time_zone: str | None = None, locale: str | None = None, client: str | None = None,
) -> str:
    """The ``<context>…</context>`` line for a message sent at ``now``.

    Minute resolution: as precise as any agent task needs, and a message is
    stamped once, when it is sent. ``time_zone``, ``locale`` and ``client`` are
    re-checked here; without a usable zone the line is UTC only (and carries no place).
    """
    utc = _as_utc(now)
    zone = parse_time_zone(time_zone)
    parts: list[str] = []
    if zone:
        try:
            parts = _local_parts(utc, zone)
        except (ZoneInfoNotFoundError, ValueError):
            # The zone is validated above; should it still not load, the UTC
            # line below is right, just less local.
            zone = None
    if not parts:
        parts = [f"Sent {_day(utc)}, {utc.strftime('%H:%M')} UTC"]
    app = parse_client(client)
    if app:
        parts.append(f"from {_CLIENTS[app]}")
    tag = parse_locale(locale)
    if tag:
        parts.append(f"locale {tag}")
    place = _place(zone) if zone else None
    if place:
        parts.append(f"user likely in or near {place}")
    return f"{CONTEXT_OPEN}{' · '.join(parts)}{CONTEXT_CLOSE}"


def strip_context_prefix(text: str) -> str:
    """``text`` without the leading context line this module adds (and its blank line).

    Only a line at the very start is removed, and only once: a ``<context>``
    the user typed further down is their text and stays.
    """
    if not isinstance(text, str) or not text.startswith(CONTEXT_OPEN):
        return text
    return _CONTEXT_PREFIX.sub("", text, count=1)


def _prefixed_content(content: Any, block: str) -> Any:
    """``content`` with ``block`` in front: before the text, or as the first part."""
    if isinstance(content, str):
        return f"{block}\n\n{content}" if content else block
    if isinstance(content, (list, tuple)):
        return [{"type": "text", "text": block}, *content]
    if content is None:
        return block
    return content


def _content_without_block(content: Any) -> Any:
    """``content`` with a leading context line or context part removed."""
    if isinstance(content, str):
        return strip_context_prefix(content)
    if isinstance(content, (list, tuple)) and content:
        first = content[0]
        if isinstance(first, Mapping) and first.get("type") == "text" and isinstance(first.get("text"), str):
            rest = strip_context_prefix(first["text"])
            if rest == first["text"]:
                return content
            return list(content[1:]) if not rest.strip() else [{**first, "text": rest}, *content[1:]]
    return content


def _is_plain_human(message: Any) -> bool:
    """A message the user sent: human, and not one the platform made.

    A task notification, a steering interjection or a compaction summary
    carries ``lc_source`` (and a persisted notice row ``kind``); those are not
    a run's new user message and are never stamped.
    """
    if isinstance(message, BaseMessage):
        return isinstance(message, HumanMessage) and not (message.additional_kwargs or {}).get("lc_source")
    if isinstance(message, Mapping):
        role = str(message.get("role") or message.get("type") or "").strip().lower()
        kwargs = message.get("additional_kwargs")
        platform_made = isinstance(kwargs, Mapping) and bool(kwargs.get("lc_source"))
        return role in ("user", "human") and not platform_made and not message.get("kind")
    return False


def stamp_message(message: Any, block: str) -> Any:
    """A copy of ``message`` with ``block`` in front of its content. Never mutates it."""
    if isinstance(message, BaseMessage):
        return message.model_copy(update={"content": _prefixed_content(message.content, block)})
    if isinstance(message, Mapping):
        return {**message, "content": _prefixed_content(message.get("content"), block)}
    return message


def stamp_run_input(
    messages: Sequence[Any], *, now: datetime, time_zone: str | None = None, locale: str | None = None,
    client: str | None = None,
) -> list[Any]:
    """A run's input with the context line on its new user message.

    The new message is the input's last one, when it is a plain user message
    (:func:`_is_plain_human`). Stacked queued messages, or a cold seed's full
    history, are sent as a list ending with it, so only it is stamped; an
    earlier message keeps the bytes it was first sent with. A wake-up whose
    input is a task notification gets no line, and nor does a HITL resume,
    which adds no message at all.
    """
    out = list(messages)
    if out and _is_plain_human(out[-1]):
        out[-1] = stamp_message(out[-1], render_context_block(now, time_zone, locale, client))
    return out


def _leading_text(message: Any) -> str:
    """The text a human message opens with, where its context line would be."""
    content = message.content if isinstance(message, HumanMessage) else None
    if isinstance(content, (list, tuple)) and content and isinstance(content[0], Mapping):
        content = content[0].get("text")
    return content if isinstance(content, str) else ""


def context_text(message: Any) -> str:
    """What ``message``'s context line says, or "" when it carries none."""
    found = _CONTEXT_PREFIX.match(_leading_text(message))
    if not found:
        return ""
    return found.group(0).strip().removeprefix(CONTEXT_OPEN).removesuffix(CONTEXT_CLOSE)


def with_context_note(message: Any, note: str) -> Any:
    """A copy of a human ``message`` whose context line also says ``note`` (a line of its own when it has none).

    For a fact that belongs to the moment, such as what is connected now: like
    the clock, it is stored with the message and never changes the prompt's prefix.
    """
    note = " ".join(note.replace("<", " ").split())
    said = context_text(message)
    block = f"{CONTEXT_OPEN}{said} · {note}{CONTEXT_CLOSE}" if said else f"{CONTEXT_OPEN}{note}{CONTEXT_CLOSE}"
    return stamp_message(without_context_block(message), block)


def without_context_block(message: Any) -> Any:
    """``message`` with the context line removed, for a reader that wants the user's words.

    A human message that carries none comes back as it is (the same object);
    any other message is never touched.
    """
    if isinstance(message, HumanMessage):
        content = _content_without_block(message.content)
        return message if content == message.content else message.model_copy(update={"content": content})
    if isinstance(message, Mapping) and str(message.get("role") or message.get("type") or "") in ("user", "human"):
        content = _content_without_block(message.get("content"))
        return message if content == message.get("content") else {**message, "content": content}
    return message


__all__ = [
    "context_text",
    "parse_client",
    "parse_locale",
    "parse_time_zone",
    "render_context_block",
    "stamp_message",
    "stamp_run_input",
    "strip_context_prefix",
    "with_context_note",
    "without_context_block",
]
