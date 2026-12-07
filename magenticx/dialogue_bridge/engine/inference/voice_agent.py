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

Both are bounded (the audio by the dictation cap, the text by
``VOICE_SPEAK_MAX_CHARS``) and rate limited on their own bucket.

* :func:`warm_mcp_sessions` — when voice mode starts, the user's MCP sessions
  are opened ahead of the first turn (agents ``POST /mcp/warm``), so that turn
  does not wait seconds for the connections. Off the request: the browser does
  not wait for it, and a failure only means the first turn opens them itself.
"""
from __future__ import annotations

import asyncio

import httpx
from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.security.tls import get_httpx_verify
from core.settings import settings
from engine.agents.mcp_access import build_bundle
from engine.inference import voice_languages
from engine.inference.speech import generate_read_aloud_audio, transcribe_dictation_audio
from engine.inference.spoken_answer import speakable
from engine.inference.voice import load_owned_voice_conversation, recent_texts, transcription_prompt
from schema import DictationResponse

logger = get_logger(__name__)

_MCP_WARM_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/mcp/warm"
#: Opening a user's sessions: each server has its own connect deadline at the
#: agents service; this bounds the whole call.
_MCP_WARM_TIMEOUT_SECONDS = 30.0
#: Warm-ups in flight, held so the event loop keeps them.
_warming: set[asyncio.Task[None]] = set()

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
    languages = voice_languages.likely_languages(recent_texts(conversation), browser_languages)
    return await transcribe_dictation_audio(
        audio,
        user_id=user_id,
        filename=filename,
        content_type=content_type,
        prompt=transcription_prompt(languages),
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


async def warm_mcp_sessions(db: AsyncSession, user_id: str) -> bool:
    """Start opening the user's MCP sessions at the agents service; ``False`` when they have none.

    The bundle (the user's servers and their credentials) is built here, as for
    a run, and sent once, in the request body only.
    """
    bundle = await build_bundle(db, user_id)
    if bundle is None or not bundle.servers:
        return False
    body = {"user_id": user_id, "mcp_access": bundle.wire()}
    task = asyncio.create_task(_post_warm(body, get_context().get("request_id")))
    _warming.add(task)
    task.add_done_callback(_warming.discard)
    return True


async def _post_warm(body: dict, request_id: str | None) -> None:
    """Ask the agents service to open the sessions; a failure is logged, never raised."""
    try:
        async with httpx.AsyncClient(timeout=_MCP_WARM_TIMEOUT_SECONDS, verify=get_httpx_verify()) as client:
            response = await client.post(_MCP_WARM_ENDPOINT, json=body, headers=internal_service_headers(request_id))
            response.raise_for_status()
    except httpx.HTTPError as exc:
        logger.info("mcp_warm_failed", "MCP sessions could not be opened ahead of voice mode",
                    error_type=type(exc).__name__)


__all__ = ["parse_browser_languages", "speak", "transcribe_turn", "warm_mcp_sessions"]
