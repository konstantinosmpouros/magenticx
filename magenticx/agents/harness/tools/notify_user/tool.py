"""``notify_user``: a short notification on the user's phone, in the agent's own words.

The bridge does everything (``engine/notifications/from_agent.py``): it checks
whose answer this is, allows three for each answer, and knows whether there is
a phone to tell. The result says what became of it in plain words, so the agent
never tells the user that it notified them when it did not. What it writes is
never logged.
"""
from __future__ import annotations

from typing import Annotated

from langchain_core.tools import InjectedToolCallId, StructuredTool
from pydantic import BaseModel, Field

from harness.tools.conversations.client import ConversationCaller, ConversationCallError

NOTIFY_USER_TOOL_NAME = "notify_user"

#: The bridge's limit too: more than a phone shows.
MAX_CHARS = 200

_NOT_SENT = "Not sent: {why} Do not say that you notified the user{instead}."
_IN_THE_ANSWER = "; tell them in your answer"
#: What the bridge says of a call, as the agent reads it.
_OUTCOMES = {
    "queued": "On its way to the user's phone. It is not shown if they are reading this conversation now.",
    "limit": _NOT_SENT.format(
        why="the limit of 3 notifications for one answer is reached.", instead=" of this; tell them in your answer"),
    "no_phone": _NOT_SENT.format(
        why="no phone is connected. The user gets notifications after they sign in to the magenticX app on their "
            "phone and allow them.", instead=_IN_THE_ANSWER),
    "off": _NOT_SENT.format(
        why="the user has these notifications switched off (Settings, Notifications).", instead=_IN_THE_ANSWER),
}
_FAILED = _NOT_SENT.format(why="it could not be done right now. Do not try again.", instead=_IN_THE_ANSWER)


class _NotifyArgs(BaseModel):
    message: str = Field(
        min_length=1, max_length=MAX_CHARS,
        description="What the notification says: one short sentence in the user's language, clear on its own, such as "
                    "“The price dropped to €320”.",
    )
    tool_call_id: Annotated[str, InjectedToolCallId]


def build_notify_user_tool(caller: ConversationCaller) -> StructuredTool:
    """The tool for one answer; ``caller`` says whose phone it is, never the model."""

    async def _notify(message: str, tool_call_id: Annotated[str, InjectedToolCallId]) -> str:
        try:
            outcome = await caller.post("notify", {"tool_call_id": tool_call_id, "message": message})
        except ConversationCallError:
            return _FAILED
        return _OUTCOMES.get(str(outcome.get("status")), _FAILED)

    return StructuredTool.from_function(
        coroutine=_notify,
        name=NOTIFY_USER_TOOL_NAME,
        description=(
            "Send the user a push notification on their phone, now, and go on working. Use it when they asked to be "
            "told of something, or for something really important they would want to know at once. Never to say that "
            "you finished or that you need an answer: they are told that already. It shows on a locked screen, so "
            "never put codes, passwords or sensitive details in it. At most 3 for one answer. The result says "
            "whether it was sent."
        ),
        args_schema=_NotifyArgs,
    )


__all__ = ["MAX_CHARS", "NOTIFY_USER_TOOL_NAME", "build_notify_user_tool"]
