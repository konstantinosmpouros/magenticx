"""Per-message agent attribution at inference start.

Each AI message records the agent that produced it; ``conversations.agent_id``
is a last-used pointer. ``send``, ``edit`` and ``retry`` all run on the agent
the client sends (the header picker's). Pinned for edit and retry:

* the sent agent is used; without one the original answer's agent is reused
  (a queued start, an older client);
* an unknown agent is a 400 and someone else's private agent a 403 — nothing
  is created;
* a slash command the new agent does not offer is a 422, on edit and retry;
* a retry handed to another agent stores the sent effort on its answer row,
  where it wins over the prompt's; on the same agent it keeps the retried
  answer's.
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import func, select

import engine.agents.commands as commands_mod
import engine.inference.start as inference_start_module
from core.database import AgentTable, ConversationTable, MessageTable, UserTable
from engine.inference.effort import effort_context
from engine.inference.start import start_inference_flow
from schema import CommandOut, InferenceStartPayload, MessageIn


@pytest_asyncio.fixture
async def second_agent(session_factory):
    async with session_factory() as session:
        agent = AgentTable(
            slug="second-agent",
            name="Second Agent",
            description="Second agent for per-message agent tests",
            icon="bot",
            is_active=True,
        )
        session.add(agent)
        await session.commit()
        await session.refresh(agent)
        return agent


@pytest_asyncio.fixture
async def private_agent(session_factory):
    """A custom agent owned by someone else: never runnable by the seeded user."""
    async with session_factory() as session:
        other = UserTable(username="other", oidc_subject="oid-other", is_active=True)
        session.add(other)
        await session.flush()
        agent = AgentTable(owner_user_id=other.id, slug="theirs", name="Theirs", description="",
                           icon="bot", is_active=True)
        session.add(agent)
        await session.commit()
        await session.refresh(agent)
        return agent


@pytest.fixture
def catalogs(monkeypatch, seeded_agent, second_agent):
    """The first agent offers ``/explain``; the second offers no commands."""
    by_agent = {
        seeded_agent.id: [CommandOut(name="explain", kind="prompt", description="Explain")],
        second_agent.id: [],
    }

    async def fake_catalog(db, user_id, agent):
        return by_agent[agent.id]

    monkeypatch.setattr(commands_mod, "_fetch_catalog", fake_catalog)


def _patch_agents(monkeypatch, agents):
    by_id = {agent.id: agent for agent in agents}

    async def fake_get_agent_by_id(agent_id):
        return by_id.get(agent_id)

    monkeypatch.setattr(inference_start_module, "get_agent_by_id", fake_get_agent_by_id)


async def _seed_completed_turn(session_factory, user, agent, *, command=None, effort=None):
    """A conversation with one finished user->AI turn stamped with ``agent``."""
    async with session_factory() as session:
        conversation = ConversationTable(
            user_id=user.id,
            agent_id=agent.id,
            agent_name=agent.name,
            title="Per-message agent",
            is_private=False,
            last_message_preview="hello",
        )
        session.add(conversation)
        await session.flush()

        user_message = MessageTable(
            conversation_id=conversation.id, sender="user", content="hello", command=command, effort=effort
        )
        session.add(user_message)
        await session.flush()

        ai_message = MessageTable(
            conversation_id=conversation.id,
            parent_message_id=user_message.id,
            sender="ai",
            content="answer from the first agent",
            agent_id=agent.id,
            agent_name=agent.name,
        )
        session.add(ai_message)
        await session.commit()
        return conversation.id, user_message.id, ai_message.id


def _retry(conversation_id, ai_message_id, agent_id=None, effort=None) -> InferenceStartPayload:
    return InferenceStartPayload(
        mode="retry", agentId=agent_id, conversationId=conversation_id, targetMessageId=ai_message_id, effort=effort
    )


def _edit(conversation_id, user_message_id, agent_id=None, command=None) -> InferenceStartPayload:
    return InferenceStartPayload(
        mode="edit",
        agentId=agent_id,
        conversationId=conversation_id,
        targetMessageId=user_message_id,
        message=MessageIn(sender="user", type="text", content="edited prompt", command=command),
    )


async def _answer_count(session_factory, conversation_id) -> int:
    async with session_factory() as db:
        return await db.scalar(
            select(func.count()).select_from(MessageTable).where(
                MessageTable.conversation_id == conversation_id, MessageTable.sender == "ai"
            )
        )


async def _row(session_factory, message_id) -> MessageTable:
    async with session_factory() as db:
        return await db.get(MessageTable, message_id)


# -- which agent runs -----------------------------------------------------------------


async def test_send_stamps_selected_agent_and_updates_last_used(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db,
            user=seeded_user,
            payload=InferenceStartPayload(
                mode="send",
                agentId=second_agent.id,
                conversationId=conversation_id,
                parentMessageId=ai_message_id,
                message=MessageIn(sender="user", type="text", content="now ask the second agent"),
            ),
        )

    # The new AI run is attributed to the currently-selected agent...
    assert response.message.agentId == second_agent.id
    assert response.message.agentName == second_agent.name
    # ...and the conversation's agent becomes the last-used pointer.
    assert response.detail.agent.id == second_agent.id


async def test_retry_runs_on_the_sent_agent(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, second_agent.id)
        )

    assert response.message.agentId == second_agent.id
    assert response.message.agentName == second_agent.name
    assert response.detail.agent.id == second_agent.id


async def test_retry_without_an_agent_reuses_the_original(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id)
        )

    assert response.message.agentId == seeded_agent.id
    assert response.message.agentName == seeded_agent.name


async def test_edit_runs_on_the_sent_agent(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, _ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_edit(conversation_id, user_message_id, second_agent.id)
        )

    assert response.message.agentId == second_agent.id
    assert response.message.agentName == second_agent.name


async def test_edit_without_an_agent_reuses_the_original_branch_agent(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, _ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_edit(conversation_id, user_message_id)
        )

    assert response.message.agentId == seeded_agent.id
    assert response.message.agentName == seeded_agent.name


@pytest.mark.parametrize("mode", ["retry", "edit"])
async def test_an_unknown_sent_agent_is_a_400_not_a_fallback(
    mode, session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )
    payload = (
        _retry(conversation_id, ai_message_id, "no-such-agent")
        if mode == "retry"
        else _edit(conversation_id, user_message_id, "no-such-agent")
    )

    async with session_factory() as db:
        with pytest.raises(HTTPException) as caught:
            await start_inference_flow(db=db, user=seeded_user, payload=payload)

    assert caught.value.status_code == 400
    assert await _answer_count(session_factory, conversation_id) == 1


@pytest.mark.parametrize("mode", ["retry", "edit"])
async def test_someone_elses_private_agent_is_a_403(
    mode, session_factory, seeded_user, seeded_agent, private_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, private_agent])
    conversation_id, user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent
    )
    payload = (
        _retry(conversation_id, ai_message_id, private_agent.id)
        if mode == "retry"
        else _edit(conversation_id, user_message_id, private_agent.id)
    )

    async with session_factory() as db:
        with pytest.raises(HTTPException) as caught:
            await start_inference_flow(db=db, user=seeded_user, payload=payload)

    assert caught.value.status_code == 403
    assert await _answer_count(session_factory, conversation_id) == 1


# -- slash commands -------------------------------------------------------------------


async def test_a_retry_to_an_agent_without_the_command_is_a_422(
    catalogs, session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, command={"name": "explain"}
    )

    async with session_factory() as db:
        with pytest.raises(HTTPException) as caught:
            await start_inference_flow(
                db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, second_agent.id)
            )

    assert caught.value.status_code == 422
    assert caught.value.detail == "/explain isn't a command."
    assert await _answer_count(session_factory, conversation_id) == 1


async def test_a_retry_to_an_agent_with_the_command_runs(
    catalogs, session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    # Answered by the second agent; retried on the first, which offers /explain.
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, second_agent, command={"name": "explain"}
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, seeded_agent.id)
        )

    assert response.message.agentId == seeded_agent.id


async def test_a_same_agent_retry_reruns_its_command_unchecked(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])

    async def no_catalog(db, user_id, agent):
        raise AssertionError("a same-agent retry must not re-check its command")

    monkeypatch.setattr(commands_mod, "_fetch_catalog", no_catalog)
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, command={"name": "explain"}
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, seeded_agent.id)
        )

    assert response.message.agentId == seeded_agent.id


async def test_an_edit_keeping_a_command_the_new_agent_lacks_is_a_422(
    catalogs, session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, _ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, command={"name": "explain"}
    )

    async with session_factory() as db:
        with pytest.raises(HTTPException) as caught:
            await start_inference_flow(
                db=db,
                user=seeded_user,
                payload=_edit(conversation_id, user_message_id, second_agent.id, command={"name": "explain"}),
            )

    assert caught.value.status_code == 422
    assert await _answer_count(session_factory, conversation_id) == 1


# -- effort ---------------------------------------------------------------------------


async def test_a_retry_to_another_agent_runs_with_the_sent_effort(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, effort="low"
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user,
            payload=_retry(conversation_id, ai_message_id, second_agent.id, effort="high"),
        )

    answer = await _row(session_factory, response.message.id)
    prompt = await _row(session_factory, user_message_id)
    assert answer.effort == "high"
    assert prompt.effort == "low"  # the prompt is never rewritten
    assert effort_context(prompt, answer=answer) == {"effort": "high"}


async def test_a_retry_to_another_agent_without_an_effort_falls_back_to_the_prompts(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, effort="low"
    )

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, second_agent.id),
        )

    answer = await _row(session_factory, response.message.id)
    prompt = await _row(session_factory, user_message_id)
    assert answer.effort is None
    assert effort_context(prompt, answer=answer) == {"effort": "low"}


async def test_a_same_agent_retry_keeps_the_retried_answers_effort(
    session_factory, seeded_user, seeded_agent, second_agent, monkeypatch
):
    _patch_agents(monkeypatch, [seeded_agent, second_agent])
    conversation_id, _user_message_id, ai_message_id = await _seed_completed_turn(
        session_factory, seeded_user, seeded_agent, effort="low"
    )
    async with session_factory() as db:
        retried = await db.get(MessageTable, ai_message_id)
        retried.effort = "xhigh"  # it ran on the picker's effort after an agent switch
        await db.commit()

    async with session_factory() as db:
        response = await start_inference_flow(
            db=db, user=seeded_user, payload=_retry(conversation_id, ai_message_id, seeded_agent.id),
        )

    answer = await _row(session_factory, response.message.id)
    assert answer.effort == "xhigh"


def test_a_top_level_effort_is_only_for_a_retry():
    with pytest.raises(ValidationError):
        InferenceStartPayload(mode="send", agentId="a", conversationId="c", parentMessageId="p",
                              message=MessageIn(sender="user", content="x"), effort="high")
    with pytest.raises(ValidationError):
        InferenceStartPayload(mode="retry", conversationId="c", targetMessageId="t", effort="ludicrous")
    assert InferenceStartPayload(mode="retry", conversationId="c", targetMessageId="t", effort="low").effort == "low"
