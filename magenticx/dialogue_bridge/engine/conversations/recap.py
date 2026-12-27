"""``Where we left off``: a short recap when an old conversation is opened again.

The UI asks for it once per opening. It is a side question the platform asks
itself (:func:`~engine.conversations.side_questions.ask_about`), so it is one
call on the user's own key, and only when it is worth one: a day after the last
message, on a conversation too long to take in at a glance, with nothing
running. It is kept on the message it follows (``messages.recap``) and shown
again from there; a new message has none yet, so it goes by itself.
"""
from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, status
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageTable
from engine.conversations.side_questions import ask_about, conversation_text
from engine.conversations.titles import branch_messages

#: How long after the last message a conversation gets a recap (the UI's ``RECAP_AFTER_MS``).
RECAP_AFTER = timedelta(hours=24)
#: Shorter than this, reading the conversation is as quick as reading a recap.
RECAP_MIN_CHARS = 1_500
#: The end of the conversation a recap is written from: about 6,000 tokens.
RECAP_SOURCE_MAX_CHARS = 24_000
#: One or two sentences; anything longer is cut.
RECAP_MAX_CHARS = 600
#: ``messages.recap`` of a recap the user closed: none is shown or written there again.
_CLOSED = ""

_QUESTION = (
    "I am opening this conversation again after some time. Where did we leave off? "
    "Answer in one or two short sentences, 30 words at most in all: the last thing done, in a few words, "
    "then what waits for me or comes next. When nothing waits, stop after the first; offer nothing. "
    "Speak to me directly, as the agent of the conversation. No heading, no list, no greeting. "
    "Write in the language I use in the conversation, whatever the language of this question."
)


def _utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def recap_conversation(
    db: AsyncSession, user_id: str, conversation: ConversationTable, leaf_message_id: str
) -> str | None:
    """The recap of the branch ending at ``leaf_message_id``, or ``None`` when it gets none.

    The conversation is the caller's own, loaded with its messages. Nobody
    asked for it, so what stops it (a provider that is off, a failed call) is
    logged where it happens and never an error here.
    """
    branch = branch_messages(list(conversation.messages or []), leaf_message_id)
    leaf = branch[-1]
    if leaf.recap is not None:
        return leaf.recap or None
    if conversation.is_private or conversation.active_assistant_message_id:
        return None
    if _utc_now() - (leaf.streaming_completed_at or leaf.created_at) < RECAP_AFTER:
        return None
    text = conversation_text(branch, RECAP_SOURCE_MAX_CHARS)
    if text is None or len(text) < RECAP_MIN_CHARS:
        return None
    try:
        recap = await ask_about(db, user_id, conversation, text, _QUESTION)
    except HTTPException:
        return None
    if len(recap) > RECAP_MAX_CHARS:
        recap = recap[:RECAP_MAX_CHARS].rstrip() + "…"
    # Not over a recap another screen got, or closed, meanwhile.
    await _keep(db, conversation.id, leaf.id, recap, only_new=True)
    return recap


async def close_recap(db: AsyncSession, conversation_id: str, message_id: str) -> None:
    """The user closed the recap after ``message_id``: it stays away, on every device. ``404`` for no such message."""
    if not await _keep(db, conversation_id, message_id, _CLOSED):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found in this conversation.")


async def _keep(
    db: AsyncSession, conversation_id: str, message_id: str, recap: str, *, only_new: bool = False
) -> bool:
    """Write ``messages.recap``; whether a row took it. ``updated_at`` stays: the message did not change."""
    query = update(MessageTable).where(
        MessageTable.id == message_id, MessageTable.conversation_id == conversation_id)
    if only_new:
        query = query.where(MessageTable.recap.is_(None))
    result = await db.execute(query.values(recap=recap, updated_at=MessageTable.updated_at))
    await db.commit()
    return bool(result.rowcount)
