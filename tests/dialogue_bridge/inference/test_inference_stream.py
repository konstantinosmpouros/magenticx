from __future__ import annotations

from types import SimpleNamespace

from router.inference import speech as speech_router


async def test_dictation_route_returns_transcript(client, seeded_user, monkeypatch):
    async def fake_transcribe(audio_bytes, *, filename, content_type, **_):
        assert audio_bytes == b"wave-data"
        assert filename == "memo.wav"
        assert content_type == "audio/wav"
        return SimpleNamespace(text="transcribed text")

    monkeypatch.setattr(speech_router, "transcribe_dictation_audio", fake_transcribe)

    response = await client.post(
        f"/v1/speech/dictation/{seeded_user.id}",
        files={"audio": ("memo.wav", b"wave-data", "audio/wav")},
    )

    assert response.status_code == 200
    assert response.json() == {"text": "transcribed text"}


async def test_read_aloud_preview_route_streams_sample_audio(client, seeded_user, monkeypatch):
    # `shimmer` has to be a voice in settings.voice.supported_realtime_voices —
    # the route clamps anything else to the default, so an unsupported value here
    # would assert the fallback rather than the pass-through this test is about.
    async def fake_speech_audio(text, voice, **_):
        assert text == "Hey! I am your AI speaker."
        assert voice == "shimmer"
        return b"preview-audio", "audio/wav"

    monkeypatch.setattr(speech_router, "speech_audio", fake_speech_audio)

    response = await client.post(
        f"/v1/speech/read-aloud-preview/{seeded_user.id}",
        json={"voice": "shimmer", "text": "Hey! I am your AI speaker."},
    )

    assert response.status_code == 200
    assert response.content == b"preview-audio"
    assert response.headers["content-type"].startswith("audio/")
    assert "read-aloud-preview-shimmer" in response.headers["content-disposition"]
