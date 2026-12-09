"""Voice mode running the real agent: transcribing a spoken turn, speaking the answer.

The turn itself goes through the ordinary inference routes (covered there);
these are the two audio calls around it, on the user's own key.
"""
from __future__ import annotations

from engine.inference import voice_agent
from engine.inference.voice_agent import parse_browser_languages
from router.inference import voice_agent as voice_agent_router
from schema import DictationResponse, VoiceSpeakerOut

WAV = ("turn.wav", b"RIFF....WAVEfmt ", "audio/wav")


async def test_a_turn_is_transcribed_with_the_conversations_languages(client, seeded_user, conversation_factory, monkeypatch):
    seen: dict = {}

    async def fake_transcribe(audio, **kwargs):
        seen.update(kwargs)
        return DictationResponse(text="Γεια σου")

    monkeypatch.setattr(voice_agent, "transcribe_dictation_audio", fake_transcribe)
    conversation = await conversation_factory(
        title="Greek", messages=[{"sender": "user", "type": "text", "content": "Καλημέρα"}],
    )
    response = await client.post(
        f"/v1/voice/agent/{seeded_user.id}/transcribe",
        files={"audio": WAV},
        data={"conversationId": conversation["conversation_id"], "browserLanguages": "en-US,en"},
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"text": "Γεια σου"}
    assert seen["prompt"] == "The speaker speaks Greek or English."
    assert seen["languages"] == ["el", "en"]


async def test_a_new_conversation_follows_the_user_s_other_conversations(client, seeded_user, conversation_factory, monkeypatch):
    seen: dict = {}

    async def fake_transcribe(audio, **kwargs):
        seen.update(kwargs)
        return DictationResponse(text="Γεια")

    monkeypatch.setattr(voice_agent, "transcribe_dictation_audio", fake_transcribe)
    await conversation_factory(title="Older", messages=[{"sender": "user", "type": "text", "content": "Καλημέρα σου"}])
    response = await client.post(
        f"/v1/voice/agent/{seeded_user.id}/transcribe", files={"audio": WAV}, data={"browserLanguages": "en-US"},
    )
    assert response.status_code == 200
    assert seen["languages"] == ["el", "en"]  # Greek elsewhere beats an English browser


async def test_a_new_conversations_turn_follows_the_browser(client, seeded_user, monkeypatch):
    seen: dict = {}

    async def fake_transcribe(audio, **kwargs):
        seen.update(kwargs)
        return DictationResponse(text="Bonjour")

    monkeypatch.setattr(voice_agent, "transcribe_dictation_audio", fake_transcribe)
    response = await client.post(
        f"/v1/voice/agent/{seeded_user.id}/transcribe", files={"audio": WAV}, data={"browserLanguages": "fr-FR"},
    )
    assert response.status_code == 200
    assert seen["prompt"] == "The speaker speaks French or English."


async def test_a_turn_refuses_what_is_not_audio(client, seeded_user):
    response = await client.post(
        f"/v1/voice/agent/{seeded_user.id}/transcribe", files={"audio": ("x.txt", b"hello", "text/plain")},
    )
    assert response.status_code == 415


async def test_the_answer_is_spoken_without_its_addresses(client, seeded_user, monkeypatch):
    seen: dict = {}

    async def fake_speech(text, voice, *, user_id):
        seen.update(text=text, voice=voice)
        return b"ID3audio", "audio/mpeg"

    monkeypatch.setattr(voice_agent, "generate_read_aloud_audio", fake_speech)
    response = await client.post(
        f"/v1/voice/agent/{seeded_user.id}/speak",
        json={"text": "See **the docs** at https://example.com [src:ab12cd].", "voice": "coral"},
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "audio/mpeg"
    assert response.content == b"ID3audio"
    assert "https://" not in seen["text"] and "**" not in seen["text"] and "[src:" not in seen["text"]
    assert seen["voice"] == "coral"


async def test_speaking_refuses_too_long_or_unspeakable_text(client, seeded_user, monkeypatch):
    async def fake_speech(text, voice, *, user_id):
        return b"ID3audio", "audio/mpeg"

    monkeypatch.setattr(voice_agent, "generate_read_aloud_audio", fake_speech)
    too_long = await client.post(f"/v1/voice/agent/{seeded_user.id}/speak", json={"text": "a" * 601})
    assert too_long.status_code == 413
    nothing = await client.post(f"/v1/voice/agent/{seeded_user.id}/speak", json={"text": "https://example.com"})
    assert nothing.status_code == 400


def test_browser_languages_are_bounded():
    assert parse_browser_languages("el-GR, en ,,x" + "y" * 40) == ["el-GR", "en"]
    assert len(parse_browser_languages(",".join(["en"] * 20))) == 8
    assert parse_browser_languages(None) == []



async def test_the_realtime_voice_trades_the_offer_for_openai_s_answer(client, seeded_user, monkeypatch):
    seen: dict = {}

    async def fake_open(sdp, voice, *, user_id):
        seen.update(sdp=sdp, voice=voice, user_id=user_id)
        return VoiceSpeakerOut(sdp="v=0 answer", model="gpt-realtime-2.1-mini", voice=voice)

    monkeypatch.setattr(voice_agent_router, "open_speaker", fake_open)
    response = await client.post(f"/v1/voice/agent/{seeded_user.id}/speaker", json={"sdp": "v=0 offer", "voice": "marin"})
    assert response.status_code == 200, response.text
    assert response.json() == {"sdp": "v=0 answer", "model": "gpt-realtime-2.1-mini", "voice": "marin"}
    assert seen == {"sdp": "v=0 offer", "voice": "marin", "user_id": seeded_user.id}


async def test_the_realtime_voice_refuses_an_oversized_offer(client, seeded_user):
    response = await client.post(f"/v1/voice/agent/{seeded_user.id}/speaker", json={"sdp": "x" * 20_001})
    assert response.status_code == 422
