"""Approval modes (plan 39 A2): which mode a run starts in, and the live value the agent reads.

A conversation runs in one of four modes, most careful first:

``always_ask`` · ``ask_changes`` · ``ask_selected`` · ``autopilot``

* **A chat run** starts in its conversation's mode; a conversation that never
  had one starts in **the mode the person last used** (``user_preferences.
  last_approval_mode``), else ``ask_changes``. Switching the mode of a
  conversation also becomes the person's last mode, so the next new chat
  starts there.
* **A scheduled task's run** starts in the mode chosen for the task.
* **The live value.** The agents service decides every tool call from the mode
  pinned before each model step, read from Redis ``approval:{conversation_id}``
  (``{"mode": …, "gates": {tool key: ask first}, "allowed": [tool key]}``), else
  from the run context.
  This module writes that key at run start, when the person switches mode, and
  when they change an "Ask first" gate of an agent that is running, and when
  they allow a tool for the chat or take it back (``allowed``,
  ``engine/inference/chat_allows.py``) — so a
  change reaches the running agent at its next step. Every write is best effort:
  Redis down only means the run keeps the mode it started with.
"""
from __future__ import annotations

import json
from typing import Any, Mapping, Optional, Sequence

from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.cache import LazyRedis
from core.database import AgentTable, ConversationTable, ScheduledTaskTable, UserPreferencesTable
from core.logging import get_logger
from engine.agents import tool_prefs as agent_tool_prefs

logger = get_logger(__name__)

#: Most careful first. The values cross to the agents service as they are.
APPROVAL_MODES: tuple[str, ...] = ("always_ask", "ask_changes", "ask_selected", "autopilot")
DEFAULT_APPROVAL_MODE = "ask_changes"

#: How long a live value outlives its last write: a paused run can wait for an
#: approval for a while, and the run context still has the start value after.
LIVE_TTL_SECONDS = 7 * 24 * 3600


def parse_mode(value: Any) -> Optional[str]:
    """``value`` when it names a mode, else None."""
    return value if isinstance(value, str) and value in APPROVAL_MODES else None


def redis_key(conversation_id: str) -> str:
    """The live policy of one conversation; the agents service reads the same key."""
    return f"approval:{conversation_id}"


class LiveApprovalPolicy(LazyRedis):
    """The ``approval:{conversation_id}`` keys. Every method is best effort and never raises.

    A holder with a lazily opened client, like the steering doorbell, so tests
    point it at their in-process Redis the same way.
    """

    async def publish(
        self,
        conversation_id: str,
        mode: str,
        gates: Optional[Mapping[str, bool]] = None,
        *,
        allowed: Sequence[str],
    ) -> None:
        """Make ``mode`` (and, when given, ``gates``) the conversation's live policy.

        Without ``gates`` the agent keeps the gates its run started with.
        ``allowed`` is always the conversation's whole list: a value without it
        allows nothing.
        """
        await self._write(conversation_id, {"mode": mode, **({} if gates is None else {"gates": dict(gates)})}, allowed)

    async def publish_allowed(self, conversation_id: str, allowed: Sequence[str], *, mode: str) -> bool:
        """Change only what is allowed for the chat; the live mode and gates stay.

        ``mode`` is the one to write when there is no live value. Returns whether
        a running agent will see it.
        """
        try:
            client = await self._get_client()
            raw = await client.get(redis_key(conversation_id))
        except (RedisError, OSError) as exc:
            self._failed(conversation_id, exc)
            return False
        try:
            live = json.loads(raw or "{}")
        except ValueError:
            live = {}
        kept = live if isinstance(live, dict) and parse_mode(live.get("mode")) else {"mode": mode}
        return await self._write(conversation_id, kept, allowed)

    async def _write(self, conversation_id: str, policy: Mapping[str, Any], allowed: Sequence[str]) -> bool:
        payload = {key: value for key, value in policy.items() if key != "allowed"}
        if allowed:
            payload["allowed"] = list(allowed)
        try:
            client = await self._get_client()
            await client.set(redis_key(conversation_id), json.dumps(payload), ex=LIVE_TTL_SECONDS)
        except (RedisError, OSError) as exc:
            self._failed(conversation_id, exc)
            return False
        return True

    @staticmethod
    def _failed(conversation_id: str, exc: Exception) -> None:
        logger.warning("approval_mode_publish_failed",
                       "Could not publish the live approval mode; the run keeps the one it started with",
                       conversation_id=conversation_id, error_type=type(exc).__name__)


live_policy = LiveApprovalPolicy()


async def last_mode(db: AsyncSession, user_id: str) -> str:
    """The mode the person last used, the start of a conversation that has none."""
    stored = (await db.execute(
        select(UserPreferencesTable.last_approval_mode).where(UserPreferencesTable.user_id == user_id)
    )).scalar_one_or_none()
    return parse_mode(stored) or DEFAULT_APPROVAL_MODE


async def set_last_mode(db: AsyncSession, user_id: str, mode: str) -> None:
    """Remember ``mode`` as the person's last; the caller commits."""
    row = (await db.execute(
        select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id)
    )).scalar_one_or_none()
    if row is None:
        db.add(UserPreferencesTable(user_id=user_id, last_approval_mode=mode))
    else:
        row.last_approval_mode = mode


async def conversation_mode(db: AsyncSession, conversation: ConversationTable) -> str:
    """The mode a conversation runs in: its own, else the person's last."""
    return parse_mode(conversation.approval_mode) or await last_mode(db, str(conversation.user_id))


async def run_mode(
    db: AsyncSession, conversation: ConversationTable, scheduled_task_id: Optional[str]
) -> str:
    """The mode a run starts in: a scheduled task's own, else the conversation's."""
    if scheduled_task_id:
        stored = (await db.execute(
            select(ScheduledTaskTable.approval_mode).where(ScheduledTaskTable.id == scheduled_task_id)
        )).scalar_one_or_none()
        mode = parse_mode(stored)
        if mode:
            return mode
    return await conversation_mode(db, conversation)


async def set_conversation_mode(
    db: AsyncSession, user_id: str, conversation: ConversationTable, mode: str
) -> str:
    """Switch a conversation's mode, make it the person's last, and tell a running agent.

    Commits. The live value carries the mode only: a running agent keeps the
    gates its run started with (a gate change publishes its own value).
    """
    conversation.approval_mode = mode
    await set_last_mode(db, user_id, mode)
    await db.commit()
    await db.refresh(conversation, ["allowed_tools"])
    await live_policy.publish(str(conversation.id), mode, allowed=conversation.allowed_tools or [])
    logger.info("approval_mode_switched", "Switched a conversation's approval mode",
                conversation_id=str(conversation.id), mode=mode,
                running=bool(conversation.active_assistant_message_id))
    return mode


async def publish_gates_to_running(db: AsyncSession, user_id: str, agent_id: str) -> int:
    """After an "Ask first" change, give every running conversation of this agent the new gates.

    A conversation whose agent is not running reads its gates at its next run
    anyway. Returns how many were told.
    """
    agent_slug = (await db.execute(select(AgentTable.slug).where(AgentTable.id == agent_id))).scalar_one_or_none()
    if not agent_slug:
        return 0
    running = list((await db.execute(
        select(ConversationTable).where(
            ConversationTable.user_id == user_id,
            ConversationTable.agent_id == agent_id,
            ConversationTable.active_assistant_message_id.is_not(None),
        )
    )).scalars())
    if not running:
        return 0
    config = await agent_tool_prefs.read_config(db, user_id, str(agent_slug))
    gates = config.get("approvals") or {}
    for conversation in running:
        await live_policy.publish(str(conversation.id), await conversation_mode(db, conversation), gates,
                                  allowed=conversation.allowed_tools or [])
    logger.info("approval_gates_published", "Gave running conversations the agent's new Ask-first gates",
                agent_id=agent_id, conversations=len(running))
    return len(running)


__all__ = [
    "APPROVAL_MODES",
    "DEFAULT_APPROVAL_MODE",
    "LiveApprovalPolicy",
    "conversation_mode",
    "last_mode",
    "live_policy",
    "parse_mode",
    "publish_gates_to_running",
    "redis_key",
    "run_mode",
    "set_conversation_mode",
    "set_last_mode",
]
