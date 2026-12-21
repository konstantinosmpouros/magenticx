"""Agent commands in the bridge (plan 50 R10): who answers a ``/workflow`` turn, and how often.

An ``agent`` command (``/workflow``) hands **one turn** to the platform agent the
agents service's command catalog names for it (the Workflow builder) — the slug
comes from the catalog row (:class:`schema.CommandOut.agent`), never from the
client and never hardcoded here. Such an agent is ``hidden``: never in the
picker, never the conversation's agent (``records.create_inference_run_record``
leaves ``conversation.agent`` alone), and it runs only:

* on a turn whose message carries its command (``messages.command``), or
* on a **follow-up** — a turn whose user message replies to one of that
  agent's own answers. The client asks for it by sending the hidden agent's id
  as ``agentId``; anything else (a new branch elsewhere, the first turn) is a
  400 like an unknown agent. The client leaves "builder mode" by sending the
  conversation's own agent again. A retry re-runs its prompt's command, or is
  a follow-up when its prompt was.

Every run on a hidden agent counts against its user's **limit for that
command** (a fixed hourly window in Redis, one counter per command —
``agentcmd:<command>:…``): the command's own ``runsPerHour`` from its catalog
row (``/research`` and ``/deep-research`` 5 each, plan 06), else
:data:`BUILDS_PER_HOUR`. A follow-up carries no command: it counts under the
command that started its answers (:func:`chain_command_name` — one agent may
answer several commands), else the agent's first command in the catalog
(:func:`engine.agents.commands.agent_command_row`). A command marked
``countsOn: "start"`` (``/research``, ``/deep-research``) is not counted per
turn at all: its agent counts the start of the real work through
:func:`count_command_start`, so the conversation before it costs no run. Past the limit the start is
a 429 with ``Retry-After`` (and the command's name, so the UI words it),
before anything is written. Redis unreachable is a 503 — the limit fails
closed.

What such a run gets in its context (:func:`command_agent_context`): the result
its answer continues (``command_target``, read from the card events of the
agent's answers — the agents service checks it is really that conversation's
agent draft), the command the run answers (``agent_command``: the turn's own,
or on a follow-up the one that started its answers — Deep Research's mode
comes from it) and the owner's agents and models (``owner_catalog``) — the
bridge owns these, so the agent reads them from the run, never from the
model. The target is:

=================================  ==========================================
a reply to one of its answers      that answer's result (back through its
                                   follow-ups that changed nothing)
any other turn — a bare            the newest result the agent produced up
``/workflow``                      this turn's branch, marked
                                   ``via='latest'``: the agents service then
                                   continues it, saved since or not (it is the
                                   builder's own work here); any other
                                   workflow is changed only after the user
                                   approves it (once per workflow in the
                                   conversation)
no answer of the agent's above     no target: a new draft
=================================  ==========================================
"""
from __future__ import annotations

import asyncio
import hashlib
import time
from typing import Any, Iterable

from fastapi import HTTPException, status
from redis import asyncio as aioredis
from redis.exceptions import RedisError
from sqlalchemy.ext.asyncio import AsyncSession

from core.cache import create_redis_client
from core.database import AgentTable, MessageTable
from core.logging import get_logger, hash_identifier
from engine.agents import model_availability
from engine.agents.commands import agent_command_row
from engine.agents.catalog import (
    get_cached_agents,
    get_platform_agent_by_slug,
    is_hidden_agent,
    list_user_agents,
)
from schema import CommandOut

logger = get_logger(__name__)

#: Runs on a hidden command agent one user may start per hour, per command,
#: when the command sets no ``runsPerHour`` of its own.
BUILDS_PER_HOUR = 10
_WINDOW_SECONDS = 3600
#: Most agents / models one run's ``owner_catalog`` lists.
MAX_CATALOG_AGENTS = 50
MAX_CATALOG_MODELS = 60
_MAX_DESCRIPTION = 500
#: Card events whose ``value`` names the result a follow-up continues (event → key):
#: the Workflow builder's draft id, Deep Research's report document (plan 06).
RESULT_EVENTS = {
    "WORKFLOW_DRAFT": "workflowId",
    "WORKFLOW_BUILD": "workflowId",
    "RESEARCH_REPORT": "documentPath",
    "RESEARCH_PROGRESS": "documentPath",
}

_UNAVAILABLE = "This command is unavailable right now."
_LIMIT_UNAVAILABLE = "Builds can't be started right now. Try again in a moment."


class BuildLimiter:
    """Fixed hourly windows per user and command (``agentcmd:<command>:<user hash>:<hour>``).

    A holder with a lazily opened client, so tests point it at their in-process
    Redis (``tests/dialogue_bridge/conftest.py`` ``_REDIS_HOLDERS``).
    """

    _PREFIX = "agentcmd:"

    def __init__(self) -> None:
        self._client: aioredis.Redis | None = None
        self._lock = asyncio.Lock()

    async def _get_client(self) -> aioredis.Redis:
        if self._client is not None:
            return self._client
        async with self._lock:
            if self._client is None:
                self._client = create_redis_client()
        return self._client

    async def hit(self, user_id: str, *, command: str, limit: int = BUILDS_PER_HOUR) -> None:
        """Count one run of ``command``; 429 (``Retry-After``) past ``limit``, 503 without Redis."""
        now = time.time()
        window = int(now // _WINDOW_SECONDS)
        user_key = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:24]
        key = f"{self._PREFIX}{command}:{user_key}:{window}"
        try:
            client = await self._get_client()
            pipe = client.pipeline(transaction=False)
            pipe.incr(key)
            pipe.expire(key, _WINDOW_SECONDS + 60)
            count = int((await pipe.execute())[0])
        except RedisError as exc:
            logger.warning("agent_command_limit_unavailable", "Could not count a build; refusing it",
                           error_type=type(exc).__name__)
            raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=_LIMIT_UNAVAILABLE) from exc
        if count > limit:
            retry_after = max(1, int((window + 1) * _WINDOW_SECONDS - now))
            logger.info("agent_command_rate_limited", "A build was refused by its hourly limit",
                        user_ref=hash_identifier(user_id), retry_after=retry_after, command=command)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail={"code": "build_rate_limited", "retryAfter": retry_after, "command": command,
                        "limit": limit, "message": f"You can start /{command} {limit} times an hour. Try again later."},
                headers={"Retry-After": str(retry_after)},
            )


build_limiter = BuildLimiter()


async def command_agent(command: CommandOut) -> AgentTable:
    """The platform agent an ``agent`` command's catalog row names; 503 when it is not there."""
    agent = await get_platform_agent_by_slug(command.agent) if command.agent else None
    if agent is None:
        logger.warning("agent_command_agent_missing", "An agent command's agent is not registered",
                       command=command.name)
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=_UNAVAILABLE)
    return agent


def _replied_answer(messages: Iterable[MessageTable], user_message_id: str) -> MessageTable | None:
    """The AI answer ``user_message_id`` replies to (its parent), or ``None``."""
    by_id = {m.id: m for m in messages}
    user_message = by_id.get(user_message_id)
    parent = by_id.get(user_message.parent_message_id) if user_message is not None else None
    return parent if parent is not None and parent.sender == "ai" else None


#: How far back a follow-up looks for its result through answers that changed nothing.
MAX_CHAIN_ANSWERS = 20
#: How many messages up its branch a bare command turn looks for the agent's newest result.
MAX_BRANCH_MESSAGES = 400


def _chain_result_id(messages: list[MessageTable], answer: MessageTable, agent_id: str) -> str | None:
    """The newest result id along ``answer``'s run of answers by ``agent_id``.

    A follow-up that only read or chatted carries no card events, so the turn
    after it keeps patching the draft an earlier answer of the same run made:
    up the parents (answer → user → answer …), while the answers are this
    agent's, at most :data:`MAX_CHAIN_ANSWERS` of them.
    """
    by_id = {m.id: m for m in messages}
    current: MessageTable | None = answer
    for _ in range(MAX_CHAIN_ANSWERS):
        if current is None or current.sender != "ai" or current.agent_id != agent_id:
            return None
        found = _result_id(current)
        if found is not None:
            return found
        user = by_id.get(current.parent_message_id) if current.parent_message_id else None
        if user is None or user.sender != "user":
            return None
        current = by_id.get(user.parent_message_id) if user.parent_message_id else None
    return None


def _latest_result_id(messages: list[MessageTable], user_message_id: str, agent_id: str) -> str | None:
    """The newest result id ``agent_id``'s answers name up this turn's branch, or ``None``.

    Walks the parents from the turn's user message (its own branch only — never
    a sibling's), newest first, at most :data:`MAX_BRANCH_MESSAGES` messages; the
    first answer by ``agent_id`` that names a result wins.
    """
    by_id = {m.id: m for m in messages}
    user = by_id.get(user_message_id)
    if user is None or user.sender != "user":
        return None
    current = by_id.get(user.parent_message_id) if user.parent_message_id else None
    seen: set[str] = set()
    for _ in range(MAX_BRANCH_MESSAGES):
        if current is None or current.id in seen:
            return None
        seen.add(current.id)
        if current.sender == "ai" and current.agent_id == agent_id:
            found = _result_id(current)
            if found is not None:
                return found
        current = by_id.get(current.parent_message_id) if current.parent_message_id else None
    return None


def _command_name(message: MessageTable | None) -> str | None:
    """The slash command a user message ran (``messages.command``), or ``None``."""
    command = message.command if message is not None and message.sender == "user" else None
    name = command.get("name") if isinstance(command, dict) else None
    return name if isinstance(name, str) and name else None


def chain_command_name(messages: Iterable[MessageTable], user_message_id: str, agent_id: str) -> str | None:
    """The command a turn of ``agent_id`` answers: its own, or the one that started its answers.

    A follow-up's user message carries no command; up its parents (answer by
    ``agent_id`` → the user message it answered → …), the first that ran one
    names it, at most :data:`MAX_CHAIN_ANSWERS` answers back.
    """
    by_id = {m.id: m for m in messages}
    user = by_id.get(user_message_id)
    for _ in range(MAX_CHAIN_ANSWERS + 1):
        name = _command_name(user)
        if name is not None:
            return name
        answer = by_id.get(user.parent_message_id) if user is not None and user.parent_message_id else None
        if answer is None or answer.sender != "ai" or answer.agent_id != agent_id or not answer.parent_message_id:
            return None
        user = by_id.get(answer.parent_message_id)
    return None


def is_follow_up(messages: Iterable[MessageTable], user_message_id: str, agent_id: str) -> bool:
    """Whether the turn's user message replies to an answer ``agent_id`` gave."""
    answer = _replied_answer(messages, user_message_id)
    return answer is not None and answer.agent_id == agent_id


async def route_turn(
    agent: AgentTable,
    command: CommandOut | None,
    *,
    messages: Iterable[MessageTable],
    user_message_id: str,
) -> AgentTable:
    """The agent that answers this turn.

    An ``agent`` command's own agent; else ``agent`` — refused (400, like an
    unknown agent) when it is hidden and the turn is not a follow-up to one of
    its answers.
    """
    if command is not None and command.kind == "agent":
        return await command_agent(command)
    if is_hidden_agent(agent) and not is_follow_up(messages, user_message_id, agent.id):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown or inactive agent.")
    return agent


async def check_build_start(
    db: AsyncSession,
    user_id: str,
    agent: AgentTable,
    command: CommandOut | None = None,
    *,
    follow_up_command: str | None = None,
) -> None:
    """Before a run on a hidden agent is created: its models (the usual provider
    refusal), then one run counted against its command's hourly limit.

    ``command`` is the turn's agent command; a follow-up has none, so its
    command is ``follow_up_command`` (the one that started its answers,
    :func:`chain_command_name`) or else the agent's first in the catalog. A
    hidden agent no command names is counted under its own slug at the
    default limit.
    """
    await model_availability.require_run_models(db, user_id, agent)
    if command is None or command.kind != "agent":
        command = await agent_command_row(db, user_id, agent, name=follow_up_command)
    if command is not None and command.countsOn == "start":
        # Counted when its agent reports the work really started (count_command_start):
        # the conversation before it (questions, a plan proposal) costs no run.
        return
    name = command.name if command is not None else str(getattr(agent, "slug", "") or "hidden")
    limit = command.runsPerHour if command is not None and command.runsPerHour else BUILDS_PER_HOUR
    await build_limiter.hit(user_id, command=name, limit=limit)


async def count_command_start(db: AsyncSession, user_id: str, agent_slug: str, command_name: str) -> None:
    """Count one start of an agent command that counts on ``start`` (plan 06: a research).

    Its agent calls this when the work really begins (the user started the
    research's plan), through the internal route. The command must be one of
    that agent's ``counts-on: start`` commands in the catalog: anything else
    is a 404 (never a free pass to the limiter). 429 past the hourly limit
    (the same detail a turn's start gets), 503 when Redis is down.
    """
    agent = await get_platform_agent_by_slug(agent_slug)
    command = await agent_command_row(db, user_id, agent, name=command_name) if agent is not None else None
    if command is None or command.name != command_name or command.countsOn != "start":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such command start to count.")
    await build_limiter.hit(user_id, command=command.name, limit=command.runsPerHour or BUILDS_PER_HOUR)


async def pause_limit_seconds(db: AsyncSession, user_id: str, agent: AgentTable) -> float | None:
    """How long a run of ``agent`` may wait on the user before it is cancelled, or ``None``.

    A hidden agent's command sets it (``pause-minutes`` in its COMMAND.md, the
    catalog's ``pauseSeconds``; plan 06: ``/research``, 30 minutes), so a
    forgotten question does not hold a run slot forever. Every other agent
    waits as long as it likes. Fail-open: when the catalog cannot answer,
    the run waits like any other rather than be cut by an outage.
    """
    if not is_hidden_agent(agent):
        return None
    try:
        command = await agent_command_row(db, user_id, agent)
    except HTTPException:
        logger.warning("pause_limit_unavailable", "Could not read a hidden agent's pause limit; none applied",
                       agent_id=getattr(agent, "id", None))
        return None
    if command is None or not command.pauseSeconds:
        return None
    return float(command.pauseSeconds)


def _result_id(answer: MessageTable | None) -> str | None:
    """The newest result id an answer's card events name (``RESULT_EVENTS``), or ``None``."""
    events = answer.raw_events if answer is not None and isinstance(answer.raw_events, list) else []
    for event in reversed(events):
        if not isinstance(event, dict) or event.get("type") != "CUSTOM":
            continue
        key = RESULT_EVENTS.get(str(event.get("name")))
        value = event.get("value") if isinstance(event.get("value"), dict) else {}
        found = value.get(key) if key else None
        if isinstance(found, str) and found:
            return found[:128]
    return None


async def _owner_agents(db: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    rows = [*get_cached_agents(), *await list_user_agents(db, user_id)]
    return [
        {"id": a.id, "name": a.name, "description": (a.description or "")[:_MAX_DESCRIPTION],
         "kind": "custom" if a.owner_user_id else "platform"}
        for a in rows if not is_hidden_agent(a)
    ][:MAX_CATALOG_AGENTS]


async def _owner_models(db: AsyncSession, user_id: str) -> list[dict[str, Any]]:
    try:
        choices = await model_availability.builder_model_choices(db, user_id)
    except HTTPException:
        return []  # the catalogue is down: the agent offers the default model only
    return [{"spec": c["id"], "name": c["label"], "provider": c["provider"]} for c in choices][:MAX_CATALOG_MODELS]


async def command_agent_context(
    db: AsyncSession, user_id: str, agent: Any, *, messages: Iterable[MessageTable], user_message_id: str | None
) -> dict[str, Any]:
    """The run context a hidden (command) agent's run adds; ``{}`` for any other agent."""
    if not is_hidden_agent(agent):
        return {}
    context: dict[str, Any] = {
        "owner_catalog": {"agents": await _owner_agents(db, user_id), "models": await _owner_models(db, user_id)},
    }
    if not user_message_id:
        return context
    messages = list(messages)
    command_name = chain_command_name(messages, user_message_id, agent.id)
    if command_name is not None:
        context["agent_command"] = command_name
    answer = _replied_answer(messages, user_message_id)
    if answer is not None and answer.agent_id == agent.id:
        result_id = _chain_result_id(messages, answer, agent.id)
        if result_id is not None:
            context["command_target"] = {"result_id": result_id}
        return context
    # A bare command turn: continue the agent's newest result on this branch, if any.
    result_id = _latest_result_id(messages, user_message_id, agent.id)
    if result_id is not None:
        context["command_target"] = {"result_id": result_id, "via": "latest"}
    return context


__all__ = [
    "BUILDS_PER_HOUR",
    "BuildLimiter",
    "build_limiter",
    "chain_command_name",
    "check_build_start",
    "count_command_start",
    "command_agent",
    "command_agent_context",
    "is_follow_up",
    "pause_limit_seconds",
    "route_turn",
]
