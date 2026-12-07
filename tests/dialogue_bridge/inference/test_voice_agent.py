"""Voice mode running the real agent: transcribing a spoken turn, speaking the answer.

The turn itself goes through the ordinary inference routes (covered there);
these are the two audio calls around it, on the user's own key.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace

from engine.inference import voice_agent
from engine.inference.voice_agent import parse_browser_languages
from schema import DictationResponse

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


async def test_starting_voice_mode_warms_the_user_s_mcp_sessions(client, seeded_user, monkeypatch):
    posted: list[dict] = []

    async def fake_bundle(_db, user_id):
        assert user_id == seeded_user.id
        return SimpleNamespace(servers=[object()], wire=lambda: {"servers": ["s"]})

    async def fake_post(body, _request_id):
        posted.append(body)

    monkeypatch.setattr(voice_agent, "build_bundle", fake_bundle)
    monkeypatch.setattr(voice_agent, "_post_warm", fake_post)
    response = await client.post(f"/v1/voice/agent/{seeded_user.id}/warm")
    assert response.status_code == 202
    assert response.json() == {"warming": True}
    await asyncio.gather(*list(voice_agent._warming))
    assert posted == [{"user_id": seeded_user.id, "mcp_access": {"servers": ["s"]}}]


async def test_no_mcp_servers_means_nothing_to_warm(client, seeded_user, monkeypatch):
    async def no_bundle(_db, _user_id):
        return None

    monkeypatch.setattr(voice_agent, "build_bundle", no_bundle)
    response = await client.post(f"/v1/voice/agent/{seeded_user.id}/warm")
    assert response.status_code == 202
    assert response.json() == {"warming": False}
