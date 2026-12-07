from __future__ import annotations

from types import SimpleNamespace

from core.database import AgentTable, UserPreferencesTable
from engine.inference.voice import build_voice_instructions
from router.inference import voice as voice_router


async def test_realtime_voice_session_creates_empty_conversation(client, seeded_user, seeded_agent, session_factory, monkeypatch):
    captured: dict = {}

    async with session_factory() as session:
        session.add(
            UserPreferencesTable(
                user_id=seeded_user.id,
                voice_mode_voice="cedar",
            )
        )
        await session.commit()

    async def fake_create_realtime_session_with_agents(**kwargs):
        captured.update(kwargs)
        return {"sdp": "answer-sdp", "model": kwargs["model"], "voice": kwargs["voice"]}

    monkeypatch.setattr(voice_router, "create_realtime_session_with_agents", fake_create_realtime_session_with_agents)

    response = await client.post(
        f"/v1/voice/realtime/{seeded_user.id}/session",
        json={
            "agentId": seeded_agent.id,
            "sdp": "offer-sdp",
            # No conversation yet: the browser's languages decide.
            "browserLanguages": ["el-GR", "en-US", "en"],
        },
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["sdp"] == "answer-sdp"
    assert payload["voice"] == "cedar"
    assert captured["sdp"] == "offer-sdp"
    assert captured["voice"] == "cedar"
    assert captured["metadata"]["user_id"] == seeded_user.id
    assert captured["metadata"]["conversation_id"] is None
    assert captured["metadata"]["agent_id"] == seeded_agent.id
    assert captured["metadata"]["voice_mode_languages"] == "el,en"
    assert "live voice conversation" in captured["instructions"]
    # Kept to the likely languages, opening in the first: never a third one.
    assert "the user speaks Greek or English. Open the conversation in Greek." in captured["instructions"]
    assert captured["transcription_prompt"] == "The speaker speaks Greek or English."


async def test_realtime_voice_session_refuses_too_many_browser_languages(client, seeded_user, seeded_agent):
    response = await client.post(
        f"/v1/voice/realtime/{seeded_user.id}/session",
        json={"agentId": seeded_agent.id, "sdp": "offer-sdp", "browserLanguages": ["en"] * 9},
    )
    assert response.status_code == 422


async def test_realtime_voice_event_persists_transcript(client, seeded_user, conversation_factory):
    conversation = await conversation_factory(
        title="Voice test",
        messages=[{"sender": "user", "type": "text", "content": "Existing context"}],
    )

    response = await client.post(
        f"/v1/voice/realtime/{seeded_user.id}/conversation-event",
        json={
            "conversationId": conversation["conversation_id"],
            "role": "assistant",
            "transcript": "Spoken answer",
            "itemId": "item-1",
            "responseId": "resp-1",
            "rawEvent": {"type": "response.audio_transcript.done"},
        },
    )

    assert response.status_code == 201
    payload = response.json()
    assert payload["message"]["sender"] == "ai"
    assert payload["message"]["content"] == "Spoken answer"
    assert payload["message"]["parentMessageId"] == conversation["message_ids"][-1]
    assert payload["message"]["rawEvents"] == [{"type": "response.audio_transcript.done"}]
    assert payload["summary"]["lastMessage"] == "Spoken answer"


# ---------------------------------------------------------------------------
# Voice mode's limits: every input bounded before any paid call
# ---------------------------------------------------------------------------
async def test_a_greek_conversation_opens_voice_in_greek(client, seeded_user, seeded_agent, conversation_factory, monkeypatch):
    captured: dict = {}

    async def fake(**kwargs):
        captured.update(kwargs)
        return {"sdp": "answer-sdp"}

    monkeypatch.setattr(voice_router, "create_realtime_session_with_agents", fake)
    conversation = await conversation_factory(
        title="Greek", messages=[{"sender": "user", "type": "text", "content": "Γεια σου, τι κάνεις;"}],
    )
    response = await client.post(f"/v1/voice/realtime/{seeded_user.id}/session", json={
        "agentId": seeded_agent.id, "conversationId": conversation["conversation_id"], "sdp": "offer-sdp",
        "browserLanguages": ["en-US"],
    })
    assert response.status_code == 200
    assert captured["metadata"]["voice_mode_languages"] == "el,en"
    assert "Open the conversation in Greek." in captured["instructions"]
    assert "Γεια σου" in captured["instructions"]


async def test_another_agents_conversation_starts_voice_without_its_context(
    client, seeded_user, conversation_factory, session_factory, monkeypatch,
):
    captured: dict = {}

    async def fake(**kwargs):
        captured.update(kwargs)
        return {"sdp": "answer-sdp"}

    monkeypatch.setattr(voice_router, "create_realtime_session_with_agents", fake)
    conversation = await conversation_factory(
        title="Other", messages=[{"sender": "user", "type": "text", "content": "Γεια"}],
    )
    async with session_factory() as session:
        other = AgentTable(slug="other-agent", name="Other", description="", icon="bot", is_active=True)
        session.add(other)
        await session.commit()
        await session.refresh(other)
    response = await client.post(f"/v1/voice/realtime/{seeded_user.id}/session", json={
        "agentId": other.id, "conversationId": conversation["conversation_id"], "sdp": "offer-sdp",
        "browserLanguages": ["en-US"],
    })
    # Not refused: the picker moved on, voice still starts, without that history.
    assert response.status_code == 200
    assert "Recent conversation context" not in captured["instructions"]
    assert captured["metadata"]["voice_mode_languages"] == "en"


async def test_an_oversized_offer_is_refused_before_any_call(client, seeded_user, seeded_agent, monkeypatch):
    called: list = []

    async def fake(**kwargs):
        called.append(kwargs)
        return {"sdp": "answer-sdp"}

    monkeypatch.setattr(voice_router, "create_realtime_session_with_agents", fake)
    response = await client.post(f"/v1/voice/realtime/{seeded_user.id}/session", json={
        "agentId": seeded_agent.id, "sdp": "v" * 20_001,
    })
    assert response.status_code == 422 and called == []


async def test_a_transcript_or_raw_event_over_its_limit_is_refused(client, seeded_user, conversation_factory):
    conversation = await conversation_factory(title="Voice", messages=[{"sender": "user", "type": "text", "content": "Hi"}])
    base = {"conversationId": conversation["conversation_id"], "role": "user"}
    too_long = await client.post(f"/v1/voice/realtime/{seeded_user.id}/conversation-event",
                                 json={**base, "transcript": "a" * 20_001})
    assert too_long.status_code == 422
    too_big = await client.post(f"/v1/voice/realtime/{seeded_user.id}/conversation-event",
                                json={**base, "transcript": "ok", "rawEvent": {"blob": "x" * 17_000}})
    assert too_big.status_code == 422


def test_the_voice_instruction_stays_under_the_agents_services_cap():
    agent = SimpleNamespace(name="Aria", description="d" * 50_000)
    conversation = SimpleNamespace(messages=[SimpleNamespace(sender="user", content="x" * 5_000)] * 8)
    text = build_voice_instructions(agent, conversation=conversation, languages=["en"])
    assert len(text) <= 16_000
    assert "d" * 2_001 not in text  # the description is cut at 2,000
