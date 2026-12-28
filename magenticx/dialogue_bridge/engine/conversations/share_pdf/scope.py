"""Which messages a conversation PDF holds, and how they become the document's blocks.

The export scope (the whole visible branch, up to a message, or one answer
with its question), each answer's runs joined into one block with a quiet
line where a background task finished, and the file name.
"""
from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

from core.database import ConversationTable, MessageTable
from engine.conversations.conversations import build_message_lineage, is_shareable

PdfExportMode = Literal["full", "branch", "message"]


#: Starts a line that is a background task's end inside an answer, drawn as a
#: quiet note. A control character that `_text_of` removes from every message,
#: so only the export itself can start a note. Not a whitespace character
#: (`\x1c` to `\x1f` are, and `lstrip()` would eat the mark before it is seen).
_NOTICE_MARK = "\x0e"


def _messages_from_branch_path(messages: Iterable[MessageTable], branch_path: list[str] | None) -> list[MessageTable]:
    if not branch_path:
        return []

    by_id = {message.id: message for message in messages}
    selected: list[MessageTable] = []
    expected_parent_id: str | None = None
    for message_id in branch_path:
        message = by_id.get(message_id)
        if message is None or message.parent_message_id != expected_parent_id:
            return []
        selected.append(message)
        expected_parent_id = message.id
    return selected


def select_scoped_messages(
    conversation: ConversationTable,
    message_id: str,
    mode: PdfExportMode,
    branch_path: list[str] | None = None,
) -> list[MessageTable]:
    branch = build_message_lineage(conversation.messages, message_id)
    if not branch:
        return []
    if mode == "full":
        visible_branch = _messages_from_branch_path(conversation.messages, branch_path)
        if visible_branch and message_id in {message.id for message in visible_branch}:
            return visible_branch
        return branch
    if mode == "message":
        return _answer_with_question(branch)
    return branch


def _is_notice(message: MessageTable) -> bool:
    """A background task's wake-up row: a ``user`` row in the tree, never the user's words."""
    return message.kind == "task_notification"


def _answer_with_question(branch: list[MessageTable]) -> list[MessageTable]:
    """The answer that ends at the branch's last message, whole, with the question it answers.

    An orchestrator with background tasks answers in several runs (its reply,
    then one reply per finished task, each after a task notice); the chat shows
    them as one answer whose action bar sits on the last one. Exporting "this
    message" walks back over those runs and notices to the user's question.
    """
    start = len(branch) - 1
    while start > 0 and (branch[start - 1].sender == "ai" or _is_notice(branch[start - 1])):
        start -= 1
    if start > 0 and branch[start - 1].sender == "user":
        start -= 1
    return branch[start:]


@dataclass
class _Turn:
    """One block of the document: the user's message, or a whole answer.

    An answer's runs are joined into one block (as the chat shows them), with
    a quiet line where a background task finished between them.
    """

    sender: str
    created_at: datetime | None
    content: str
    attachments: list = field(default_factory=list)


def _notice_line(message: MessageTable) -> str:
    """"Researcher finished · 2m 14s" for a task notice, as the chat's marker reads;
    empty for a message from a task still at work, which the chat marks with nothing."""
    notice = message.task_notice if isinstance(message.task_notice, dict) else {}
    if notice.get("status") == "running":
        return ""
    name = str(notice.get("name") or "A background task").replace("-", " ").replace("_", " ").strip()
    name = name[:1].upper() + name[1:]
    verb = {"error": "failed", "cancelled": "was stopped"}.get(str(notice.get("status")), "finished")
    duration = notice.get("duration_ms")
    if isinstance(duration, (int, float)) and duration >= 0:
        seconds = int(duration // 1000)
        took = f"{seconds // 60}m {seconds % 60}s" if seconds >= 60 else f"{seconds}s"
        return f"{_NOTICE_MARK}{name} {verb} · {took}"
    return f"{_NOTICE_MARK}{name} {verb}"


def _paragraphs_from_events(message: MessageTable) -> str | None:
    """An answer's text rebuilt from its run's events, one paragraph per model call.

    Answers stored before the bridge separated model calls hold their progress
    updates and final text run together ("…sources.The first searches…"). The
    events still mark where each call's text began (``TEXT_MESSAGE_START``), so
    the paragraphs can be recovered. Only the top-level text counts (a
    sub-agent's arrives inside ``SUBAGENT_EVENT``). ``None`` when the events
    cannot vouch for the stored text.
    """
    events = getattr(message, "raw_events", None)
    if message.sender != "ai" or not isinstance(events, list):
        return None
    parts: list[str] = []
    for event in events:
        if not isinstance(event, dict):
            continue
        kind = event.get("type")
        if kind == "TEXT_MESSAGE_START":
            parts.append("")
        elif kind in ("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK"):
            if not parts:
                parts.append("")
            parts[-1] += str(event.get("delta") or "")
    rebuilt = "\n\n".join(part.strip() for part in parts if part.strip())
    stored = message.content or ""
    # Use it only when it is the same text with breaks added, nothing else.
    if not rebuilt or re.sub(r"\s+", "", rebuilt) != re.sub(r"\s+", "", stored):
        return None
    return rebuilt


def _text_of(message: MessageTable) -> str:
    """A message's text for the document: an answer's model calls as paragraphs,
    and the notice mark removed (only the export draws notes)."""
    text = _paragraphs_from_events(message) or message.content or ""
    return text.replace(_NOTICE_MARK, " ")


def conversation_turns(messages: list[MessageTable]) -> list[_Turn]:
    """The scoped messages as document blocks: each user message alone; each
    answer — consecutive assistant messages with only task notices between
    them — joined into one block."""
    turns: list[_Turn] = []
    for message in messages:
        if _is_notice(message):
            if turns and turns[-1].sender == "ai":
                turns[-1].content = f"{turns[-1].content}\n\n{_notice_line(message)}".strip()
            continue
        # A saved remote image is not a file of the answer: the document keeps
        # the Markdown image's alt text where the answer shows it, so it is not
        # listed again as an attachment.
        shareable = [
            item for item in (message.attachments or [])
            if is_shareable(item) and item.origin != "remote_image"
        ]
        last = turns[-1] if turns else None
        if message.sender == "ai" and last is not None and last.sender == "ai":
            last.content = f"{last.content}\n\n{_text_of(message)}".strip()
            last.created_at = message.created_at or last.created_at
            last.attachments.extend(shareable)
            continue
        turns.append(_Turn(message.sender, message.created_at, _text_of(message), list(shareable)))
    return turns


def conversation_pdf_filename(conversation: ConversationTable, mode: PdfExportMode) -> str:
    title = conversation.title or conversation.agent_name or "conversation"
    safe_title = re.sub(r"[^A-Za-z0-9._-]+", "-", title).strip("-._")[:80]
    safe_mode = {"full": "conversation", "branch": "up-to-message", "message": "message"}[mode]
    return f"{safe_title or 'conversation'}-{safe_mode}.pdf"

