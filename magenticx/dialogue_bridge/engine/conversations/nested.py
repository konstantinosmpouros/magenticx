"""Nested conversations: ``/btw`` opens one beside the conversation it is typed in.

A nested conversation is an ordinary one, kept and continued like any other,
that belongs to another: the sidebar lists it under that one, and it is hidden,
saved and deleted with it. Its agent knows what was said there up to the
message it was opened at, an answer still being written included; the parent
never sees what is said in the nested one. One level only.

Nothing of the parent is copied into its messages. The parent's branch goes in
front of the nested conversation's own messages when a run is sent the full
history (:func:`parent_history`, from ``runs/run_request.py``); from then on the
agent's own checkpoint holds it. The parent's files and citation sources are
copied, as for a fork, and its uploads are read from its rows (``inputs.py``).
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable
from engine.conversations.file_branches import FileBranch, branch_of_path
from engine.conversations.sources import copy_conversation_files, copy_conversation_sources
from engine.conversations.titles import branch_messages
from engine.inference.history import serialise_message_with_images_for_agent, with_interjections
# The module, not the name: it loads run_request, which loads this one.
import engine.inference.runs.manager as run_manager
from engine.inference.steering import interjections_by_answer
from schema import NestedIn
from utils.validators import validate_convId_full

#: A running answer's share of the history, and its tool calls: what each asked
#: for, and the start of what came back.
PROGRESS_MAX_CHARS = 12_000
TOOL_ARGS_MAX_CHARS = 300
TOOL_RESULT_MAX_CHARS = 1_500

_BESIDE = (
    "<side_conversation>\n"
    "Everything above is another conversation of ours, given to you as background. It goes on there without you: "
    "do not continue its work or finish what it left open unless I ask for it here. "
    "What follows is a separate conversation beside it, and nothing said here reaches it.\n"
    "</side_conversation>"
)

_STARTED = (
    "<started_conversation>\n"
    "Everything above is another conversation of ours, given to you as background. There you started this separate "
    "conversation, to do on its own what the next message asks. It goes on there without you: do not continue its "
    "other work. When you finish here, your answer is given back there once, so make it complete on its own.\n"
    "</started_conversation>"
)


@dataclass(frozen=True)
class NestedPlace:
    """Where a nested conversation is opened: what it takes from its parent."""

    parent_id: str
    message_id: str
    is_private: bool
    approval_mode: str | None
    files: FileBranch
    answers: list[str]


async def find_place(db: AsyncSession, user_id: str, nested_in: NestedIn) -> NestedPlace:
    """The place ``nested_in`` names, in a conversation of ``user_id``'s own.

    ``404`` when it is not theirs or does not hold the message, ``409`` when it
    is a nested conversation itself.
    """
    parent = await validate_convId_full(user_id, nested_in.conversationId, db)
    if parent.nested_parent_id is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail="A nested conversation cannot hold another one.")
    branch = branch_messages(list(parent.messages), nested_in.messageId)
    return NestedPlace(
        parent_id=parent.id,
        message_id=nested_in.messageId,
        is_private=parent.is_private,
        approval_mode=parent.approval_mode,
        files=branch_of_path(branch),
        answers=[message.id for message in branch if message.sender == "ai"],
    )


async def copy_parent_files(user_id: str, conversation_id: str, place: NestedPlace) -> None:
    """Give a new nested conversation its parent's files and citation sources (best-effort, like a fork's)."""
    await asyncio.gather(
        copy_conversation_files(user_id, place.parent_id, conversation_id, branch=place.files, answers=place.answers),
        copy_conversation_sources(user_id, place.parent_id, conversation_id),
    )


async def touch_parent(db: AsyncSession, conversation: ConversationTable) -> None:
    """A nested conversation in use keeps its parent in use: it moves up the list with it,
    and is not archived as left alone. Not committed: the caller commits."""
    if conversation.nested_parent_id is None:
        return
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conversation.nested_parent_id)
        .values(updated_at=datetime.now(timezone.utc).replace(tzinfo=None),
                last_message_at=ConversationTable.last_message_at)
        .execution_options(synchronize_session=False)
    )


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def progress_text(events: list[dict[str, Any]]) -> str:
    """A running answer so far, in order: what the agent wrote and the tools it called.

    Only the main agent's own steps, its thoughts left out. The newest steps
    are kept when it is too long: they are what "what are you doing?" asks about.
    """
    steps: list[str] = []
    calls: dict[str, int] = {}
    for event in events:
        event_type = event.get("type")
        call_id = str(event.get("toolCallId") or "")
        if event_type in ("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK"):
            steps.append(str(event.get("delta") or "").strip())
        elif event_type == "TOOL_CALL_START":
            calls[call_id] = len(steps)
            steps.append(f"[used the tool {event.get('toolCallName') or 'tool'}]")
        elif event_type == "TOOL_CALL_ARGS" and call_id in calls:
            steps[calls[call_id]] += f" with {_cut(str(event.get('delta') or ''), TOOL_ARGS_MAX_CHARS)}"
        elif event_type == "TOOL_CALL_RESULT" and call_id in calls:
            steps[calls[call_id]] += f"\n→ {_cut(str(event.get('content') or ''), TOOL_RESULT_MAX_CHARS)}"
    text = "\n".join(step for step in steps if step)
    return text if len(text) <= PROGRESS_MAX_CHARS else "…" + text[-PROGRESS_MAX_CHARS:].lstrip()


async def parent_history(
    db: AsyncSession, conversation: ConversationTable, *, include_input_paths: bool
) -> list[dict[str, Any]]:
    """What goes in front of a nested conversation's own messages; empty for any other conversation.

    The parent's branch up to the message it was opened at, then a line saying
    where that ends. An answer still being written is given as far as it is.
    """
    if conversation.nested_parent_id is None or conversation.nested_message_id is None:
        return []
    parent = await validate_convId_full(conversation.user_id, conversation.nested_parent_id, db)
    branch = branch_messages(list(parent.messages), conversation.nested_message_id)
    history: list[dict[str, Any]] = []
    for message in branch:
        live = run_manager.inference_run_manager.live_events(message.id)
        if live is None:
            history.append(serialise_message_with_images_for_agent(message, include_input_paths=include_input_paths))
        else:
            history.append({"role": "ai", "content":
                            f"(I am still working on this answer there. So far:)\n{progress_text(live) or '(nothing yet)'}"})
    interjections = await interjections_by_answer(db, [message.id for message in branch if message.sender == "ai"])
    history = with_interjections(branch, history, interjections, include_input_paths=include_input_paths)
    # An answer that failed or was stopped before its first word says nothing.
    said = [entry for entry in history if entry["content"] or entry["role"] == "user"]
    return [*said, {"role": "user", "content": _STARTED if conversation.started_by_message_id else _BESIDE}]
