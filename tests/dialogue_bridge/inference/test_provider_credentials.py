"""Credential delivery on the user's own keys (plan 47 §3.7, §9; §10 "Credential delivery").

Pinned here, for every bridge path of §2.2 except embeddings (phase 4):

* the run's ``/stream`` leg and every ``/resume`` leg carry
  ``X-Provider-Credentials`` with the **run owner's** keys of exactly the
  providers the agent tree needs, opened at send time — two users' runs each
  reach the agents service with their own key;
* the key is **nowhere else**: not the request body, not the run config, not
  the Redis event log, not a Try it draft, not a database row;
* a provider turned off between legs fails the next leg, never another key;
  ``401 provider_key_invalid`` on a leg, or a run error event with that code,
  marks the provider ``broken``;
* manual compaction sends the keys and is refused **before the compaction
  lock** when a provider is off; its ``401 provider_key_invalid`` marks the
  provider ``broken`` and is the user's ``409``; titles and suggestions send every active key
  and are **skipped** (no call) without one; dictation, read-aloud and
  realtime voice send **OpenAI only** and are refused without it;
* plan 46's internal credentials endpoint hands a live task its owner's
  active provider keys, and nothing for another user's task;
* a workflow leg carries the keys of its pinned version's LLM nodes.
"""
from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import HTTPException
from sqlalchemy import select

import engine.conversations.compaction as compaction_module
import engine.inference.credentials as background_credentials
import engine.inference.runs.finish as run_finish
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start
from core.database import (
    ConversationTable,
    ConversationTaskTable,
    MessageTable,
    UserAgentModelOverrideTable,
    UserProviderTable,
    UserTable,
)
from core.settings import settings
from engine.account import providers
from engine.agents.trial_drafts import TrialDraft, trial_drafts
from engine.automation import workflow_runs
from engine.conversations.compaction_lock import compaction_locks
from engine.conversations.suggestions import generate_conversation_suggestions
from engine.conversations.titles import generate_conversation_title
from engine.agents import model_availability
from engine.inference.event_log import event_log
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.runtime import InferenceRunRuntime
from engine.inference.speech import generate_read_aloud_audio, transcribe_dictation_audio
from engine.inference.start import start_inference_flow
from engine.inference.voice import create_realtime_session_with_agents
from schema import InferenceStartPayload, MessageIn

OPENAI_KEY = "sk-owner-openai-MARKED-1a2b3c4d"
ANTHROPIC_KEY = "sk-ant-owner-MARKED-5e6f7a8b"
OTHER_KEY = "sk-other-user-MARKED-9c0d1e2f"
INTERNAL = {"X-Internal-Proxy-Secret": "test-internal-service-secret"}


def _creds(request: httpx.Request) -> dict[str, str] | None:
    raw = request.headers.get("x-provider-credentials")
    return json.loads(raw) if raw is not None else None


def _sse(*events: dict[str, Any]) -> httpx.Response:
    text = "".join(f"data: {json.dumps(e)}\n\n" for e in events)
    return httpx.Response(200, text=text, headers={"content-type": "text/event-stream"})


@pytest.fixture
def run_env(agents_service, providers_on, monkeypatch, session_factory, seeded_agent):
    """Runs on the test DB against the fake agents service; the agent's tree is
    OpenAI main + an Anthropic sub-agent."""
    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(inference_start, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)
    for module in (run_finish, run_manager, run_records, run_stream):
        monkeypatch.setattr(module, "SessionLocal", session_factory)

    def slots(user_id: str) -> None:
        agents_service.on("GET", f"/agents/{user_id}/{seeded_agent.slug}/model-slots", httpx.Response(200, json=[
            {"slot": "main", "label": "Main agent", "default_spec": "openai:gpt-6"},
            {"slot": "researcher", "label": "Researcher", "default_spec": "anthropic:claude-opus-5"},
        ]))

    return SimpleNamespace(agents=agents_service, activate=providers_on, slots=slots)


async def _start_and_run(session_factory, user, agent_id: str) -> str:
    payload = InferenceStartPayload(mode="new", agentId=agent_id, title="t", message=MessageIn(sender="user", content="go"))
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=user, payload=payload)
    run_id = response.message.id
    inference_run_manager.launch(run_id)
    task = inference_run_manager._tasks.get(run_id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)
    return run_id


async def _redis_dump() -> str:
    client = event_log._client
    out: list[str] = []
    for key in await client.keys("*"):
        kind = await client.type(key)
        if kind == "string":
            out.append(str(await client.get(key)))
        elif kind == "stream":
            out.append(str(await client.xrange(key)))
        elif kind == "hash":
            out.append(str(await client.hgetall(key)))
        out.append(str(key))
    return "\n".join(out)


async def _db_dump(session_factory) -> str:
    async with session_factory() as db:
        rows = (await db.execute(select(MessageTable))).scalars().all()
        rows += (await db.execute(select(ConversationTable))).scalars().all()
    return json.dumps([{k: str(v) for k, v in vars(row).items()} for row in rows])


async def _state(session_factory, user_id: str, provider_id: str) -> str:
    async with session_factory() as db:
        row = (await db.execute(select(UserProviderTable).where(
            UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id))).scalar_one_or_none()
    return providers.provider_state(row)


# ---------------------------------------------------------------------------
# Runs
# ---------------------------------------------------------------------------
async def test_the_stream_leg_carries_the_owners_keys_and_nothing_else_does(
    run_env, session_factory, seeded_user, seeded_agent,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    seen: list[httpx.Request] = []

    def stream(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _sse({"type": "RUN_STARTED"}, {"type": "RUN_FINISHED"})

    run_env.agents.on("POST", f"/agents/{seeded_agent.slug}/stream", stream)
    await _start_and_run(session_factory, seeded_user, seeded_agent.id)

    [leg] = seen
    assert _creds(leg) == {"openai": OPENAI_KEY, "anthropic": ANTHROPIC_KEY}
    body = leg.content.decode()
    assert "MARKED" not in body
    assert "model_overrides" not in json.loads(body)["config"]["context"]  # no override: absent
    assert "MARKED" not in await _redis_dump()
    assert "MARKED" not in await _db_dump(session_factory)


async def test_two_users_runs_each_carry_their_own_key(run_env, session_factory, seeded_user, seeded_agent):
    async with session_factory() as db:
        other = UserTable(username="other", oidc_subject="oid-other", is_active=True)
        db.add(other)
        await db.commit()
        await db.refresh(other)
    for user, key in ((seeded_user, OPENAI_KEY), (other, OTHER_KEY)):
        await run_env.activate(user.id, "openai", key, models=["gpt-6"])
        run_env.agents.on("GET", f"/agents/{user.id}/{seeded_agent.slug}/model-slots", httpx.Response(200, json=[
            {"slot": "main", "label": "Main agent", "default_spec": "openai:gpt-6"}]))
    seen: list[httpx.Request] = []

    def stream(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _sse({"type": "RUN_FINISHED"})

    run_env.agents.on("POST", f"/agents/{seeded_agent.slug}/stream", stream)
    await asyncio.gather(_start_and_run(session_factory, seeded_user, seeded_agent.id),
                         _start_and_run(session_factory, other, seeded_agent.id))
    by_user = {json.loads(r.content)["config"]["context"]["user_id"]: _creds(r) for r in seen}
    assert by_user == {seeded_user.id: {"openai": OPENAI_KEY}, other.id: {"openai": OTHER_KEY}}


async def test_every_resume_leg_opens_the_keys_again_from_the_owner(run_env, seeded_user, seeded_agent):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", f"/agents/{seeded_agent.slug}/resume",
                      lambda r: (seen.append(r), _sse({"type": "RUN_FINISHED"}))[1])
    inference_run_manager._run_providers["run-x"] = ("openai",)
    config = {"run_config": {"configurable": {"thread_id": "t-1"}}, "context": {"user_id": uid}}
    try:
        result = await inference_run_manager._do_resume(
            "run-x", {"userId": uid}, InferenceRunRuntime(),
            f"{settings.upstream.agents_service_url.rstrip('/')}/agents/{seeded_agent.slug}/resume",
            config, {"decision": "approve", "interrupt_id": "i-1"},
        )
    finally:
        inference_run_manager._run_providers.pop("run-x", None)
    assert result == "completed"
    [leg] = seen
    assert _creds(leg) == {"openai": OPENAI_KEY}
    assert "MARKED" not in leg.content.decode() and "MARKED" not in json.dumps(config)


async def test_a_provider_off_before_a_resume_leg_fails_it_without_a_call(
    run_env, session_factory, seeded_user, seeded_agent, monkeypatch,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"], enabled=False)
    failed: list[str] = []

    async def mark_failed(run_id, runtime, message):
        failed.append(message)

    async def snapshot(*_a, **_k):
        return None

    monkeypatch.setattr(run_manager, "_mark_run_failed", mark_failed)
    monkeypatch.setattr(inference_run_manager, "_publish_snapshot", snapshot)
    inference_run_manager._run_providers["run-y"] = ("openai",)
    try:
        result = await inference_run_manager._do_resume(
            "run-y", {"userId": uid}, InferenceRunRuntime(), "http://agents.test/agents/x/resume",
            {"run_config": {"configurable": {"thread_id": "t"}}, "context": {}}, {"decision": "approve"},
        )
    finally:
        inference_run_manager._run_providers.pop("run-y", None)
    assert result == "failed"
    assert failed == ["OpenAI is off. Turn it on or pick another model."]
    assert run_env.agents.calls == []


async def test_a_401_on_the_stream_leg_marks_the_provider_broken(
    run_env, session_factory, seeded_user, seeded_agent,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    run_env.agents.on("POST", f"/agents/{seeded_agent.slug}/stream", httpx.Response(
        401, json={"detail": {"code": "provider_key_invalid", "provider": "anthropic"}}))
    run_id = await _start_and_run(session_factory, seeded_user, seeded_agent.id)
    assert await _state(session_factory, uid, "anthropic") == "broken"
    assert await _state(session_factory, uid, "openai") == "active"
    async with session_factory() as db:
        run = await db.get(MessageTable, run_id)
    assert run.streaming_status == "failed"


async def test_a_run_error_event_with_the_code_marks_the_provider_broken(
    run_env, session_factory, seeded_user, seeded_agent,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    run_env.agents.on("POST", f"/agents/{seeded_agent.slug}/stream", _sse(
        {"type": "RUN_STARTED"},
        {"type": "RUN_ERROR", "message": "OpenAI rejected the key.", "code": "provider_key_invalid",
         "provider": "openai"},
    ))
    await _start_and_run(session_factory, seeded_user, seeded_agent.id)
    assert await _state(session_factory, uid, "openai") == "broken"


async def test_a_trial_draft_never_carries_a_key(run_env, seeded_user):
    await run_env.activate(seeded_user.id, "openai", OPENAI_KEY, models=["gpt-6"])
    draft = TrialDraft(definition={"spec": {"model": {"main": "openai:gpt-6"}}, "files": []})
    await trial_drafts.put("run-trial", draft)
    keys = await providers.credentials_for(seeded_user.id, ["openai"], run_id="run-trial")
    assert keys == {"openai": OPENAI_KEY}
    assert "MARKED" not in await _redis_dump()
    stored = await trial_drafts.get("run-trial")
    assert "MARKED" not in json.dumps(stored.definition)


# ---------------------------------------------------------------------------
# Manual compaction
# ---------------------------------------------------------------------------
@pytest.fixture
def omni(monkeypatch, seeded_agent):
    agent = SimpleNamespace(id=seeded_agent.id, slug="omni", name="Omni", type="deep agent", owner_user_id=None)

    async def by_id(_agent_id):
        return agent

    monkeypatch.setattr(compaction_module, "get_agent_by_id", by_id)
    return agent


async def _answer(session_factory, user, agent) -> tuple[str, str]:
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name="Omni", title="T")
        db.add(conversation)
        await db.flush()
        question = MessageTable(conversation_id=conversation.id, sender="user", content="q")
        db.add(question)
        await db.flush()
        answer = MessageTable(conversation_id=conversation.id, parent_message_id=question.id, sender="ai",
                              content="a", agent_id=agent.id, streaming_status="completed", is_error=False,
                              checkpoint_thread_id="thread-1", checkpoint_id="cp-head")
        db.add(answer)
        await db.commit()
        return conversation.id, answer.id


async def test_manual_compaction_sends_the_keys_and_overrides(
    client, run_env, session_factory, seeded_user, omni,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.agents.on("GET", f"/agents/{uid}/omni/model-slots", httpx.Response(200, json=[
        {"slot": "main", "label": "Main", "default_spec": "anthropic:claude-opus-5"}]))
    from_override = {"main": "openai:gpt-6"}
    await _override(session_factory, uid, "omni", "main", "openai:gpt-6")
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", "/agents/omni/compact",
                      lambda r: (seen.append(r), httpx.Response(200, json={"status": "nothing_to_compact"}))[1])
    conversation_id, answer_id = await _answer(session_factory, seeded_user, omni)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/compact", json={"messageId": answer_id})
    assert response.status_code == 200, response.text
    [call] = seen
    assert _creds(call) == {"openai": OPENAI_KEY}
    assert json.loads(call.content)["config"]["context"]["model_overrides"] == from_override
    assert "MARKED" not in call.content.decode()


async def test_manual_compaction_is_refused_before_the_lock(client, run_env, session_factory, seeded_user, omni,
                                                            monkeypatch):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"], enabled=False)
    run_env.agents.on("GET", f"/agents/{uid}/omni/model-slots", httpx.Response(200, json=[
        {"slot": "main", "label": "Main", "default_spec": "openai:gpt-6"}]))
    taken: list[str] = []
    real_acquire = compaction_locks.acquire

    async def acquire(conversation_id):
        taken.append(conversation_id)
        return await real_acquire(conversation_id)

    monkeypatch.setattr(compaction_locks, "acquire", acquire)
    conversation_id, answer_id = await _answer(session_factory, seeded_user, omni)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/compact", json={"messageId": answer_id})
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "provider_inactive"
    assert taken == []


async def test_a_401_on_manual_compaction_marks_the_provider_broken(
    client, run_env, session_factory, seeded_user, omni,
):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.agents.on("GET", f"/agents/{uid}/omni/model-slots", httpx.Response(200, json=[
        {"slot": "main", "label": "Main", "default_spec": "openai:gpt-6"}]))
    run_env.agents.on("POST", "/agents/omni/compact", httpx.Response(
        401, json={"detail": {"code": "provider_key_invalid", "provider": "openai"}}))
    conversation_id, answer_id = await _answer(session_factory, seeded_user, omni)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/compact", json={"messageId": answer_id})
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "provider_key_invalid"
    assert await _state(session_factory, uid, "openai") == "broken"


async def _override(session_factory, user_id: str, slug: str, slot: str, spec: str) -> None:
    async with session_factory() as db:
        db.add(UserAgentModelOverrideTable(user_id=user_id, agent_slug=slug, slot=slot, model_spec=spec))
        await db.commit()


# ---------------------------------------------------------------------------
# Side calls and voice
# ---------------------------------------------------------------------------
async def test_titles_and_suggestions_run_on_the_overridden_main_model(run_env, session_factory, seeded_user,
                                                                      seeded_agent):
    uid = seeded_user.id
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.slots(uid)  # main: openai:gpt-6 by default
    await _override(session_factory, uid, seeded_agent.slug, "main", "anthropic:claude-opus-5")
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", "/titles/generate",
                      lambda r: (seen.append(r), httpx.Response(200, json={"titles": ["A", "B", "C"]}))[1])
    run_env.agents.on("POST", "/suggestions/generate", lambda r: (seen.append(r), httpx.Response(204))[1])
    async with session_factory() as db:
        model = await model_availability.side_call_model(db, uid, seeded_agent)
    assert model == "anthropic:claude-opus-5"
    assert await generate_conversation_title(MessageIn(sender="user", content="hi"), user_id=uid,
                                             model=model) in {"A", "B", "C"}
    # 204: agents had no key for the model → nothing, never a failure.
    assert await generate_conversation_suggestions(
        user_id=uid, model=model, agent_name=None, agent_description=None, recent_conversations=[]) == []
    # Only the main model's provider is sent, and the model travels in the body.
    assert [_creds(r) for r in seen] == [{"anthropic": ANTHROPIC_KEY}] * 2
    assert [json.loads(r.content)["model"] for r in seen] == ["anthropic:claude-opus-5"] * 2


async def test_side_calls_are_skipped_when_the_main_model_s_provider_is_off(run_env, seeded_user):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"], enabled=False)
    model = "anthropic:claude-opus-5"
    assert await generate_conversation_title(MessageIn(sender="user", content="hi"), user_id=uid, model=model) is None
    assert await generate_conversation_suggestions(
        user_id=uid, model=model, agent_name=None, agent_description=None, recent_conversations=[]) == []
    # Never moved to the provider that is on.
    assert run_env.agents.calls == []


# ---------------------------------------------------------------------------
# /rename with no text: POST /v1/conversations/{user}/{id}/title/generate
# ---------------------------------------------------------------------------
async def _branches(session_factory, user, agent) -> tuple[str, str, str]:
    """A conversation with two branches under one question; (conversation, leaf of A, leaf of B)."""
    async with session_factory() as db:
        conversation = ConversationTable(user_id=user.id, agent_id=agent.id, agent_name="Omni", title="Old")
        db.add(conversation)
        await db.flush()
        question = MessageTable(conversation_id=conversation.id, sender="user", content="Plan a trip to Crete")
        db.add(question)
        await db.flush()
        rows = {}
        for name in ("A", "B"):
            answer = MessageTable(conversation_id=conversation.id, parent_message_id=question.id, sender="ai",
                                  content=f"Answer {name}", agent_id=agent.id, streaming_status="completed")
            db.add(answer)
            await db.flush()
            follow = MessageTable(conversation_id=conversation.id, parent_message_id=answer.id, sender="user",
                                  content=f"Branch {name} follow-up")
            db.add(follow)
            await db.flush()
            rows[name] = follow.id
        await db.commit()
        return conversation.id, rows["A"], rows["B"]


async def test_retitle_writes_the_title_from_the_branch_on_screen(client, run_env, session_factory, seeded_user,
                                                                  seeded_agent):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", "/titles/generate",
                      lambda r: (seen.append(r), httpx.Response(200, json={"titles": ["Crete", "Crete", "Trip", "Plan"]}))[1])
    conversation_id, _leaf_a, leaf_b = await _branches(session_factory, seeded_user, seeded_agent)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/title/generate",
                                 json={"leafMessageId": leaf_b})
    assert response.status_code == 200, response.text
    assert response.json()["title"] in {"Crete", "Trip", "Plan"}
    [call] = seen
    assert _creds(call) == {"openai": OPENAI_KEY}
    body = json.loads(call.content)
    assert body["model"] == "openai:gpt-6"
    excerpt = body["user_input"][0]["content"]
    assert "User: Plan a trip to Crete" in excerpt and "Assistant: Answer B" in excerpt
    assert "Branch B follow-up" in excerpt and "Answer A" not in excerpt and "Branch A" not in excerpt
    async with session_factory() as db:
        assert (await db.get(ConversationTable, conversation_id)).title == response.json()["title"]


async def test_retitle_is_409_provider_inactive_when_the_main_model_is_off(client, run_env, session_factory,
                                                                           seeded_user, seeded_agent):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"], enabled=False)
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    run_env.slots(uid)
    conversation_id, leaf_a, _ = await _branches(session_factory, seeded_user, seeded_agent)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/title/generate",
                                 json={"leafMessageId": leaf_a})
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert detail["code"] == "provider_inactive" and detail["providers"] == ["openai"]
    assert detail["agentId"] == seeded_agent.id
    # Nothing was asked of any model, and the title is unchanged.
    assert [c for c in run_env.agents.calls if c.url.path == "/titles/generate"] == []
    async with session_factory() as db:
        assert (await db.get(ConversationTable, conversation_id)).title == "Old"


async def test_retitle_refuses_an_unknown_leaf_and_someone_else_s_conversation(client, run_env, session_factory,
                                                                              seeded_user, seeded_agent):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.slots(uid)
    conversation_id, _, _ = await _branches(session_factory, seeded_user, seeded_agent)
    response = await client.post(f"/v1/conversations/{uid}/{conversation_id}/title/generate",
                                 json={"leafMessageId": "not-a-message"})
    assert response.status_code == 404
    response = await client.post(f"/v1/conversations/{uid}/not-mine/title/generate", json={"leafMessageId": "x"})
    assert response.status_code == 404


async def test_speech_and_realtime_voice_use_openai_only(run_env, seeded_user):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    seen: list[httpx.Request] = []
    run_env.agents.on("POST", "/dictate/transcribe",
                      lambda r: (seen.append(r), httpx.Response(200, json={"text": "hello"}))[1])
    run_env.agents.on("POST", "/speech/read-aloud", lambda r: (seen.append(r), httpx.Response(
        200, content=b"ID3audio", headers={"content-type": "audio/mpeg"}))[1])
    run_env.agents.on("POST", "/realtime/session",
                      lambda r: (seen.append(r), httpx.Response(200, json={"sdp": "answer"}))[1])
    await transcribe_dictation_audio(b"wave", user_id=uid, filename="x.wav", content_type="audio/wav")
    await generate_read_aloud_audio("Hello", "shimmer", user_id=uid)
    await create_realtime_session_with_agents(user_id=uid, sdp="offer", model="m", voice="v",
                                              instructions="i", transcription_prompt="", metadata={})
    assert [_creds(r) for r in seen] == [{"openai": OPENAI_KEY}] * 3


@pytest.mark.parametrize("state", [{"enabled": False}, {"validation": "failed_auth"}])
async def test_voice_is_refused_without_openai_active(run_env, seeded_user, state):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"], **state)
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"])
    for call in (
        transcribe_dictation_audio(b"wave", user_id=uid, filename="x.wav", content_type="audio/wav"),
        generate_read_aloud_audio("Hello", None, user_id=uid),
        create_realtime_session_with_agents(user_id=uid, sdp="o", model="m", voice="v", instructions="i", transcription_prompt="", metadata={}),
    ):
        with pytest.raises(HTTPException) as refused:
            await call
        assert refused.value.status_code == 409
        assert refused.value.detail["providers"] == ["openai"]
    assert run_env.agents.calls == []


# ---------------------------------------------------------------------------
# Async tasks and workflow runs
# ---------------------------------------------------------------------------
async def test_a_live_task_gets_its_owners_active_keys(
    client, run_env, session_factory, seeded_user, seeded_agent, monkeypatch,
):
    uid = seeded_user.id
    monkeypatch.setattr(background_credentials, "get_agent_by_id", inference_start.get_agent_by_id)
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    await run_env.activate(uid, "anthropic", ANTHROPIC_KEY, models=["claude-opus-5"], enabled=False)
    run_env.slots(uid)
    async with session_factory() as db:
        conversation = ConversationTable(user_id=uid, agent_id=seeded_agent.id, agent_name="A", title="T")
        db.add(conversation)
        await db.flush()
        root = MessageTable(conversation_id=conversation.id, sender="ai", agent_id=seeded_agent.id)
        db.add(root)
        await db.flush()
        db.add(ConversationTaskTable(task_id="task-1", conversation_id=conversation.id, user_id=uid,
                                     root_run_id=root.id, name="researcher", status="running"))
        await db.commit()
    response = await client.post("/v1/internal/credentials", json={"user_id": uid, "task_id": "task-1"},
                                 headers=INTERNAL)
    assert response.status_code == 200
    # The tree needs OpenAI and Anthropic; only the active one is handed over.
    assert response.json()["providers"] == {"openai": OPENAI_KEY}
    assert response.headers["cache-control"] == "no-store"
    other = await client.post("/v1/internal/credentials", json={"user_id": "someone-else", "task_id": "task-1"},
                              headers=INTERNAL)
    assert other.status_code == 404 and "MARKED" not in other.text


async def test_a_workflow_leg_carries_its_llm_nodes_keys(run_env, seeded_user):
    uid = seeded_user.id
    await run_env.activate(uid, "openai", OPENAI_KEY, models=["gpt-6"])
    run_env.agents.on("GET", f"/workflows/{uid}/wf-1/versions/3", httpx.Response(200, json={
        "version_no": 3, "created_at": "2026-12-01T00:00:00Z", "created_by": "user",
        "spec": {"nodes": [{"kind": "llm", "config": {"model": "openai:gpt-6"}}]}}))
    headers = await workflow_runs.leg_provider_headers(uid, "wf-1", 3, "wr-1")
    assert json.loads(headers["X-Provider-Credentials"]) == {"openai": OPENAI_KEY}
