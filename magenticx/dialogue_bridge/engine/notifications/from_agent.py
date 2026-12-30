"""What an agent tells its user's phones itself, while it works (``notify_user``).

It joins the same outbox as every other notification (``produce.notify``), as
the kind ``from_agent`` with the agent's own short text. The agents service
only carries the call: whose answer it is, the limit and whether there is
anybody to tell are decided here, and the agent is told the outcome, so it
never says it notified someone it did not.
"""
from __future__ import annotations

import hashlib
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, NotificationTable
from engine.agents.catalog import get_agent_by_id, is_hidden_agent
from engine.conversations.manage import answer_in_progress
from engine.notifications.produce import notify
from engine.notifications.texts import agent_text
from schema import NotifyUserIn, NotifyUserOut

#: What one answer may send, its pauses included. A limit in the prompt alone would be a wish.
MAX_PER_ANSWER = 3


def may_notify_user(conversation: ConversationTable, agent: Any) -> bool:
    """Whether this conversation's agent may notify its user: a chat's or a schedule's.

    Not in a builder's trial, which is never told of, and not an agent that runs
    behind a command.
    """
    return not conversation.is_trial and not is_hidden_agent(agent)


async def notify_from_agent(db: AsyncSession, conversation_id: str, body: NotifyUserIn) -> NotifyUserOut:
    """Queue what the agent answering ``body.run_id`` says, or tell it why not.

    The same tool call is told once, whatever is replayed. The caller commits,
    which also lets the answer's next call go on.
    """
    run, conversation = await answer_in_progress(db, body.user_id, conversation_id, body.run_id, lock=True)
    agent = await get_agent_by_id(run.agent_id) if run.agent_id else None
    if not may_notify_user(conversation, agent):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not available in this conversation.")
    message = agent_text(body.message)
    if not message:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "The message has nothing to read.")

    # A provider's id for a call may be of any length; the key's column is not.
    dedup_key = f"run:{run.id}:told:{hashlib.sha256(body.tool_call_id.encode()).hexdigest()}"
    if await db.scalar(select(NotificationTable.id).where(NotificationTable.dedup_key == dedup_key)):
        return NotifyUserOut(status="queued")
    told = await db.scalar(
        select(func.count()).select_from(NotificationTable).where(
            NotificationTable.user_id == body.user_id,
            NotificationTable.kind == "from_agent",
            NotificationTable.target_id == run.id,
        )
    )
    if (told or 0) >= MAX_PER_ANSWER:
        return NotifyUserOut(status="limit")
    refused = await notify(
        db,
        user_id=body.user_id,
        kind="from_agent",
        target_kind="run",
        target_id=run.id,
        conversation_id=conversation.id,
        schedule_id=run.scheduled_task_id,
        dedup_key=dedup_key,
        message=message,
    )
    return NotifyUserOut(status=refused or "queued")
