"""Read aloud: an answer spoken by a Realtime model, its sound streamed as it is made.

OpenAI retired its text-to-speech endpoint's models (2027-01-06); their successor
speaks only through the Realtime API. So one read-aloud is one WebSocket session
with the model voice mode already speaks with (``REALTIME_SPEAKER_MODEL``), told
to read what it gets word for word (``utils.realtime_speaker``). The session
stays on this side: the caller's key never leaves the service, and any client
that can play plain samples (web, phone, a script) hears the same voice.

* **It starts at once.** The model's audio is passed on as it arrives, so the
  first words are heard about a second after the request, whatever the length.
* **Piece by piece.** The text is cut at sentence ends (:func:`spoken_pieces`)
  and each piece is one response outside any conversation: a short text is read
  exactly, and the model has no history to start answering from.
* **Only what is listened to is paid for.** The model speaks several times
  faster than it is heard, so the next piece waits while more than
  ``_AHEAD_SECONDS`` of sound is still unheard. Someone who stops after a minute
  has not paid for the whole answer; closing the response closes the session.

The sound is 16-bit mono PCM at 24 kHz (:data:`PCM_MEDIA_TYPE`): the Realtime API
offers nothing compressed.
"""
from __future__ import annotations

import asyncio
import base64
import json
import re
import time
from collections import deque
from collections.abc import AsyncIterator
from contextlib import aclosing, asynccontextmanager
from typing import Any

from fastapi import HTTPException, status
from pydantic import SecretStr
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException

from core.error_handling import provider_error_handler
from core.logging import get_logger
from core.settings import settings
from harness.models.errors import key_invalid_error
from schema import ReadAloudRequest
from utils.realtime_speaker import normalize_realtime_voice, speaker_session_config

logger = get_logger(__name__)

SAMPLE_RATE = 24_000
_BYTES_PER_SECOND = SAMPLE_RATE * 2
PCM_MEDIA_TYPE = f"audio/pcm;rate={SAMPLE_RATE};channels=1"

#: A spoken piece's size: long enough to sound like one breath of a story, short
#: enough to be read exactly and to stay far below the per-response token cap.
_PIECE_CHARS = 450
#: How much sound may be waiting to be heard before the next piece is asked for.
_AHEAD_SECONDS = 40.0
#: The longest the model may stay silent while it is making a piece.
_EVENT_TIMEOUT_SECONDS = 20.0

# A sentence ends at its punctuation followed by a space (";" is the Greek
# question mark, "·" its semicolon), so "3.14" and "8:30" stay whole.
_SENTENCE_BREAK = re.compile(r"(?<=[.!?;…·])\s+")


class SpeechFailed(RuntimeError):
    """The Realtime model answered with an error, or with a piece it did not finish."""


class SpeechKeyRefused(RuntimeError):
    """OpenAI refused the caller's key: never worth a second try (so not an ``OSError``)."""


def _words(sentence: str) -> list[str]:
    """A sentence too long for one piece, cut between words."""
    parts: list[str] = []
    rest = sentence
    while len(rest) > _PIECE_CHARS:
        cut = rest.rfind(" ", _PIECE_CHARS // 2, _PIECE_CHARS)
        cut = cut if cut > 0 else _PIECE_CHARS
        parts.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    return [*parts, rest] if rest else parts


def spoken_pieces(text: str) -> list[str]:
    """``text`` as pieces to read one after the other: whole sentences, together up to ``_PIECE_CHARS``."""
    pieces: list[str] = []
    current = ""
    for line in text.splitlines():
        for index, sentence in enumerate(_SENTENCE_BREAK.split(line.strip())):
            for part in _words(sentence):
                # A line break is kept: the model pauses at it.
                joint = "\n" if index == 0 else " "
                if current and len(current) + len(part) + 1 > _PIECE_CHARS:
                    pieces.append(current)
                    current = ""
                current = f"{current}{joint}{part}" if current else part
    return [*pieces, current] if current else pieces


@asynccontextmanager
async def _reader(voice: str, api_key: SecretStr) -> AsyncIterator[ClientConnection]:
    """One Realtime session that only reads, open for as long as the block runs."""
    models = settings.runtime_models
    session = speaker_session_config(voice)
    session["audio"]["output"]["format"] = {"type": "audio/pcm", "rate": SAMPLE_RATE}
    try:
        socket = await connect(
            f"{models.realtime_speaker_ws_url}?model={models.realtime_speaker}",
            additional_headers={"Authorization": f"Bearer {api_key.get_secret_value()}"},
            open_timeout=models.realtime_speaker_timeout_seconds,
            close_timeout=1,
            max_size=None,
        )
    except InvalidStatus as exc:
        if exc.response.status_code in (401, 403):
            raise SpeechKeyRefused("OpenAI refused the key.") from exc
        raise
    async with socket:
        await socket.send(json.dumps({"type": "session.update", "session": session}))
        yield socket


def _key_refused(exc: Exception) -> bool:
    """Whether the session was closed over the key: OpenAI accepts the socket first and
    then closes it with ``invalid_request_error.invalid_api_key`` as the reason."""
    return isinstance(exc, ConnectionClosed) and exc.rcvd is not None and "invalid_api_key" in exc.rcvd.reason


def _raise_error(error: Any) -> None:
    """Raise what an ``error`` object of the Realtime API stands for (its code only: a message may quote the text)."""
    code = str((error or {}).get("code") or (error or {}).get("type") or "unknown")
    if code == "invalid_api_key":
        raise SpeechKeyRefused("OpenAI refused the key.")
    raise SpeechFailed(f"Realtime speech failed: {code}")


async def _read_piece(socket: ClientConnection, piece: str) -> AsyncIterator[bytes]:
    """The sound of one piece, chunk by chunk."""
    await socket.send(json.dumps({
        "type": "response.create",
        "response": {
            "conversation": "none",
            "output_modalities": ["audio"],
            "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": piece}]}],
        },
    }))
    while True:
        async with asyncio.timeout(_EVENT_TIMEOUT_SECONDS):
            event = json.loads(await socket.recv())
        kind = event.get("type")
        if kind == "response.output_audio.delta":
            yield base64.b64decode(event["delta"], validate=True)
        elif kind == "error":
            _raise_error(event.get("error"))
        elif kind == "response.done":
            response = event.get("response") or {}
            if response.get("status") != "completed":
                _raise_error((response.get("status_details") or {}).get("error") or {"code": response.get("status")})
            return


async def _speak(pieces: list[str], voice: str, api_key: SecretStr) -> AsyncIterator[bytes]:
    """The sound of every piece in order, over one session.

    A session that breaks between two pieces is opened again, once per piece; one
    that breaks in the middle of a piece ends the reading, since starting the
    piece over would say its beginning twice.
    """
    left = deque(pieces)
    started: float | None = None
    made = 0.0
    tried_again = False
    while left:
        sounded = False
        try:
            async with _reader(voice, api_key) as socket:
                while left:
                    if started is not None:
                        await asyncio.sleep(max(0.0, made - (time.monotonic() - started) - _AHEAD_SECONDS))
                    async with aclosing(_read_piece(socket, left[0])) as sound:
                        async for chunk in sound:
                            sounded = True
                            started = started if started is not None else time.monotonic()
                            made += len(chunk) / _BYTES_PER_SECOND
                            yield chunk
                    left.popleft()
                    sounded = tried_again = False
        except (WebSocketException, OSError, ValueError, SpeechFailed) as exc:  # TimeoutError is an OSError
            if _key_refused(exc):
                raise SpeechKeyRefused("OpenAI refused the key.") from exc
            if sounded or tried_again:
                raise
            tried_again = True
            logger.info("read_aloud_session_reopened", "Read-aloud session broke before a piece; opening another",
                        provider="openai", error_type=type(exc).__name__, pieces_left=len(left))


async def open_read_aloud(req: ReadAloudRequest, api_key: SecretStr) -> AsyncIterator[bytes]:
    """The sound of ``req.text`` on the caller's OpenAI key, as it is made.

    Returns once the first sound is there, so everything that can go wrong at the
    start is still an ordinary error: 400 with nothing to read, 401
    ``provider_key_invalid`` for a refused key, 502 otherwise.
    """
    model = settings.runtime_models.realtime_speaker
    pieces = spoken_pieces(req.text)
    if not pieces:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Text is required for read-aloud audio.")
    voice = normalize_realtime_voice(req.voice)
    asked = time.monotonic()
    sound = _speak(pieces, voice, api_key)
    try:
        first = await anext(sound)
    except SpeechKeyRefused as exc:
        raise key_invalid_error("openai") from exc
    except (WebSocketException, OSError, ValueError, SpeechFailed, StopAsyncIteration) as exc:
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="read_aloud_provider_failed",
            message="OpenAI read-aloud request failed",
            public_detail="Read-aloud is temporarily unavailable. Please try again.",
            provider="openai",
            operation="read_aloud",
            model=model,
            voice=voice,
        )
    logger.info("read_aloud_started", "Read-aloud sound started", provider="openai", model=model, voice=voice,
                text_length=len(req.text), pieces=len(pieces), first_sound_ms=round((time.monotonic() - asked) * 1000))

    async def body() -> AsyncIterator[bytes]:
        total = len(first)
        finished = False
        try:
            async with aclosing(sound):
                yield first
                async for chunk in sound:
                    total += len(chunk)
                    yield chunk
            finished = True
        finally:
            logger.info("read_aloud_ended", "Read-aloud sound ended", provider="openai", model=model,
                        finished=finished, audio_seconds=round(total / _BYTES_PER_SECOND, 1))

    return body()


__all__ = ["PCM_MEDIA_TYPE", "SAMPLE_RATE", "open_read_aloud", "spoken_pieces"]
