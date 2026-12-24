"""The Realtime model that only reads: its session, and voice mode's way into it.

Speech comes from one Realtime-API model (``REALTIME_SPEAKER_MODEL``,
``gpt-realtime-2.1-mini``) told to read every piece it gets word for word. The
session is described here once (:func:`speaker_session_config`) and used two ways:

* **Read aloud** (``utils.speech``) opens it over a WebSocket from this service.
* **Voice mode** opens it from the browser over WebRTC, one session per voice
  session, for the shortest way from the model to the ear.
  :func:`open_speaker_session` only trades the browser's SDP offer for OpenAI's
  answer (the unified ``/v1/realtime/calls`` interface) on the caller's own
  OpenAI key, so the key never reaches the browser.

The model never hears the user (no turn detection; the browser sends it silence)
and never answers on its own: each piece is an out-of-band response with no
conversation.
"""
from __future__ import annotations

import json
from typing import Any

import httpx
from pydantic import SecretStr

from core.error_handling import provider_error_handler
from core.logging import get_logger
from core.settings import settings
from harness.models.errors import key_invalid_error
from schema import SpeakerSessionResponse

logger = get_logger(__name__)

#: How much of an upstream error body is kept for the log (never the request).
_ERROR_BODY_MAX_CHARS = 500


#: Last-resort voice. A constant, not a setting: the bridge resolves the voice
#: from the user's ``voice_mode_voice`` preference and always passes one.
_FALLBACK_VOICE = "alloy"


def normalize_realtime_voice(voice: str | None) -> str:
    """``voice`` if the Realtime API has it, else the fallback."""
    selected = (voice or _FALLBACK_VOICE).strip().lower()
    return selected if selected in settings.runtime_models.realtime_voices else _FALLBACK_VOICE


def speaker_session_config(voice: str) -> dict[str, Any]:
    """The Realtime session that reads: audio out only, no turn detection, the reader's instructions."""
    models = settings.runtime_models
    return {
        "type": "realtime",
        "model": models.realtime_speaker,
        "instructions": models.realtime_speaker_instructions,
        "output_modalities": ["audio"],
        # There is nothing to think about in reading: it starts sooner and strays less.
        "reasoning": {"effort": "minimal"},
        "max_output_tokens": models.realtime_speaker_max_output_tokens,
        "audio": {
            # It never listens: the browser sends silence and asks for each piece itself.
            "input": {"turn_detection": None},
            "output": {"voice": voice},
        },
    }


async def open_speaker_session(sdp: str, voice: str | None, api_key: SecretStr) -> SpeakerSessionResponse:
    """OpenAI's SDP answer for the browser's offer, on the caller's key; 401 ``provider_key_invalid`` when refused."""
    models = settings.runtime_models
    resolved_voice = normalize_realtime_voice(voice)
    files = {
        "sdp": (None, sdp),
        "session": (None, json.dumps(speaker_session_config(resolved_voice))),
    }
    try:
        async with httpx.AsyncClient(timeout=models.realtime_speaker_timeout_seconds) as client:
            response = await client.post(
                models.realtime_speaker_url,
                headers={"Authorization": f"Bearer {api_key.get_secret_value()}"},
                files=files,
            )
            response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in (401, 403):
            raise key_invalid_error("openai") from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="realtime_speaker_http_error",
            message="OpenAI Realtime reader session request failed",
            public_detail="The realtime voice is unavailable right now. Please try again.",
            provider="openai",
            operation="realtime_speaker",
            model=models.realtime_speaker,
            upstream_status_code=exc.response.status_code,
            upstream_response_body=exc.response.text[:_ERROR_BODY_MAX_CHARS],
        )
    except httpx.RequestError as exc:
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="realtime_speaker_unreachable",
            message="OpenAI Realtime reader session request could not be completed",
            public_detail="The realtime voice is unavailable right now. Please try again.",
            provider="openai",
            operation="realtime_speaker",
            model=models.realtime_speaker,
        )
    logger.info("realtime_speaker_opened", "Realtime reader session opened", provider="openai",
                model=models.realtime_speaker, voice=resolved_voice)
    return SpeakerSessionResponse(sdp=response.text, model=models.realtime_speaker, voice=resolved_voice)


__all__ = ["normalize_realtime_voice", "open_speaker_session", "speaker_session_config"]
