import httpx
from fastapi import HTTPException, status
from core.logging import get_context, get_logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AgentTable, ConversationTable, UserPreferencesTable
from core.error_handling import upstream_error_handler
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from core.security.tls import get_httpx_verify
from engine.account import providers
from engine.inference import voice_languages
from utils.validators import validate_convId_full


logger = get_logger(__name__)

_REALTIME_SESSION_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/realtime/session"


def normalize_realtime_voice(voice: str | None) -> str:
    selected = (voice or settings.voice.default_realtime_voice).strip().lower()
    return selected if selected in settings.voice.supported_realtime_voices else settings.voice.default_realtime_voice


async def load_realtime_agent(db: AsyncSession, agent_id: str) -> AgentTable:
    result = await db.execute(select(AgentTable).where(AgentTable.id == agent_id, AgentTable.is_active == True))
    agent = result.scalar_one_or_none()
    if not agent:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown or inactive agent.")
    return agent


async def load_owned_voice_conversation(db: AsyncSession, user_id: str, conversation_id: str) -> ConversationTable:
    return await validate_convId_full(user_id, conversation_id, db)


def recent_history_for_voice_instructions(conversation: ConversationTable) -> str:
    messages = list(getattr(conversation, "messages", []) or [])[-8:]
    lines: list[str] = []
    for message in messages:
        content = (message.content or "").strip()
        if not content:
            continue
        role = "User" if message.sender == "user" else "Assistant"
        lines.append(f"{role}: {content[:800]}")
    return "\n".join(lines)


#: An agent's description in the voice instruction is cut here: it introduces
#: the persona, it is not a document.
_DESCRIPTION_MAX_CHARS = 2000
#: The instruction's ceiling, under the agents service's 20,000-character limit.
_INSTRUCTIONS_MAX_CHARS = 16000


def recent_texts(conversation: ConversationTable | None) -> list[str]:
    """The conversation's message texts, oldest first: what its languages are read from."""
    if conversation is None:
        return []
    return [(message.content or "") for message in (getattr(conversation, "messages", []) or [])]


def build_voice_instructions(
    agent: AgentTable,
    conversation: ConversationTable | None = None,
    languages: list[str] | None = None,
) -> str:
    """The realtime session's system instruction: who it is, the context, and its languages.

    ``languages`` are the codes the user is likely to speak, most likely first
    (``voice_languages.likely_languages``). The model is kept to them: it opens
    in the first, mirrors whichever of them the user speaks, holds the current
    one through a short or unclear utterance, and moves to another language only
    for a full sentence in it — never to one the user did not speak (the Greek
    heard as Spanish this exists to stop). Only names from the known-language
    table reach the text, never client input.
    """
    recent_history = recent_history_for_voice_instructions(conversation) if conversation else ""
    names = voice_languages.language_names(languages or []) or ["English"]
    spoken = " or ".join(names)
    parts = [
        f"You are {agent.name}.",
        (agent.description or "")[:_DESCRIPTION_MAX_CHARS],
        "You are speaking in a live voice conversation. Keep responses concise, natural, and interruptible.",
        (
            f"Language: the user speaks {spoken}. Open the conversation in {names[0]}. Reply in the "
            "language of the user's last utterance, as long as it is one of these. If an utterance is "
            "short or unclear, keep the language you are already speaking. Never reply in a language "
            "the user has not spoken; switch to another language only if the user says a full, clear "
            "sentence in it. Never ask which language to use."
        ),
        "Do not describe UI state. Answer as a helpful assistant.",
    ]
    if recent_history:
        parts.append("Recent conversation context:\n" + recent_history)
    # Under the agents service's 20,000-character cap on instructions, so a long
    # agent description or history can never get the session refused.
    return "\n\n".join(part for part in parts if part.strip())[:_INSTRUCTIONS_MAX_CHARS]


def transcription_prompt(languages: list[str]) -> str:
    """The speech-to-text hint for the session: the likely languages, by name.

    A hint, not a locale lock: speech in another language is still transcribed.
    """
    names = voice_languages.language_names(languages)
    return f"The speaker speaks {' or '.join(names)}." if names else ""


async def preferred_realtime_voice(db: AsyncSession, user_id: str, requested_voice: str | None) -> str:
    if requested_voice:
        return normalize_realtime_voice(requested_voice)
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    preferences = result.scalar_one_or_none()
    return normalize_realtime_voice(preferences.voice_mode_voice if preferences else None)


async def create_realtime_session_with_agents(
    *,
    user_id: str,
    sdp: str,
    model: str,
    voice: str,
    instructions: str,
    transcription_prompt: str,
    metadata: dict,
) -> dict:
    """Ask the agents service to create an OpenAI Realtime WebRTC session.

    On the user's own OpenAI key (plan 47 §3.6): realtime voice is OpenAI only,
    so without OpenAI active the session is refused (409 / 428) before any call.
    """
    request_id = get_context().get("request_id")
    headers = internal_service_headers(request_id)
    headers.update(await providers.required_headers(user_id, ["openai"], kind="realtime_voice"))
    payload = {
        "sdp": sdp,
        "model": model,
        "voice": voice,
        "instructions": instructions,
        "transcription_prompt": transcription_prompt,
        "metadata": metadata,
    }
    timeout = settings.http.voice_timeout
    try:
        async with httpx.AsyncClient(timeout=timeout, verify=get_httpx_verify()) as client:
            response = await upstream_error_handler.run_with_retries(
                logger,
                lambda: client.post(_REALTIME_SESSION_ENDPOINT, json=payload, headers=headers),
                upstream_service="agents",
                operation="realtime_voice_session",
            )
            response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        await providers.raise_if_key_rejected(user_id, exc.response, source="realtime_voice")
        upstream_error_handler.raise_http_error(
            logger,
            exc,
            event="realtime_voice_session_failed",
            message="Agents service returned an HTTP error while creating a realtime voice session",
            public_detail="Realtime voice is temporarily unavailable. Please try again.",
            upstream_service="agents",
            operation="realtime_voice_session",
        )
    except httpx.RequestError as exc:
        upstream_error_handler.raise_request_error(
            logger,
            exc,
            event="realtime_voice_session_unreachable",
            message="Agents service could not be reached while creating a realtime voice session",
            public_detail="Realtime voice is temporarily unavailable. Please try again.",
            upstream_service="agents",
            operation="realtime_voice_session",
        )

    try:
        data = response.json()
    except ValueError as exc:
        upstream_error_handler.raise_invalid_response(
            logger,
            exc,
            event="realtime_voice_session_invalid_json",
            message="Agents service returned invalid JSON for a realtime voice session",
            public_detail="Realtime voice returned an unexpected response. Please try again.",
            upstream_service="agents",
            operation="realtime_voice_session",
        )

    if not isinstance(data, dict) or not isinstance(data.get("sdp"), str):
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Realtime voice returned an unexpected response. Please try again.",
        )
    return data
