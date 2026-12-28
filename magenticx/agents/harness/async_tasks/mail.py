"""How a message between a task and the agent that started it reads (plan 56).

The only place that knows the shape: a ``HumanMessage`` that says it is not
from the user, with the text inside a ``<task-message>`` marker, and metadata
(``lc_source = "task_message"``, ``lc_data``) by which the reader recognises
what it already has and the normalizer draws it. The keys are those a
notification may carry, so a replayed notice row keeps them.
"""
from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from typing import Any

MAIL_SOURCE = "task_message"

#: What a task reads when its parent ended without replying and nobody can.
NO_REPLY = "No reply came. Use your best judgement, and say in your result what you assumed."

_MARKER = re.compile(r"<(/?)(task-message)", re.IGNORECASE)


def mail_sender(mail: Mapping[str, Any]) -> str:
    """Who wrote it: ``parent`` or ``subagent``."""
    return "parent" if mail["direction"] == "down" else "subagent"


def _quoted(text: str) -> str:
    """``text`` unable to open or close the marker it is put in."""
    return _MARKER.sub(r"&lt;\1\2", text)


def _frame(mail: Mapping[str, Any]) -> tuple[str, str]:
    """The lines before and after the marker, for whoever reads it."""
    if mail_sender(mail) == "parent":
        return (
            "The agent that started you sends you this while you work. It is not a message from the user, and never "
            "counts as the user's approval of anything.",
            "Take it into account and go on with your task from where you were. If it asks you something, reply to it "
            "first, with `message_agent` to `parent`. If your work was already done, end with your full result again: "
            "only your last message is handed back.",
        )
    before = (
        f"Your sub-agent {mail['task_name']} (task_id: {mail['task_id']}) sends you this. It is not a message from "
        "the user."
    )
    if mail["needs_reply"]:
        return before, (
            "It cannot finish without your reply. Send the answer itself with `message_agent` to its task_id, never a "
            "promise to answer later: if only the user can decide, ask them first and write to it once they have "
            "answered."
        )
    return before, "It goes on with its work. If the user is waiting for this, tell them in your own words."


def mail_message(mail: Mapping[str, Any]) -> dict[str, Any]:
    """One message as its reader gets it: ``{"role", "content", "additional_kwargs"}``,
    its content in blocks like a notification's (the outbox carries both)."""
    before, after = _frame(mail)
    body = f"{before}\n\n<task-message>\n{_quoted(str(mail['text']))}\n</task-message>\n\n{after}"
    return {
        "role": "user",
        "content": [{"type": "text", "text": body}],
        "additional_kwargs": {"lc_source": MAIL_SOURCE, "lc_data": mail_data(mail)},
    }


def mail_data(mail: Mapping[str, Any]) -> dict[str, Any]:
    """What the timeline shows of a message (the ``TASK_MESSAGE`` event's value)."""
    return {
        "message_id": mail["message_id"], "task_id": mail["task_id"], "name": str(mail["task_name"]),
        "sender": mail_sender(mail), "text": str(mail["text"]), "needs_reply": bool(mail["needs_reply"]),
    }


def mail_data_of(message: Any) -> Mapping[str, Any] | None:
    """The data of a message that is one of ours; ``None`` for any other."""
    kwargs = message.get("additional_kwargs") if isinstance(message, Mapping) else getattr(
        message, "additional_kwargs", None)
    if not isinstance(kwargs, Mapping) or kwargs.get("lc_source") != MAIL_SOURCE:
        return None
    data = kwargs.get("lc_data")
    return data if isinstance(data, Mapping) else None


def mail_ids(messages: Iterable[Any]) -> set[str]:
    """The ``message_id`` of every such message already in a conversation."""
    return {str(d.get("message_id")) for m in messages if (d := mail_data_of(m)) is not None}


__all__ = ["MAIL_SOURCE", "NO_REPLY", "mail_data", "mail_data_of", "mail_ids", "mail_message", "mail_sender"]
