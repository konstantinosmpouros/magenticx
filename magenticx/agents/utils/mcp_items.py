"""What a connector's call is about, read from the service before the user is asked.

A call that deletes, sends or moves something that already exists names it only
by an opaque id, so the approval card could not say what the user approves. For
the connectors below, the item is read first, with the service's own reading
tool and the user's own sign-in: an email's subject and people, an event's title
and time, a file's name. It comes from the service, never from the model's words.

What is read goes to the approval card only; the model never sees it. A tool the
user switched off is not used for it, and an item that cannot be read in time
leaves the card as it was, with the id.
"""
from __future__ import annotations

import asyncio
import functools
import json
import re
from collections.abc import Awaitable, Callable, Collection, Mapping
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from core.logging import get_logger

logger = get_logger(__name__)

#: Longest wait for one item: the user is waiting for the card.
READ_TIMEOUT_SECONDS = 4.0
_MAX_TEXT_CHARS = 200

#: Reads the item a call's arguments name; None when they name none or it cannot be read.
ItemReader = Callable[[Any], Awaitable["dict[str, str] | None"]]


@dataclass(frozen=True)
class _Lookup:
    """How the item behind one id argument is read."""

    kind: str
    tool: str
    #: Sent along: only the few fields the card shows, where the tool can choose.
    extra: Mapping[str, Any] = field(default_factory=dict)
    #: Other arguments of the call the reading needs too.
    also: tuple[str, ...] = ()


_GMAIL_HEADERS = {"messageFormat": "MINIMAL"}

#: Connector (its id in our catalogue) → the argument that names an item → how to read it.
_LOOKUPS: dict[str, dict[str, _Lookup]] = {
    "outlook": {
        "messageId": _Lookup("email", "get-mail-message",
                             {"select": "subject,from,toRecipients,receivedDateTime,isDraft"}),
        "eventId": _Lookup("event", "get-calendar-event", {"select": "subject,start,isAllDay"}),
    },
    "gmail": {
        "messageId": _Lookup("email", "get_message", _GMAIL_HEADERS),
        "threadId": _Lookup("email", "get_thread", _GMAIL_HEADERS),
        "draftId": _Lookup("draft", "get_draft", _GMAIL_HEADERS),
    },
    "google-calendar": {"eventId": _Lookup("event", "get_event", also=("calendarId",))},
    "google-drive": {"fileId": _Lookup("file", "get_file_metadata", {"excludeContentSnippets": True})},
}


def _text(value: Any) -> str:
    return re.sub(r"\s+", " ", value).strip()[:_MAX_TEXT_CHARS] if isinstance(value, str) else ""


def _person(value: Any) -> str:
    """``Maria <maria@example.com>`` from a plain address or Microsoft's nested one."""
    if not isinstance(value, Mapping):
        return _text(value)
    inner = value.get("emailAddress")
    person = inner if isinstance(inner, Mapping) else value
    name, address = _text(person.get("name")), _text(person.get("address") or person.get("email"))
    return f"{name} <{address}>" if name and address and name != address else name or address


def _people(value: Any) -> str:
    return _text(", ".join(filter(None, map(_person, value)))) if isinstance(value, list) else _person(value)


def _moment(value: Any, *, all_day: bool = False) -> str:
    """An ISO date (a whole day) or date and time with its offset; "" when it is neither."""
    zone = ""
    if isinstance(value, Mapping):
        zone = _text(value.get("timeZone"))
        value = value.get("dateTime") or value.get("date")
    text = _text(value)
    try:
        moment = datetime.fromisoformat(text)
    except ValueError:
        return ""
    if all_day or len(text) == 10:
        return moment.date().isoformat()
    if moment.tzinfo is None and zone:
        try:
            moment = moment.replace(tzinfo=timezone.utc if zone == "UTC" else ZoneInfo(zone))
        except (ZoneInfoNotFoundError, ValueError):
            # A zone only Windows names: without it the hour could be read wrongly.
            return moment.date().isoformat()
    return moment.isoformat(timespec="minutes")


def _payload(result: Any) -> Mapping[str, Any]:
    """The object a reading tool answered with; empty for an error or anything else."""
    if getattr(result, "isError", False):
        return {}
    answer = getattr(result, "structuredContent", None)
    if not answer:
        texts = [text for block in getattr(result, "content", None) or [] if isinstance(text := getattr(block, "text", None), str)]
        try:
            answer = json.loads(texts[0]) if texts else None
        except ValueError:
            return {}
    return answer if isinstance(answer, Mapping) else {}


def _describe(lookup: _Lookup, argument: str, found: Mapping[str, Any]) -> dict[str, str] | None:
    """The few facts the card shows: ``kind``, ``arg``, and what there is of ``title``, ``from``, ``to``, ``when``."""
    messages = found.get("messages")
    if isinstance(messages, list) and messages and isinstance(messages[0], Mapping):
        found = messages[0]  # a thread goes by its first email
    title = next(filter(None, (_text(found.get(key)) for key in ("subject", "summary", "title", "name"))), "")
    facts = {"title": title}
    if lookup.kind in ("email", "draft"):
        # A draft is the user's own: who it goes to is what tells it apart.
        if lookup.kind == "draft" or found.get("isDraft") is True:
            facts["to"] = _people(found.get("toRecipients"))
        else:
            facts["from"] = _people(found.get("from") or found.get("sender"))
            facts["when"] = _moment(found.get("receivedDateTime") or found.get("date"))
    elif lookup.kind == "event":
        facts["when"] = _moment(found.get("start"), all_day=found.get("isAllDay") is True)
    facts = {key: value for key, value in facts.items() if value}
    return {"kind": lookup.kind, "arg": argument, **facts} if facts else None


async def _read(session: Any, server_id: str, lookups: Mapping[str, _Lookup], args: Any) -> dict[str, str] | None:
    given = args if isinstance(args, Mapping) else {}
    argument = next((name for name in lookups if isinstance(given.get(name), str) and given[name]), None)
    if argument is None:
        return None
    lookup = lookups[argument]
    wanted = {**lookup.extra, **{name: given[name] for name in (argument, *lookup.also) if given.get(name)}}
    try:
        async with asyncio.timeout(READ_TIMEOUT_SECONDS):
            item = _describe(lookup, argument, _payload(await session.call_tool(lookup.tool, wanted)))
    # Any failure of a third-party server only means the card shows the id, as before.
    except Exception as exc:
        logger.warning("mcp_item_unread", "Could not read what a call is about", server_id=server_id,
                       error_type=type(exc).__name__)
        return None
    logger.info("mcp_item_read", "Read what a call is about for its approval", server_id=server_id, found=item is not None)
    return item


def item_reader(session: Any, *, server_id: str, kind: str, reads: Collection[str], tool: str) -> ItemReader | None:
    """The reader for one tool of a run, or None when the tool's calls name nothing we can read.

    ``reads`` are the connector's reviewed reading tools this run may use. A
    reading tool gets no reader of its own: naming what it reads would be the read
    the user is being asked about.
    """
    lookups = _LOOKUPS.get(server_id) if kind == "catalogue" and tool not in reads else None
    usable = {argument: lookup for argument, lookup in (lookups or {}).items() if lookup.tool in reads}
    return functools.partial(_read, session, server_id, usable) if usable else None


__all__ = ["ItemReader", "READ_TIMEOUT_SECONDS", "item_reader"]
