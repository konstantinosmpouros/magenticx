"""Allow for this chat: one tool a person lets run without asking in one conversation.

Pinned: the tool comes from the pending approval, never from the client; an
approval that offers none is refused and changes nothing; allowing is stored and
told to the running agent before the approval goes on, and undone when that is
refused; the live mode and gates stay as they are; taking back is told, stored
and shown on every screen, and fails when the agent cannot be told; a run's
context names the list, a trial's does not.
"""
from __future__ import annotations

import json
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException, status

from core.database import ConversationTable, MessageTable
from engine.agents.approval_modes import live_policy, redis_key
from engine.inference import chat_allows
from engine.inference.channel import channel_key, conversation_channel, rows_key
from engine.inference.hitl import ResumeOutcome, offered_chat_allow
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.runtime import InferenceRunRuntime
from engine.inference.tasks import tasks as task_engine
from schema import InferenceRunResumeIn, TaskResumeIn

DECISIONS = ["approve", "edit", "reject", "respond"]


def _interrupt(*keys: str | None, interrupt_id: str = "int-1") -> dict[str, Any]:
    """A ``HITL_INTERRUPT`` value; one action per key, ``None`` = no offer."""
    configs = [{"action_name": "t", "allowed_decisions": [*DECISIONS, *([f"allow_for_chat:{key}"] if key else [])]}
               for key in keys]
    return {"thread_id": "t", "interrupt": {"id": interrupt_id, "value": {
        "action_requests": [{"name": "t", "args": {}} for _ in keys], "review_configs": configs}}}


@pytest.mark.parametrize(("value", "key"), [
    (_interrupt("gmail/create_draft"), "gmail/create_draft"),
    (_interrupt("execute", "execute"), "execute"),
    (_interrupt("execute", "write_file"), None),
    (_interrupt("execute", None), None),
    (_interrupt(None), None),
    (_interrupt(), None),
    (_interrupt(""), None),
    ({"interrupt": {"id": "q", "value": {"type": "ask_user", "questions": []}}}, None),
    ({"interrupt": {"id": "x", "value": {"action_requests": [{"name": "t"}]}}}, None),
    (None, None),
])
def test_only_one_tool_that_every_action_offers_can_be_allowed(value, key):
    assert offered_chat_allow(value) == key


@pytest.mark.parametrize("body", [
    {"decision": "reject", "interruptId": "i"},
    {"decision": "approve"},
    {"decision": "approve", "interruptId": "i", "decisions": [{"decision": "approve"}, {"decision": "reject"}]},
])
def test_allowing_needs_the_approval_and_a_yes_to_every_action(body):
    with pytest.raises(ValueError):
        InferenceRunResumeIn(**body, allowForChat=True)


async def _seed(session_factory, user, agent, **columns: Any) -> tuple[str, str]:
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name=agent.name, title="Trip",
                                         **{"is_private": False, **columns})
        db.add(conversation)
        await db.flush()
        run = MessageTable(conversation_id=conversation.id, sender="ai", content="", agent_id=agent.id,
                           agent_name=agent.name, streaming_status="running")
        db.add(run)
        await db.flush()
        conversation.active_assistant_message_id = run.id
        await db.commit()
        return conversation.id, run.id


async def _live(conversation_id: str) -> Any:
    raw = await (await live_policy._get_client()).get(redis_key(conversation_id))
    return json.loads(raw) if raw else None


async def _stored(session_factory, conversation_id: str) -> Any:
    async with session_factory() as db:
        return (await db.get(ConversationTable, conversation_id)).allowed_tools


async def _rows_told(user_id: str) -> list[list[str]]:
    entries = await (await conversation_channel._get_client()).xrange(rows_key(user_id))
    return [json.loads(fields["payload"])["conversation"]["allowedTools"] for _id, fields in entries]


@pytest.fixture
def paused(monkeypatch):
    """Make a run paused on one approval; ``outcome`` is what its resume then answers."""
    sent: list[tuple[dict[str, Any], Any]] = []
    state = SimpleNamespace(sent=sent, outcome=ResumeOutcome.ACCEPTED, conversation_id="")

    async def resume(_run, payload):
        sent.append((payload, await _live(state.conversation_id)))
        return state.outcome

    def on(run_id: str, conversation_id: str, value: dict[str, Any]) -> SimpleNamespace:
        state.conversation_id = conversation_id
        runtime = InferenceRunRuntime()
        runtime.register_interrupt(value)
        monkeypatch.setitem(inference_run_manager._runtimes, run_id, runtime)
        return state

    monkeypatch.setattr(chat_allows, "request_run_resume", resume)
    return on


async def test_allowing_is_stored_and_live_before_the_approval_goes_on(
    client, session_factory, seeded_user, seeded_agent, paused
):
    conversation_id, run_id = await _seed(session_factory, seeded_user, seeded_agent)
    state = paused(run_id, conversation_id, _interrupt("gmail/create_draft"))
    await live_policy.publish(conversation_id, "always_ask", {"execute": True}, allowed=[])

    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/{run_id}/resume",
                                 json={"interruptId": "int-1", "decision": "approve", "allowForChat": True})

    assert response.status_code == 200, response.text
    [(payload, live_then)] = state.sent
    assert live_then == {"mode": "always_ask", "gates": {"execute": True}, "allowed": ["gmail/create_draft"]}
    assert payload["decision"] == "approve" and "allowForChat" not in payload
    assert await _stored(session_factory, conversation_id) == ["gmail/create_draft"]
    assert await _rows_told(seeded_user.id) == [["gmail/create_draft"]]
    detail = (await client.get(f"/v1/conversations/{seeded_user.id}/{conversation_id}")).json()
    assert detail["allowedTools"] == ["gmail/create_draft"]


@pytest.mark.parametrize("value", [_interrupt(None), _interrupt("execute", "write_file")])
async def test_an_approval_without_the_offer_is_refused_and_changes_nothing(
    client, session_factory, seeded_user, seeded_agent, paused, value
):
    conversation_id, run_id = await _seed(session_factory, seeded_user, seeded_agent)
    state = paused(run_id, conversation_id, value)
    response = await client.post(f"/v1/inference/runs/{seeded_user.id}/{run_id}/resume",
                                 json={"interruptId": "int-1", "decision": "approve", "allowForChat": True})
    assert response.status_code == 409
    assert state.sent == [] and await _stored(session_factory, conversation_id) is None


async def test_a_refused_approval_takes_the_tool_back_but_not_one_allowed_before(
    client, session_factory, seeded_user, seeded_agent, paused
):
    for before, after in ((None, None), (["execute"], ["execute"])):
        conversation_id, run_id = await _seed(session_factory, seeded_user, seeded_agent, allowed_tools=before)
        paused(run_id, conversation_id, _interrupt("execute")).outcome = ResumeOutcome.CONFLICTING_DECISION
        response = await client.post(f"/v1/inference/runs/{seeded_user.id}/{run_id}/resume",
                                     json={"interruptId": "int-1", "decision": "approve", "allowForChat": True})
        assert response.status_code == 409
        assert await _stored(session_factory, conversation_id) == after


async def test_taking_back_is_live_stored_and_told_and_keeps_the_other_tools(
    client, session_factory, seeded_user, seeded_agent
):
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent,
                                        allowed_tools=["execute", "gmail/create_draft"])
    url = f"/v1/conversations/{seeded_user.id}/{conversation_id}/allowed-tools"
    for _ in range(2):  # a repeat is harmless
        response = await client.delete(url, params={"key": "gmail/create_draft"})
        assert response.status_code == 200 and response.json() == {"allowedTools": ["execute"]}
    assert await _live(conversation_id) == {"mode": "ask_changes", "allowed": ["execute"]}
    assert await _stored(session_factory, conversation_id) == ["execute"]
    assert await _rows_told(seeded_user.id) == [["execute"]]
    missing = await client.delete(f"/v1/conversations/{seeded_user.id}/nope/allowed-tools", params={"key": "execute"})
    assert missing.status_code == 404


async def test_a_private_chats_change_goes_on_its_own_stream(session_factory, seeded_user, seeded_agent):
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent, is_private=True)
    async with session_factory() as db:
        assert await chat_allows.allow_tool(db, seeded_user.id, conversation_id, "execute")
        assert not await chat_allows.allow_tool(db, seeded_user.id, conversation_id, "execute")
    assert await _rows_told(seeded_user.id) == []
    entries = await (await conversation_channel._get_client()).xrange(channel_key(conversation_id))
    [frame] = [json.loads(fields["payload"]) for _id, fields in entries]
    assert [row["allowedTools"] for row in frame["conversations"]] == [["execute"]]


async def test_taking_back_fails_when_the_agent_cannot_be_told(
    client, session_factory, seeded_user, seeded_agent, monkeypatch
):
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent, allowed_tools=["execute"])

    async def down(*_args, **_kwargs):
        return False

    monkeypatch.setattr(live_policy, "publish_allowed", down)
    response = await client.delete(f"/v1/conversations/{seeded_user.id}/{conversation_id}/allowed-tools",
                                   params={"key": "execute"})
    assert response.status_code == 503
    assert await _stored(session_factory, conversation_id) == ["execute"]


async def test_switching_the_mode_keeps_what_is_allowed(client, session_factory, seeded_user, seeded_agent):
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent, allowed_tools=["execute"])
    await client.put(f"/v1/conversations/{seeded_user.id}/{conversation_id}/approval-mode", json={"mode": "always_ask"})
    assert await _live(conversation_id) == {"mode": "always_ask", "allowed": ["execute"]}


async def test_a_task_allows_its_tool_for_its_conversation_and_undoes_it_when_refused(
    session_factory, seeded_user, seeded_agent, monkeypatch
):
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent)
    task = SimpleNamespace(task_id="task-1", conversation_id=conversation_id)
    refused: list[bool] = [False]
    events = [{"type": "CUSTOM", "name": "HITL_INTERRUPT", "value": _interrupt(None, interrupt_id="old")},
              {"type": "CUSTOM", "name": "HITL_INTERRUPT", "value": _interrupt("execute", interrupt_id="now")}]

    async def authorised(*_args):
        return task

    async def action(*_args):
        if refused[0]:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="no")
        return task

    async def captured(_task_id):
        return events

    async def appended(*_args):
        return "1-0"

    monkeypatch.setattr(task_engine, "_authorised_task", authorised)
    monkeypatch.setattr(task_engine, "_task_action", action)
    monkeypatch.setattr(task_engine, "capture_task_events", captured)
    monkeypatch.setattr(task_engine.task_streams, "append_task_event", appended)

    async def answer(interrupt_id: str) -> None:
        async with session_factory() as db:
            await task_engine.resume_task_for_user(
                db, seeded_user.id, "task-1",
                TaskResumeIn(interruptId=interrupt_id, decision="approve", allowForChat=True))

    for interrupt_id in ("old", "unknown"):
        with pytest.raises(HTTPException) as caught:
            await answer(interrupt_id)
        assert caught.value.status_code == 409
    refused[0] = True
    with pytest.raises(HTTPException):
        await answer("now")
    assert await _stored(session_factory, conversation_id) is None
    refused[0] = False
    await answer("now")
    assert await _stored(session_factory, conversation_id) == ["execute"]


async def test_a_full_list_refuses_the_next_tool(session_factory, seeded_user, seeded_agent):
    full = [f"s/{n}" for n in range(chat_allows.MAX_ALLOWED_TOOLS)]
    conversation_id, _run = await _seed(session_factory, seeded_user, seeded_agent, allowed_tools=full)
    async with session_factory() as db:
        with pytest.raises(HTTPException) as caught:
            await chat_allows.allow_tool(db, seeded_user.id, conversation_id, "execute")
    assert caught.value.status_code == 409
    assert await _stored(session_factory, conversation_id) == full
