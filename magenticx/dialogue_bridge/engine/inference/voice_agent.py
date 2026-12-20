"""Voice mode that runs the real agent: hearing a spoken turn, speaking the answer.

Voice mode used to be an OpenAI Realtime session answering on its own — no
tools, no memory, nothing saved. Now a spoken turn is an ordinary message of the
conversation, run by the agent like any other, and the answer is read out as it
streams. The browser does the listening (it finds where a spoken turn starts and
ends) and sends the conversation's message; the bridge does the two paid audio
calls, on the user's own OpenAI key (plan 47 §3.6):

* :func:`transcribe_turn` — one spoken turn to text, with the likely-languages
  hint (``voice_languages``) so a short Greek phrase is not written down as
  Spanish. The conversation it belongs to, if any, must be the user's.
* :func:`speak` — one piece of the streaming answer to speech. The browser sends
  the answer a sentence or a few at a time as it arrives, so the first words are
  heard before the agent has finished. The text is made speakable first
  (``spoken_answer.speakable``: no address read out, no Markdown punctuation).

* :func:`open_speaker` — the experimental realtime voice: instead of one
  :func:`speak` call per piece, the browser opens one WebRTC session with a
  Realtime model that reads each piece aloud, its audio streamed as it is made.
  Only the SDP offer and answer pass through here (to the agents service, on
  the user's key); the audio goes between the browser and OpenAI.

All are bounded (the audio by the dictation cap, the text by
``VOICE_SPEAK_MAX_CHARS``, the offer by the schema) and rate limited on their
own bucket.
"""
from __future__ import annotations

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.error_handling import upstream_error_handler
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.http.peers import peer_client
from core.settings import settings
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.inference import voice_languages
from engine.inference.speech import generate_read_aloud_audio, transcribe_dictation_audio
from engine.inference.spoken_answer import speakable
from engine.inference.voice import (
    load_owned_voice_conversation,
    recent_history_texts,
    recent_texts,
    transcription_prompt,
)
from schema import DictationResponse, VoiceSpeakerOut

#: How many browser language tags a turn may name.
_MAX_BROWSER_LANGUAGES = 8


def parse_browser_languages(raw: str | None) -> list[str]:
    """The browser's language tags from a comma-separated form field, at most eight."""
    tags = [tag.strip() for tag in (raw or "").split(",") if tag.strip()]
    return [tag for tag in tags if len(tag) <= 35][:_MAX_BROWSER_LANGUAGES]


async def transcribe_turn(
    db: AsyncSession,
    *,
    user_id: str,
    audio: bytes,
    filename: str | None,
    content_type: str | None,
    conversation_id: str | None,
    browser_languages: list[str],
) -> DictationResponse:
    """One spoken turn to text, hinted with the languages the user likely speaks."""
    conversation = await load_owned_voice_conversation(db, user_id, conversation_id) if conversation_id else None
    languages = voice_languages.likely_languages(
        recent_texts(conversation),
        browser_languages,
        history_texts=await recent_history_texts(db, user_id),
    )
    return await transcribe_dictation_audio(
        audio,
        user_id=user_id,
        filename=filename,
        content_type=content_type,
        prompt=transcription_prompt(languages),
        languages=languages,
    )


async def speak(text: str, voice: str, *, user_id: str) -> tuple[bytes, str]:
    """Speech for one piece of an answer, made speakable; 400 when nothing is left to say."""
    if len(text) > settings.voice.speak_max_chars:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"Send at most {settings.voice.speak_max_chars} characters at a time.",
        )
    spoken = speakable(text).strip()
    if not spoken:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Nothing to say in this text.")
    return await generate_read_aloud_audio(spoken, voice, user_id=user_id)


logger = get_logger(__name__)

_SPEAKER_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/voice/speaker-session"


async def open_speaker(sdp: str, voice: str, *, user_id: str) -> VoiceSpeakerOut:
    """OpenAI's WebRTC answer for the browser's offer: the realtime reader, on the user's own key.

    Not retried: each attempt would open another paid session.
    """
    headers = internal_service_headers(get_context().get("request_id"))
    headers.update(await provider_delivery.required_headers(user_id, ["openai"], kind="voice_speaker"))
    try:
        async with peer_client(settings.http.generation_timeout) as client:
            response = await client.post(_SPEAKER_ENDPOINT, json={"sdp": sdp, "voice": voice}, headers=headers)
            response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        await provider_lifecycle.raise_if_key_rejected(user_id, exc.response, source="voice_speaker")
        upstream_error_handler.raise_http_error(
            logger, exc,
            event="voice_speaker_upstream_failed",
            message="Realtime reader session request failed",
            public_detail="The realtime voice is unavailable right now. Please try again.",
            upstream_service="agents", operation="voice_speaker",
        )
    except httpx.RequestError as exc:
        upstream_error_handler.raise_request_error(
            logger, exc,
            event="voice_speaker_upstream_unavailable",
            message="Realtime reader session request could not be completed",
            public_detail="The realtime voice is unavailable right now. Please try again.",
            upstream_service="agents", operation="voice_speaker",
        )
    try:
        return VoiceSpeakerOut.model_validate(response.json())
    except (ValueError, ValidationError) as exc:
        upstream_error_handler.raise_invalid_response(
            logger, exc,
            event="voice_speaker_invalid_payload",
            message="Realtime reader session returned an invalid payload",
            public_detail="The realtime voice is unavailable right now. Please try again.",
            upstream_service="agents", operation="voice_speaker",
        )


__all__ = ["open_speaker", "parse_browser_languages", "speak", "transcribe_turn"]
