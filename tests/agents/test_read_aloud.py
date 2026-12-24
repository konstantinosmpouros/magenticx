"""Read aloud on the Realtime API (``utils/speech.py``), against a real WebSocket server.

The stand-in speaks the API's documented events, so what is checked is the whole
exchange: the session is one that only reads, every piece is asked for once and
in order, sound is passed on before the answer is finished, a session that
breaks between pieces is opened again, and nothing more is asked for once the
listener leaves or is far behind.
"""
from __future__ import annotations

import asyncio
import base64
import http
import importlib
import json

import pytest
from fastapi import HTTPException
from pydantic import SecretStr
from websockets.asyncio.server import serve

KEY = SecretStr("sk-test-caller")


class Provider:
    """The Realtime API as far as reading aloud goes."""

    def __init__(self) -> None:
        self.keys: list[str | None] = []
        self.sessions: list[dict] = []
        self.pieces: list[str] = []
        self.sound = b"\x01\x02" * 2_400  # 0.1 s
        self.refuse = False
        self.close_on_arrival: tuple[int, str] | None = None
        self.drop_before: set[int] = set()  # the n-th request answered by hanging up
        self.answer: list[dict] | None = None
        self.gone = asyncio.Event()

    def check(self, connection, request):
        self.keys.append(request.headers.get("Authorization"))
        return connection.respond(http.HTTPStatus.UNAUTHORIZED, "no") if self.refuse else None

    async def handle(self, socket) -> None:
        requests = 0
        if self.close_on_arrival:
            await socket.close(*self.close_on_arrival)
            return
        try:
            async for raw in socket:
                event = json.loads(raw)
                if event["type"] == "session.update":
                    self.sessions.append(event["session"])
                    continue
                requests += 1
                if len(self.pieces) in self.drop_before:
                    self.drop_before.remove(len(self.pieces))
                    await socket.close(1011)
                    return
                assert event["response"]["conversation"] == "none"
                self.pieces.append(event["response"]["input"][0]["content"][0]["text"])
                for reply in self.answer or [
                    {"type": "response.output_audio.delta", "delta": base64.b64encode(self.sound).decode()},
                    {"type": "response.done", "response": {"status": "completed"}},
                ]:
                    await socket.send(json.dumps(reply))
        finally:
            self.gone.set()


@pytest.fixture
async def provider(agents_service, monkeypatch):
    fake = Provider()
    async with serve(fake.handle, "127.0.0.1", 0, process_request=fake.check) as server:
        port = server.sockets[0].getsockname()[1]
        monkeypatch.setattr(agents_service.settings_module.settings.runtime_models, "realtime_speaker_ws_url",
                            f"ws://127.0.0.1:{port}/v1/realtime")
        yield fake


@pytest.fixture
def speech(agents_service):
    return importlib.import_module("utils.speech")


async def _all(speech, agents_service, text, voice="marin"):
    request = agents_service.schemas.ReadAloudRequest(text=text, voice=voice)
    return [chunk async for chunk in await speech.open_read_aloud(request, KEY)]


LONG = " ".join(f"This is sentence number {n}, and it says a little." for n in range(30))


def test_a_text_is_cut_only_between_sentences(speech):
    pieces = speech.spoken_pieces(LONG)
    assert len(pieces) > 1 and " ".join(pieces) == LONG
    assert all(len(piece) <= 450 and piece.endswith(".") for piece in pieces)
    assert speech.spoken_pieces("Title\n\nIt costs 3.14 at 8:30.") == ["Title\nIt costs 3.14 at 8:30."]
    assert speech.spoken_pieces(" \n ") == []
    unbroken = speech.spoken_pieces("λέξη " * 300)
    assert all(0 < len(piece) <= 450 for piece in unbroken)
    assert " ".join(unbroken) == ("λέξη " * 300).strip()


async def test_every_piece_is_read_in_order_by_a_session_that_only_reads(speech, agents_service, provider):
    chunks = await _all(speech, agents_service, LONG)
    assert provider.pieces == speech.spoken_pieces(LONG)
    assert b"".join(chunks) == provider.sound * len(provider.pieces)
    [session] = provider.sessions
    assert provider.keys == ["Bearer sk-test-caller"]
    assert session["audio"]["output"] == {"voice": "marin", "format": {"type": "audio/pcm", "rate": 24_000}}
    assert session["audio"]["input"] == {"turn_detection": None}
    assert "word for word" in session["instructions"]


async def test_the_route_streams_the_samples(client, agents_service, internal_headers, provider):
    response = await client.post("/speech/read-aloud", headers=internal_headers, json={"text": "Hi.", "voice": "nobody"})
    assert response.status_code == 200
    assert response.content == provider.sound
    assert response.headers["content-type"] == "audio/pcm;rate=24000;channels=1"
    assert provider.sessions[0]["audio"]["output"]["voice"] == "alloy"  # an unknown voice


async def test_a_refused_key_says_so(speech, agents_service, provider):
    provider.refuse = True
    with pytest.raises(HTTPException) as refused:
        await _all(speech, agents_service, "Hi.")
    assert refused.value.status_code == 401
    assert refused.value.detail == {"code": "provider_key_invalid", "provider": "openai"}
    provider.refuse = False
    # What OpenAI really does with a wrong key: it takes the socket, then closes it.
    provider.close_on_arrival = (3000, "invalid_request_error.invalid_api_key")
    with pytest.raises(HTTPException) as refused:
        await _all(speech, agents_service, "Hi.")
    assert refused.value.status_code == 401
    assert len(provider.keys) == 2  # not tried again with the same key
    provider.close_on_arrival = None
    provider.answer = [{"type": "error", "error": {"type": "invalid_request_error", "code": "invalid_api_key"}}]
    with pytest.raises(HTTPException) as refused:
        await _all(speech, agents_service, "Hi.")
    assert refused.value.status_code == 401


@pytest.mark.parametrize("answer", [
    [{"type": "error", "error": {"code": "server_error", "message": "x"}}],
    [{"type": "response.done", "response": {"status": "failed", "status_details": {"error": {"code": "quota"}}}}],
    [{"type": "response.done", "response": {"status": "completed"}}],
], ids=["error", "failed", "silence"])
async def test_a_reading_that_cannot_start_is_an_ordinary_error(speech, agents_service, provider, answer):
    provider.answer = answer
    with pytest.raises(HTTPException) as failed:
        await _all(speech, agents_service, "Hi.")
    assert failed.value.status_code == 502


async def test_nothing_to_read_opens_no_session(speech, agents_service, provider):
    with pytest.raises(HTTPException) as empty:
        await _all(speech, agents_service, "  ")
    assert empty.value.status_code == 400
    assert provider.keys == []


async def test_a_session_that_breaks_between_pieces_is_opened_again(speech, agents_service, provider):
    provider.drop_before = {1}
    chunks = await _all(speech, agents_service, LONG)
    assert provider.pieces == speech.spoken_pieces(LONG)
    assert b"".join(chunks) == provider.sound * len(provider.pieces)
    assert len(provider.sessions) == 2


async def test_a_piece_broken_in_the_middle_is_not_started_over(speech, agents_service, provider):
    provider.answer = [
        {"type": "response.output_audio.delta", "delta": base64.b64encode(provider.sound).decode()},
        {"type": "error", "error": {"code": "server_error"}},
    ]
    with pytest.raises(speech.SpeechFailed):
        await _all(speech, agents_service, "Hi.")
    assert provider.pieces == ["Hi."]


async def test_no_more_is_made_than_is_listened_to(speech, agents_service, provider, monkeypatch):
    monkeypatch.setattr(speech, "_AHEAD_SECONDS", 0.05)
    provider.sound = b"\x00\x00" * 24_000 * 5  # each piece is five seconds
    request = agents_service.schemas.ReadAloudRequest(text=LONG)
    sound = await speech.open_read_aloud(request, KEY)
    await anext(sound)
    waiting = asyncio.ensure_future(anext(sound))
    await asyncio.sleep(0.3)
    assert len(provider.pieces) == 1 and not waiting.done()
    waiting.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting
    await sound.aclose()
    await asyncio.wait_for(provider.gone.wait(), 3)  # the paid session is closed with the listener
