"""``look_back``: what was said here before the conversation was compacted.

A compaction leaves the model a summary and puts the messages themselves in a
file. This tool is the way back to them: find words in that part, or read it.

**It takes no path, and never will.** Whose history is read is decided here:
the file named by the compaction in the run's own state, else the one of the
run's own thread. A sub-agent has its own thread and state, so it reads its own
history; no argument can name another conversation, user or task.

The user is shown what was found as quotes (the result's artifact, which the
AG-UI normalizer sends in place of the text the model reads): who said it, when,
and the words. No path, no number, no tool's output.
"""
from __future__ import annotations

import asyncio
import re
from collections.abc import Mapping, Sequence
from typing import Any

from langchain.tools import ToolRuntime
from langchain_core.tools import StructuredTool
from pydantic import BaseModel, Field

from core.logging import get_logger
from harness.conversation_files import ConversationFiles
from harness.conversation_files.paths import CONVERSATION_HISTORY_ROOT, InvalidPath, normalise
from harness.middlewares.summarization import EVENT_KEY
from harness.tools.builtins import LOOK_BACK_TOOL_NAME
from harness.tools.look_back.history import Entry, excerpt, read_history, search

logger = get_logger(__name__)

#: What one call may bring back: enough to settle a question, far from the size
#: that made the conversation be compacted.
_HITS = 8
_HIT_CHARS = 1_000
#: How many places of one long message a hit shows.
_HIT_PARTS = 3
_READ_CHARS = 12_000
#: How much of one message a stretch shows, and of a message opened by its number.
_MESSAGE_CHARS = 3_000
_OPEN_CHARS = 8_000
_NEIGHBOUR_CHARS = 1_200
#: What the user is shown of it.
_QUOTES = 6
_QUOTE_CHARS = 400

_HISTORY_FILE = re.compile(rf"{CONVERSATION_HISTORY_ROOT}/[^/]+\.md")

_CITATION = re.compile(r"\s*\[src:[^\]\n]*\]")

_NOT_COMPACTED = "Nothing of this conversation has been folded away: everything said is still in front of you."
_NOT_KEPT = "The full text of the earlier part could not be read. The summary is all there is; say so if it matters."

_DESCRIPTION = (
    "Look into the earlier part of this conversation, the one that was folded into the summary at its top. Give "
    "`words` to find where something was said, or `message` to read around one place; with neither, the latest "
    "stretch of that part. Use it when the user refers to something said, shown or done before that you can no longer "
    "see, or when your answer depends on such a detail and the summary does not settle it. Do not use it for what is "
    "still in front of you, when there is no summary, or only to refresh your memory. One focused search first. "
    "It sees this conversation only."
)


class _LookBackArgs(BaseModel):
    words: str = Field("", max_length=200, description=(
        "A few words that were likely used, in the language of the conversation: `price per seat`. Case and accents "
        "do not matter."))
    message: int | None = Field(None, ge=1, description="The number of a message from an earlier look, to read it whole "
                                                        "with what stood around it.")
    page: int = Field(1, ge=1, le=1000, description="2 and on for more: the next matches, the stretch before, or the "
                                                    "rest of a long message.")


def _thread_of(runtime: ToolRuntime) -> str | None:
    """The run's own thread, by which its history file is named (``summarization._get_session_id``)."""
    thread_id = ((runtime.config or {}).get("configurable") or {}).get("thread_id")
    return str(thread_id) if thread_id else None


def _own_history(state: Mapping[str, Any], thread_id: str | None) -> str | None:
    """The file this run's own history is in; None when nothing was compacted.

    From the compaction in the state, which on a branch made by an edit names
    the file it began with. A compaction whose text could not be saved names
    none, and the thread's own file has the ones before it.
    """
    event = state.get(EVENT_KEY)
    if not isinstance(event, Mapping):
        return None
    path = event.get("file_path") or f"{CONVERSATION_HISTORY_ROOT}/{thread_id}.md"
    try:
        path = normalise(str(path))
    except InvalidPath:
        return None
    return path if _HISTORY_FILE.fullmatch(path) else None


def _cut(text: str, size: int) -> str:
    return text if len(text) <= size else f"{text[:size].rstrip()}…"


def _who(entry: Entry, *, is_subagent: bool) -> str:
    """The speaker as the model knows it. A sub-agent's "user" is the agent that started it."""
    if entry.who == "user":
        return "Your brief" if is_subagent else "User"
    return {"agent": "You", "tool": "Result of an action", "note": "Another agent"}[entry.who]


def _shown(entry: Entry, body: str, *, is_subagent: bool) -> str:
    """One message as the model reads it."""
    sent = f", {entry.sent_at:%d %B %Y %H:%M}" if entry.sent_at and entry.who == "user" else ""
    extra = "".join(f"\n(open with view_image: {path})" for path in entry.media if path.startswith("/"))
    return f"[{entry.number}] {_who(entry, is_subagent=is_subagent)}{sent}: {body}{extra}"


def _quote(text: str) -> str:
    """The words as the user read them: without the ids an answer cites its sources by."""
    return _cut(_CITATION.sub("", text).strip(), _QUOTE_CHARS)


def _quotes(entries: Sequence[tuple[Entry, str]], *, is_subagent: bool) -> dict[str, Any]:
    """What the user is shown: the words people and agents said. Of a tool's result only that there was one."""
    return {"compacted": True, "passages": [
        {
            "who": "note" if entry.who == "user" and is_subagent else entry.who,
            "when": entry.sent_at.isoformat() if entry.sent_at else None,
            "text": "" if entry.who == "tool" else _quote(quoted),
        }
        for entry, quoted in entries[:_QUOTES]
    ]}


def _found(entries: Sequence[Entry], words: str, page: int, *, is_subagent: bool) -> tuple[str, dict[str, Any]]:
    """The places where ``words`` were used, a page at a time."""
    hits = search(entries, words)
    shown = hits[(page - 1) * _HITS:page * _HITS]
    if not shown:
        more = "Nothing more matches." if hits else (
            "None of these words were used in that part. Try others that may have been used there, once; then say "
            "that you do not find it.")
        return more, _quotes([], is_subagent=is_subagent)
    rows = "\n\n".join(
        _shown(entry, excerpt(entry.searchable, words, _HIT_CHARS, parts=_HIT_PARTS), is_subagent=is_subagent) for entry in shown)
    left = len(hits) - page * _HITS
    tail = f"\n\n{left} more on page {page + 1}." if left > 0 else ""
    return (f"{len(hits)} of {len(entries)} earlier messages, the closest first:\n\n{rows}{tail}",
            _quotes([(entry, excerpt(entry.text, words, _QUOTE_CHARS)) for entry in shown], is_subagent=is_subagent))


def _around(entries: Sequence[Entry], number: int, page: int, *, is_subagent: bool) -> tuple[str, dict[str, Any]]:
    """One message whole (a part at a time when it is long), with what stood around it."""
    if number > len(entries):
        return f"There are {len(entries)} earlier messages.", _quotes([], is_subagent=is_subagent)
    entry = entries[number - 1]
    text, start = entry.searchable, (page - 1) * _OPEN_CHARS
    part = text[start:start + _OPEN_CHARS]
    if start and not part:
        return "That message has no more.", _quotes([], is_subagent=is_subagent)
    left = f"\n\nIt goes on: page {page + 1}." if len(text) > start + _OPEN_CHARS else ""
    whole = _shown(entry, part, is_subagent=is_subagent) + left
    if page > 1:
        return f"The message began before this: page {page - 1}.\n\n{whole}", _quotes([(entry, part)], is_subagent=is_subagent)
    rows = [
        whole if other is entry else _shown(other, _cut(other.searchable, _NEIGHBOUR_CHARS), is_subagent=is_subagent)
        for other in entries[max(0, number - 3):number + 2]
    ]
    return "\n\n".join(rows), _quotes([(entry, entry.text)], is_subagent=is_subagent)


def _stretch(entries: Sequence[Entry], page: int, *, is_subagent: bool) -> tuple[str, dict[str, Any]]:
    """A stretch of the history in the order it was said; page 1 is its end, the newest."""
    pages: list[list[Entry]] = [[]]
    size = 0
    for entry in reversed(entries):
        length = min(len(entry.searchable), _MESSAGE_CHARS)
        if pages[-1] and size + length > _READ_CHARS:
            pages.append([])
            size = 0
        pages[-1].append(entry)
        size += length
    if page > len(pages):
        return "There is nothing before that.", _quotes([], is_subagent=is_subagent)
    shown = pages[page - 1][::-1]
    rows = "\n\n".join(
        _shown(entry, _cut(entry.searchable, _MESSAGE_CHARS), is_subagent=is_subagent) for entry in shown)
    tail = f"\n\nWhat was said before this is on page {page + 1}." if page < len(pages) else ""
    said = [(entry, entry.text) for entry in reversed(shown) if entry.who != "tool" and entry.text]
    return f"{rows}{tail}", _quotes(said, is_subagent=is_subagent)


def build_look_back_tool(*, files: ConversationFiles, is_subagent: bool) -> StructuredTool:
    """``look_back`` over the history of the run's own thread."""

    async def _look_back(
        runtime: ToolRuntime, words: str = "", message: int | None = None, page: int = 1,
    ) -> tuple[str, dict[str, Any]]:
        thread_id = _thread_of(runtime)
        path = _own_history(runtime.state or {}, thread_id)
        if path is None:
            return _NOT_COMPACTED, {"compacted": False, "passages": []}
        raw = await files.read_bytes(path)
        entries = await asyncio.to_thread(read_history, raw.decode("utf-8", "replace")) if raw else []
        logger.info(
            "looked_back", "The agent looked into the compacted part of its conversation",
            conversation_id=files.conversation_id, thread_id=thread_id, messages=len(entries),
            by="words" if words.strip() else "message" if message else "position",
        )
        if not entries:
            return _NOT_KEPT, _quotes([], is_subagent=is_subagent)
        if message is not None:
            return _around(entries, message, page, is_subagent=is_subagent)
        if words.strip():
            return await asyncio.to_thread(_found, entries, words, page, is_subagent=is_subagent)
        return _stretch(entries, page, is_subagent=is_subagent)

    return StructuredTool.from_function(
        coroutine=_look_back, name=LOOK_BACK_TOOL_NAME, description=_DESCRIPTION, args_schema=_LookBackArgs,
        infer_schema=False, response_format="content_and_artifact",
    )


__all__ = ["LOOK_BACK_TOOL_NAME", "build_look_back_tool"]
