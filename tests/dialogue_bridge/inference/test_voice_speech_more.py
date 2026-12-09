"""Unit tests for ``engine.inference.voice`` and ``engine.inference.speech``.

Voice splits into pure helpers (normalization, likely languages, the
transcription hint) and DB-backed ones (the preferred voice), tested with the
``session_factory`` + ``seeded_*`` fixtures; the two speech proxies are tested
by monkeypatching ``<module>.httpx.AsyncClient`` with a fake client.
"""
from __future__ import annotations

import httpx
import pytest

import engine.inference.speech as speech_mod
import engine.inference.voice as voice_mod
from core.database import UserPreferencesTable
from schema import DictationResponse
from engine.inference.speech import (
    generate_read_aloud_audio,
    read_aloud_response,
    transcribe_dictation_audio,
)
from engine.inference.voice import (
    normalize_realtime_voice,
    preferred_realtime_voice,
    recent_texts,
    transcription_prompt,
)
from engine.inference.voice_languages import likely_languages, script_language, tag_language


# ---------------------------------------------------------------------------
# Fake httpx plumbing (response carries .json(), .content, .headers)
# ---------------------------------------------------------------------------
class FakeResponse:
    def __init__(
        self,
        *,
        status_code: int = 200,
        json_data=None,
        content: bytes = b"",
        headers: dict | None = None,
        raise_status: bool = False,
    ):
        self.status_code = status_code
        self._json_data = json_data
        self.content = content
        self.headers = headers or {}
        self._raise_status = raise_status

    def json(self):
        if isinstance(self._json_data, Exception):
            raise self._json_data
        return self._json_data

    def raise_for_status(self):
        if self._raise_status or self.status_code >= 400:
            request = httpx.Request("POST", "http://agents.test/x")
            response = httpx.Response(self.status_code, request=request)
            raise httpx.HTTPStatusError("boom", request=request, response=response)


class FakeClient:
    def __init__(self, handler):
        self._handler = handler

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, **kwargs):
        result = self._handler(url, kwargs)
        if isinstance(result, Exception):
            raise result
        return result


def install_fake_client(module, monkeypatch, handler):
    def factory(*args, **kwargs):
        return FakeClient(handler)

    monkeypatch.setattr(module.httpx, "AsyncClient", factory)


# ---------------------------------------------------------------------------
# voice.normalize_realtime_voice
# ---------------------------------------------------------------------------
def test_normalize_realtime_voice_supported_passthrough():
    assert normalize_realtime_voice("Shimmer") == "shimmer"


@pytest.mark.parametrize(
    "value",
    [
        # `nova` is a classic TTS voice, not a Realtime one — it must not pass.
        # It used to sit in the allow-list, so a `nova` written straight to the
        # DB validated here and then displayed as the first voice in a picker
        # that never offered it. Pinned as a regression case because the value
        # is plausible enough to be re-added by mistake.
        "nova",
        "does-not-exist",
        None,
    ],
    ids=["rejects-nova", "unsupported", "none"],
)
def test_normalize_realtime_voice_falls_back_to_default(value):
    assert normalize_realtime_voice(value) == "alloy"


# ---------------------------------------------------------------------------
# voice_languages: the languages a user likely speaks (no picker)
# ---------------------------------------------------------------------------
def test_a_scripts_language_and_a_browser_tags():
    assert script_language("Γεια σου, τι κάνεις;") == "el"
    assert script_language("Привет") == "ru"
    assert script_language("こんにちは世界") == "ja"  # kana before Han: not Chinese
    assert script_language("Hola, ¿qué tal?") is None  # Latin is ambiguous: no guess
    assert tag_language("el-GR") == "el" and tag_language("en_US") == "en"
    assert tag_language("xx-YY") is None and tag_language("<script>") is None


def test_a_greek_conversation_opens_in_greek_with_english_beside_it():
    assert likely_languages(["Hello", "Γεια σου"], ["en-US"]) == ["el", "en"]


def test_the_browser_decides_without_a_scripted_message():
    assert likely_languages(["Hola, ¿qué tal?"], ["el-GR", "en"]) == ["el", "en"]
    assert likely_languages([], ["fr-FR"]) == ["fr", "en"]
    # Unknown tags and nothing else: the configured default, English.
    assert likely_languages([], ["xx", "not a tag"]) == ["en"]


def test_someone_who_writes_greek_elsewhere_is_heard_in_greek_here():
    # A new (or Latin-only) conversation on an English browser: the user's other
    # conversations decide, before the browser.
    assert likely_languages(["Tubu namare"], ["en-US"], history_texts=["Γεια σου", "Hi"]) == ["el", "en"]
    # The open conversation's own script still comes first.
    assert likely_languages(["Привет"], ["en-US"], history_texts=["Γεια σου"]) == ["ru", "el"]


def test_at_most_two_languages_the_newest_script_first():
    assert likely_languages(["Привет", "Γεια"], ["de"]) == ["el", "ru"]


# ---------------------------------------------------------------------------
# voice.transcription_prompt / recent_texts
# ---------------------------------------------------------------------------
def test_the_transcription_hint_names_the_languages_and_unknown_codes_never_reach_it():
    assert transcription_prompt(["el", "en"]) == "The speaker speaks Greek or English."
    assert transcription_prompt(["zz"]) == ""
    assert recent_texts(None) == []


# ---------------------------------------------------------------------------
# voice.preferred_realtime_voice (DB)
# ---------------------------------------------------------------------------
async def test_preferred_realtime_voice_uses_requested(session_factory, seeded_user):
    async with session_factory() as session:
        voice = await preferred_realtime_voice(session, seeded_user.id, "Coral")
        assert voice == "coral"


async def test_preferred_realtime_voice_reads_preferences(session_factory, seeded_user):
    async with session_factory() as session:
        session.add(
            UserPreferencesTable(
                user_id=seeded_user.id,
                voice_mode_voice="sage",
            )
        )
        await session.commit()
    async with session_factory() as session:
        voice = await preferred_realtime_voice(session, seeded_user.id, None)
        assert voice == "sage"


async def test_preferred_realtime_voice_defaults_when_no_preferences(session_factory, seeded_user):
    async with session_factory() as session:
        voice = await preferred_realtime_voice(session, seeded_user.id, None)
        assert voice == "alloy"


async def test_transcribe_dictation_forwards_the_language_hint_and_dictation_sends_none(monkeypatch):
    sent: list = []
    install_fake_client(
        speech_mod,
        monkeypatch,
        lambda url, k: (sent.append(k.get("data")), FakeResponse(json_data={"text": "γεια"}))[1],
    )
    await transcribe_dictation_audio(user_id="u1", audio_bytes=b"wave", filename="x.wav",
                                     content_type="audio/wav", prompt="The speaker speaks Greek or English.")
    await transcribe_dictation_audio(user_id="u1", audio_bytes=b"wave", filename="x.wav", content_type="audio/wav")
    assert sent == [{"prompt": "The speaker speaks Greek or English."}, None]


# ---------------------------------------------------------------------------
# speech.read_aloud_response
# ---------------------------------------------------------------------------
async def test_read_aloud_response_streams_with_headers():
    response = read_aloud_response(b"audio-bytes", "audio/mpeg", "out.mp3")
    assert response.media_type == "audio/mpeg"
    assert response.headers["content-disposition"] == 'inline; filename="out.mp3"'
    assert response.headers["cache-control"] == "no-store"


# ---------------------------------------------------------------------------
# speech.transcribe_dictation_audio (httpx)
# ---------------------------------------------------------------------------
async def test_transcribe_dictation_empty_audio_400():
    with pytest.raises(Exception) as exc:
        await transcribe_dictation_audio(user_id="u1", audio_bytes=b"", filename="x.wav", content_type="audio/wav")
    assert getattr(exc.value, "status_code", None) == 400


async def test_transcribe_dictation_success(monkeypatch):
    install_fake_client(
        speech_mod,
        monkeypatch,
        lambda url, k: FakeResponse(json_data={"text": "transcribed"}),
    )
    result = await transcribe_dictation_audio(user_id="u1", audio_bytes=b"wave", filename="x.wav", content_type="audio/wav")
    assert isinstance(result, DictationResponse)
    assert result.text == "transcribed"


@pytest.mark.parametrize(
    ("make_reply", "expected_status"),
    [
        (lambda: FakeResponse(status_code=500, raise_status=True), 502),
        (lambda: httpx.ConnectError("x", request=httpx.Request("POST", "http://agents.test")), 503),
        (lambda: FakeResponse(json_data=ValueError("bad")), 502),
        (lambda: FakeResponse(json_data={"no_text": True}), 502),
    ],
    ids=["http-error", "request-error", "invalid-json", "invalid-payload"],
)
async def test_transcribe_dictation_upstream_failure(monkeypatch, make_reply, expected_status):
    install_fake_client(speech_mod, monkeypatch, lambda url, k: make_reply())
    with pytest.raises(Exception) as exc:
        await transcribe_dictation_audio(user_id="u1", audio_bytes=b"wave", filename="x.wav", content_type="audio/wav")
    assert getattr(exc.value, "status_code", None) == expected_status


# ---------------------------------------------------------------------------
# speech.generate_read_aloud_audio (httpx)
# ---------------------------------------------------------------------------
async def test_generate_read_aloud_empty_text_400():
    with pytest.raises(Exception) as exc:
        await generate_read_aloud_audio(user_id="u1", text="   ", voice="shimmer")
    assert getattr(exc.value, "status_code", None) == 400


async def test_generate_read_aloud_success(monkeypatch):
    install_fake_client(
        speech_mod,
        monkeypatch,
        lambda url, k: FakeResponse(content=b"mp3-bytes", headers={"content-type": "audio/mpeg; charset=x"}),
    )
    audio, content_type = await generate_read_aloud_audio(user_id="u1", text="Hello", voice="shimmer")
    assert audio == b"mp3-bytes"
    assert content_type == "audio/mpeg"


async def test_generate_read_aloud_defaults_content_type(monkeypatch):
    install_fake_client(
        speech_mod,
        monkeypatch,
        lambda url, k: FakeResponse(content=b"x", headers={}),
    )
    audio, content_type = await generate_read_aloud_audio(user_id="u1", text="Hello", voice=None)
    assert content_type == "audio/mpeg"


@pytest.mark.parametrize(
    ("make_reply", "expected_status"),
    [
        (lambda: FakeResponse(content=b"", headers={}), 502),
        (lambda: FakeResponse(status_code=500, raise_status=True), 502),
        (lambda: httpx.ConnectError("x", request=httpx.Request("POST", "http://agents.test")), 503),
    ],
    ids=["empty-audio", "http-error", "request-error"],
)
async def test_generate_read_aloud_upstream_failure(monkeypatch, make_reply, expected_status):
    install_fake_client(speech_mod, monkeypatch, lambda url, k: make_reply())
    with pytest.raises(Exception) as exc:
        await generate_read_aloud_audio(user_id="u1", text="Hello", voice="shimmer")
    assert getattr(exc.value, "status_code", None) == expected_status
