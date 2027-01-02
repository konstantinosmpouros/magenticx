"""Which messages a conversation PDF holds, and how they become the document's turns.

The export scope (the whole visible branch, up to a message, or one answer
with its question), each answer's runs joined into one turn with a quiet line
where a background task finished, and the file name.
"""
from __future__ import annotations

import re
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Literal

from core.database import AttachmentTable, ConversationTable, MessageTable
from engine.conversations.conversations import build_message_lineage, is_shareable
from engine.conversations.share_pdf.parts import FilePart, Part, TaskEnd, TextPart, answer_parts, readable_name

PdfExportMode = Literal["full", "branch", "message"]

#: Control characters have no place in a document, and the export marks its own places in the text with some.
_CONTROLS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
#: What Windows, macOS and Android do not take in a file's name.
_NOT_IN_A_FILE_NAME = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|]+')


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
    """The messages an export holds, root first; none when the message is not of this conversation."""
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
class AttachedFile:
    """A file of the conversation, where the document shows it."""

    attachment: AttachmentTable


@dataclass
class Ending:
    """An answer that did not come to its end: the user stopped it, or it failed."""

    failed: bool


@dataclass
class Turn:
    """One block of the document: the user's message, or a whole answer.

    An answer's runs are joined into one turn (as the chat shows them), with
    a quiet line where a background task finished between them.
    """

    sender: str
    created_at: datetime | None
    agent_name: str | None = None
    parts: list[Part | AttachedFile | Ending] = field(default_factory=list)
    #: Saved copies of pictures from the web, by the address the text names them with.
    remote_pictures: dict[str, AttachmentTable] = field(default_factory=dict)
    command: str = ""
    canvas_edit: dict[str, Any] | None = None
    page_ask: dict[str, Any] | None = None

    @property
    def files(self) -> list[AttachmentTable]:
        return [part.attachment for part in self.parts if isinstance(part, AttachedFile)]


def _task_end(message: MessageTable) -> TaskEnd | None:
    """What a task notice says; nothing for a message from a task still at work, which the chat marks with nothing."""
    notice = message.task_notice if isinstance(message.task_notice, dict) else {}
    if notice.get("status") == "running":
        return None
    took = notice.get("duration_ms")
    return TaskEnd(readable_name(notice.get("name")), str(notice.get("status")),
                   took if isinstance(took, (int, float)) and took >= 0 else None)


def _clean(text: str) -> str:
    return _CONTROLS.sub(" ", text)


def _message_parts(message: MessageTable) -> list[Part | AttachedFile | Ending]:
    """A message's parts, each file it carries in the place the run showed it, the others after the text."""
    if message.sender == "ai":
        parts = [replace(part, text=_clean(part.text)) if isinstance(part, TextPart) else part for part in answer_parts(message)]
    else:
        text = _clean(message.content or "")
        parts = [TextPart(text)] if text.strip() else []
    # A file the agent never presented stays the owner's (``is_shareable``); a saved remote
    # picture is drawn where the text names it, never listed as a file.
    waiting = [item for item in message.attachments or [] if is_shareable(item) and item.origin != "remote_image"]
    placed: list[Part | AttachedFile | Ending] = []
    for part in parts:
        if isinstance(part, FilePart):
            known = next((item for item in waiting if item.source_path == part.path), None)
            if known is not None:
                waiting.remove(known)
                placed.append(AttachedFile(known))
                continue
        placed.append(part)
    placed += [AttachedFile(item) for item in waiting]
    if message.sender == "ai" and (message.is_error or message.streaming_status in ("failed", "cancelled")):
        placed.append(Ending(failed=message.streaming_status != "cancelled"))
    return placed


def conversation_turns(messages: list[MessageTable]) -> list[Turn]:
    """The scoped messages as the document's turns: each user message alone; each
    answer — consecutive assistant messages with only task notices between
    them — joined into one."""
    turns: list[Turn] = []
    for message in messages:
        last = turns[-1] if turns else None
        if _is_notice(message):
            end = _task_end(message)
            if end is not None and last is not None and last.sender == "ai":
                last.parts.append(end)
            continue
        if message.sender != "ai" or last is None or last.sender != "ai":
            last = Turn(message.sender, message.created_at)
            turns.append(last)
        last.created_at = message.created_at or last.created_at
        last.agent_name = message.agent_name or last.agent_name
        last.parts += _message_parts(message)
        last.remote_pictures |= {
            item.source_url: item for item in message.attachments or [] if item.origin == "remote_image" and item.source_url
        }
        if message.sender != "ai":
            last.command = str((message.command or {}).get("name") or "") if isinstance(message.command, dict) else ""
            last.canvas_edit = message.canvas_edit if isinstance(message.canvas_edit, dict) else None
            last.page_ask = message.page_ask if isinstance(message.page_ask, dict) else None
    return turns


def conversation_pdf_filename(conversation: ConversationTable, mode: PdfExportMode) -> str:
    """The conversation's title as a file name, in its own letters: a Greek title stays Greek."""
    title = _NOT_IN_A_FILE_NAME.sub(" ", conversation.title or conversation.agent_name or "")
    name = " ".join(title.split())[:80].strip(" .") or "conversation"
    return name + {"full": "", "branch": "-up-to-message", "message": "-message"}[mode] + ".pdf"

