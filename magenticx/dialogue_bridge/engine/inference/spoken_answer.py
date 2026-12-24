"""What "Read aloud" says for an answer: the answer itself, as it would be said.

An answer's stored text (``messages.content``) is everything the agent wrote
in the run, including the progress notes it wrote between its steps ("I'll try
a more specific search…") — the chat folds those into the "Worked for …" row
and shows only what comes after the last step as the answer
(``agentic_ui`` ``lib/workedRow.ts``: ``splitWorkedBlocks``). Reading the notes
aloud made the user sit through the agent's working.

So :func:`answer_text` takes the answer's own text from its stored AG-UI events
(``messages.raw_events``): the top-level text after the last step — a thought or
a tool call, the same steps the row folds. An answer with no step (a plain
reply) is all its text; one with no events (older rows) falls back to
``content``.

:func:`speakable` then makes it fit for a voice. What only makes sense to the eye
is passed over, and the reading goes on after it: fenced blocks (code, Mermaid
diagrams, charts), tables, display formulas, rules, HTML tags and emoji. An
address is never read out: a link reads as its text, an image as its
description, and a bare URL, a citation marker (``[src:ab12cd]``) and Markdown
punctuation are dropped. The browser has the same rules for voice mode
(``agentic_ui`` ``voiceTurns.ts``: ``withoutBlocks`` and ``speakableText``);
change them together.

:func:`capped` bounds a very long answer at a sentence end and says so.

Pure functions; the route calls them before the speech request.
"""
from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

#: Events that start a step: a thought or a tool call. Text before the last one
#: is the agent's working, folded into the "Worked for …" row.
_STEP_TYPES = frozenset({
    "THINKING_START", "THINKING_TEXT_MESSAGE_START", "REASONING_START", "REASONING_MESSAGE_START",
    "TOOL_CALL_START",
})
#: Custom events that are steps too: a sub-agent's or a background task's.
_STEP_NAMES = frozenset({"SUBAGENT_EVENT", "TASK_LAUNCHED", "TASK_SETTLED_INLINE"})
_TEXT_TYPES = frozenset({"TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK"})

#: A fence opens a block nobody can listen to; the same mark, at least as long, closes it.
_FENCE = re.compile(r"^[\s>]*(`{3,}|~{3,})(.*)$")
_TABLE_ROW = re.compile(r"^[\s>]*\|")
_RULE = re.compile(r"^\s*([-*_])(?:\s*\1){2,}\s*$")
#: ``$$…$$`` (the only dollars the chat renders as math), ``\[…\]`` and ``\(…\)``; an unclosed one runs to the end.
_MATH = re.compile(r"\$\$(.*?)\$\$|\$\$.*\Z|\\\[.*?\\\]|\\\(.*?\\\)", re.DOTALL)
#: A formula this short with nothing but plain symbols can be said ("E = mc^2").
_SAYABLE_MATH = re.compile(r"[^\\{}\n]{1,40}")

_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)")
_AUTOLINK = re.compile(r"<https?://[^>\s]+>")
_URL = re.compile(r"\b(?:https?://|www\.)[^\s<>()\[\]]+", re.IGNORECASE)
_CITATION = re.compile(r"\[(?:src:|\^)[^\]]*\]")
_HTML = re.compile(r"<!--.*?-->|</?[a-z][^<>]*>", re.IGNORECASE | re.DOTALL)
_BULLET = re.compile(r"^(\s*)(?:[-*+•]\s+)?(?:\[[ xX]\]\s+)?", re.MULTILINE)
_MARKS = re.compile(r"(\*\*|__|~~|`+|^#{1,6}\s+|^\s*>\s?)", re.MULTILINE)
_EMPHASIS = re.compile(r"(^|[^\w*])\*([^\s*][^*\n]*)\*(?![\w*])|(^|[^\w_])_([^\s_][^_\n]*)_(?!\w)", re.MULTILINE)
_EMOJI = re.compile("[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D\u20E3]")
_EMPTY_BRACKETS = re.compile(r"\(\s*\)")
_SPACES = re.compile(r"[ \t]{2,}")
_BLANKS = re.compile(r"\n{3,}")

_SENTENCE_END = re.compile(r"[.!?;…](?=\s)|\n")
_GREEK = re.compile(r"[\u0370-\u03FF\u1F00-\u1FFF]")
_REST = {"el": "Η υπόλοιπη απάντηση είναι στη συζήτηση.", "en": "The rest of the answer is in the chat."}


def _is_step(event: dict[str, Any]) -> bool:
    if event.get("type") in _STEP_TYPES:
        return True
    return event.get("type") == "CUSTOM" and event.get("name") in _STEP_NAMES


def answer_text(raw_events: Iterable[Any] | None, content: str | None) -> str:
    """The answer the chat shows below its "Worked for …" row.

    Only the top-level agent's text counts (an event with a ``namespace`` is a
    sub-agent's). ``content`` when there are no events, or no text in them.
    """
    if not raw_events:
        return content or ""
    answer: list[str] = []
    saw_text = False
    for event in raw_events:
        if not isinstance(event, dict) or event.get("namespace"):
            continue
        if _is_step(event):
            answer = []
        elif event.get("type") in _TEXT_TYPES and isinstance(event.get("delta"), str):
            answer.append(event["delta"])
            saw_text = True
    text = "".join(answer)
    return text if saw_text and text.strip() else (content or "")


def _math(match: re.Match[str]) -> str:
    formula = (match.group(1) or "").strip()
    return formula if _SAYABLE_MATH.fullmatch(formula) else ""


def _without_blocks(text: str) -> str:
    """``text`` without its fenced blocks, tables, display formulas and rules."""
    kept: list[str] = []
    fence: str | None = None
    for line in text.splitlines():
        mark = _FENCE.match(line)
        if fence is not None:
            if mark and mark.group(1).startswith(fence) and not mark.group(2).strip():
                fence = None
            continue
        # "```npm i``` installs it" is inline code on one line, not a block.
        if mark and not (mark.group(1)[0] == "`" and "`" in mark.group(2)):
            fence = mark.group(1)
        elif not _TABLE_ROW.match(line) and not _RULE.match(line):
            kept.append(line)
    return _MATH.sub(_math, "\n".join(kept))


def speakable(text: str) -> str:
    """``text`` as it should be said: nothing made for the eye, no addresses, no Markdown marks."""
    text = _without_blocks(text or "")
    text = _IMAGE.sub(lambda m: m.group(1).strip(), text)
    text = _LINK.sub(lambda m: m.group(1), text)
    text = _AUTOLINK.sub("", text)
    text = _URL.sub("", text)
    text = _CITATION.sub("", text)
    text = _HTML.sub("", text)
    text = _BULLET.sub(r"\1", text)
    text = _MARKS.sub("", text)
    text = _EMPHASIS.sub(lambda m: f"{m.group(1) or m.group(3) or ''}{m.group(2) or m.group(4)}", text)
    text = _EMOJI.sub("", text)
    text = _EMPTY_BRACKETS.sub("", text)
    text = _SPACES.sub(" ", text)
    text = re.sub(r"[ \t]+([.,;:!?])", r"\1", text)
    text = re.sub(r"[ \t]+$", "", text, flags=re.MULTILINE)
    return _BLANKS.sub("\n\n", text).strip()


def capped(text: str, limit: int) -> str:
    """``text`` up to ``limit`` characters, ended at a sentence and followed by where the rest is."""
    if len(text) <= limit:
        return text
    ends = [match.end() for match in _SENTENCE_END.finditer(text, limit // 2, limit)]
    head = text[: ends[-1] if ends else limit].rstrip()
    return f"{head}\n{_REST['el' if _GREEK.search(head) else 'en']}"


__all__ = ["answer_text", "capped", "speakable"]
