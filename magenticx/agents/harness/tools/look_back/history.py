"""The history a compaction keeps, read back as messages: who said what, and when.

deepagents appends every compaction's messages to one text file per thread
(``get_buffer_string(..., format="xml")`` under a ``## Summarized at`` line).
This module turns that text into numbered entries and finds words in them. It
knows nothing of files or runs: ``tool`` decides whose history is read.
"""
from __future__ import annotations

import html
import re
import unicodedata
from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from harness.prompt_engineering.local_time import CONTEXT_CLOSE, CONTEXT_OPEN, strip_context_prefix

#: ``user`` and ``agent`` are what was said; ``tool`` a tool's result; ``note``
#: a message the platform or another agent put in, never the user's words.
Speaker = Literal["user", "agent", "tool", "note"]

_SECTION = re.compile(r"^## Summarized at .*$", re.MULTILINE)
# Everything a message holds is escaped, so these tags are only ever the file's own.
_MESSAGE = re.compile(r'<message type="([^"]*)">(.*?)</message>', re.DOTALL)
_CALL = re.compile(r"<(?:server_)?tool_call\b[^>]*?\bname=\"([^\"]*)\"[^>]*>(.*?)</(?:server_)?tool_call>", re.DOTALL)
_HIDDEN = re.compile(r"<(reasoning|server_tool_result)\b[^>]*>.*?</\1>", re.DOTALL)
_MEDIA = re.compile(r"<(image|audio|video) (?:url|file_id)=(\"[^\"]*\"|'[^']*') />")
_CONTENT = re.compile(r"</?content>")
# How the file was written before the messages were tagged ("Human: …").
_PLAIN = re.compile(r"^(Human|AI|Tool): ", re.MULTILINE)
_SPEAKERS: dict[str, Speaker] = {"human": "user", "ai": "agent", "tool": "tool"}
_SENT = re.compile(r"Sent \w+, (\d{1,2} \w+ \d{4}), (\d\d:\d\d) (?:UTC|\([^)]*?UTC([+-]\d\d:\d\d)\))")

_CALL_ARGS_CHARS = 300

#: How many places of one word a long message is judged by; more say nothing new.
_PLACES = 400


@dataclass(frozen=True)
class Entry:
    """One message of the kept history."""

    #: Its place, counted from the conversation's start; later compactions only add after it.
    number: int
    who: Speaker
    text: str
    #: The tools an agent's message called, as ``name {arguments}``.
    calls: tuple[str, ...] = ()
    #: Paths of the pictures and recordings kept with it.
    media: tuple[str, ...] = ()
    #: When the question it belongs to was sent, in the user's own time.
    sent_at: datetime | None = None

    @property
    def searchable(self) -> str:
        return "\n".join((self.text, *self.calls))


def plain(text: str) -> str:
    """``text`` for comparing: no case, no accents, a final sigma like any other.

    Each character gives exactly one, so a place found here is the same place in
    ``text`` (:func:`excerpt` cuts by it).
    """
    out = []
    for char in text:
        base = unicodedata.normalize("NFD", char)[:1].casefold()
        out.append(base[:1] or char)
    return "".join(out)


def _is_from_an_agent(text: str) -> bool:
    """A sub-agent's news or another agent's message: both say so before their marker."""
    return "<task-" in text and "not a message from the user" in text.split("<task-", 1)[0]


def _sent_at(text: str) -> datetime | None:
    """The time in a message's ``<context>`` line; None when it carries none."""
    if not text.startswith(CONTEXT_OPEN):
        return None
    found = _SENT.search(text.split(CONTEXT_CLOSE, 1)[0])
    if not found:
        return None
    try:
        return datetime.strptime(f"{found[1]} {found[2]} {found[3] or '+00:00'}", "%d %B %Y %H:%M %z")
    except ValueError:
        return None


def _tagged(kind: str, body: str) -> tuple[Speaker, str, tuple[str, ...], tuple[str, ...]]:
    """One ``<message>``: who, its words, its tool calls and its media."""
    body = _HIDDEN.sub("", body)
    calls = tuple(f"{html.unescape(name)} {html.unescape(args)[:_CALL_ARGS_CHARS]}" for name, args in _CALL.findall(body))
    media = tuple(html.unescape(url[1:-1]) for _, url in _MEDIA.findall(body))
    text = _CONTENT.sub("", _MEDIA.sub("", _CALL.sub("", body)))
    return _SPEAKERS.get(kind, "note"), html.unescape(text).strip(), calls, media


def _section(text: str) -> list[tuple[Speaker, str, tuple[str, ...], tuple[str, ...]]]:
    tagged = _MESSAGE.findall(text)
    if tagged:
        return [_tagged(kind, body) for kind, body in tagged]
    parts = _PLAIN.split(text)
    return [(_SPEAKERS[role.lower()], said.strip(), (), ()) for role, said in zip(parts[1::2], parts[2::2])]


def read_history(text: str) -> list[Entry]:
    """Every message the compactions kept, oldest first.

    A compaction that was undone and made again keeps its messages twice; the
    earlier copy is the beginning of the later one, and is left out.
    """
    sections = [_section(part) for part in _SECTION.split(text)]
    sections = [section for section in sections if section]
    kept = [
        section for index, section in enumerate(sections)
        if index + 1 == len(sections) or sections[index + 1][: len(section)] != section
    ]
    entries: list[Entry] = []
    sent: datetime | None = None
    for who, said, calls, media in (message for section in kept for message in section):
        if who == "user":
            sent = _sent_at(said) or sent
            said = strip_context_prefix(said).strip()
            if _is_from_an_agent(said):
                who = "note"
        if said or calls or media:
            entries.append(Entry(len(entries) + 1, who, said, calls, media, sent))
    return entries


def _forms(words: str) -> list[tuple[str, str]]:
    """Each word to look for, with its beginning: Greek and English change a word's ending."""
    found = dict.fromkeys(word for word in re.findall(r"\w+", plain(words)) if len(word) > 1)
    return [(word, word[:-3] if len(word) > 7 else word[:-2] if len(word) > 5 else word) for word in found]


def _places(flat: str, stem: str) -> list[int]:
    """Where a word that begins with ``stem`` stands in ``flat`` (:func:`plain` text)."""
    return [found.start() for found in re.finditer(rf"\b{re.escape(stem)}", flat)]


def search(entries: Sequence[Entry], words: str) -> list[Entry]:
    """The entries with the most of ``words``, what was said before what a tool returned, newest first."""
    forms = [(re.compile(rf"\b{re.escape(word)}"), re.compile(rf"\b{re.escape(stem)}")) for word, stem in _forms(words)]
    scored: list[tuple[int, bool, int, Entry]] = []
    for entry in entries:
        text = plain(entry.searchable)
        score = sum(2 if word.search(text) else 1 for word, stem in forms if stem.search(text))
        if score:
            scored.append((score, entry.who in ("user", "agent"), entry.number, entry))
    # Half of the best is still about it; less is a word in passing.
    best = max((row[0] for row in scored), default=0)
    return [row[3] for row in sorted(scored, key=lambda row: row[:3], reverse=True) if row[0] * 2 >= best]


def excerpt(text: str, words: str, size: int, *, parts: int = 1) -> str:
    """At most ``size`` characters of ``text``: up to ``parts`` stretches where ``words`` stand.

    A long message (a list, a log) says a common word on every line, so a rare
    one counts for more: "tram 214" is found at 214, not at the first tram.
    """
    if len(text) <= size:
        return text
    flat = plain(text)
    found = [places for _, stem in _forms(words) if (places := _places(flat, stem))]
    room = size // max(1, min(parts, len(found)))
    before = room // 4
    scored = sorted(
        ((sum(1 / len(places) for places in found if _any_between(places, at - before, at - before + room)), 1 / len(anchor), -at)
         for anchor in found for at in anchor[:_PLACES]),
        reverse=True,
    )
    starts: list[int] = []
    for score, _, at in scored:
        start = max(0, -at - before)
        if len(starts) == parts or score * 4 < scored[0][0]:
            break
        if all(abs(start - other) >= room for other in starts):
            starts.append(start)
    pieces = [text[start:start + room].strip() for start in sorted(starts or [0])]
    last = max(starts, default=0) + room
    return f"{'…' if min(starts, default=0) else ''}{' … '.join(pieces)}{'…' if last < len(text) else ''}"


def _any_between(places: Sequence[int], start: int, end: int) -> bool:
    """Whether one of the ordered ``places`` is in ``[start, end)``."""
    at = bisect_left(places, start)
    return at < len(places) and places[at] < end


__all__ = ["Entry", "Speaker", "excerpt", "plain", "read_history", "search"]
