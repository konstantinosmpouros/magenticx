"""Allow for this chat: the tools a person let run without asking in one conversation.

An approval card can allow its tool for the rest of the conversation, its
sub-agents and background tasks included, and the composer's Approvals panel
takes one back. The list is on the conversation (``conversations.allowed_tools``)
and in its live policy (``engine/agents/approval_modes.py``), which the agent
reads before every model call.

**Which tool** is read from the pending approval itself (``offered_chat_allow``),
never from the client. A card without the offer (a guarded connector tool, a
question) is refused, and the agents service lets neither through whatever the
list says.

**Order.** Allowing is stored before the approval is sent on, so it holds from
the agent's next model call, and undone when the approval is refused. Taking
back is told to the running agent before it is stored, and fails when that
cannot be done: a tool must not go on running unasked after the panel said it
was removed.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from core.database import ConversationTable, MessageTable
from core.logging import get_logger
from engine.agents.approval_modes import live_policy, run_mode
from engine.conversations.live_rows import tell_screens
from engine.inference.channel import publish_conversations
from engine.inference.hitl import ResumeOutcome
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.records import request_run_resume

logger = get_logger(__name__)

#: Far above what a chat needs; a full list refuses the next tool.
MAX_ALLOWED_TOOLS = 100


async def _locked(db: AsyncSession, user_id: str, conversation_id: str) -> ConversationTable:
    """The person's conversation with its row locked, so two changes to the list never cross."""
    conversation = await db.scalar(
        select(ConversationTable)
        .where(
            ConversationTable.id == conversation_id,
            ConversationTable.user_id == user_id,
            ConversationTable.is_trial.is_(False),
        )
        .options(selectinload(ConversationTable.agent))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if conversation is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return conversation


async def _store(db: AsyncSession, conversation: ConversationTable, tools: list[str]) -> None:
    """Write the list; the conversation keeps its place in the sidebar."""
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conversation.id)
        .values(
            allowed_tools=tools or None,
            updated_at=ConversationTable.updated_at,
            last_message_at=ConversationTable.last_message_at,
        )
        .execution_options(synchronize_session=False)
    )
    await db.refresh(conversation, ["allowed_tools"])


async def _publish(db: AsyncSession, conversation: ConversationTable, tools: list[str]) -> bool:
    """Tell the running agent; the mode is the running answer's own when no live value is left."""
    scheduled_task_id = await db.scalar(
        select(MessageTable.scheduled_task_id).where(MessageTable.id == conversation.active_assistant_message_id)
    )
    mode = await run_mode(db, conversation, scheduled_task_id)
    return await live_policy.publish_allowed(conversation.id, tools, mode=mode)


async def _tell(conversation: ConversationTable) -> None:
    """Show the list on every screen of the person. A private chat is in no list, so its own stream carries it."""
    row = await tell_screens(conversation)
    if row.isPrivate:
        await publish_conversations(conversation.id, [row])


async def allow_tool(db: AsyncSession, user_id: str, conversation_id: str, key: str) -> bool:
    """Let the tool ``key`` run without asking in the conversation. Commits; False when it already did."""
    conversation = await _locked(db, user_id, conversation_id)
    tools = list(conversation.allowed_tools or [])
    added = key not in tools
    if added and len(tools) >= MAX_ALLOWED_TOOLS:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Too many tools are allowed in this chat.")
    if added:
        tools.append(key)
        await _store(db, conversation, tools)
    await db.commit()
    await _publish(db, conversation, tools)
    if added:
        await _tell(conversation)
        logger.info("chat_tool_allowed", "A tool no longer asks in a conversation",
                    conversation_id=conversation_id, tool=key, allowed=len(tools))
    return added


async def take_back_tool(db: AsyncSession, user_id: str, conversation_id: str, key: str) -> list[str]:
    """Make the tool ``key`` ask again in the conversation; returns what is still allowed. Commits."""
    conversation = await _locked(db, user_id, conversation_id)
    before = list(conversation.allowed_tools or [])
    tools = [tool for tool in before if tool != key]
    if not await _publish(db, conversation, tools):
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Could not reach the agent. Try again.")
    if tools != before:
        await _store(db, conversation, tools)
    await db.commit()
    if tools != before:
        await _tell(conversation)
        logger.info("chat_tool_taken_back", "A tool asks again in a conversation",
                    conversation_id=conversation_id, tool=key, allowed=len(tools))
    return tools


async def resume_run_allowing_tool(
    db: AsyncSession, user_id: str, run: MessageTable, resume_payload: dict[str, Any]
) -> ResumeOutcome:
    """Approve a run's paused calls and allow their tool for the chat."""
    key = inference_run_manager.offered_chat_allow(run.id, str(resume_payload["interrupt_id"]))
    if key is None:
        return ResumeOutcome.NOT_OFFERED
    added = await allow_tool(db, user_id, run.conversation_id, key)
    outcome = await request_run_resume(run, resume_payload)
    if added and not outcome.accepted:
        await take_back_tool(db, user_id, run.conversation_id, key)
    return outcome


__all__ = ["MAX_ALLOWED_TOOLS", "allow_tool", "resume_run_allowing_tool", "take_back_tool"]
