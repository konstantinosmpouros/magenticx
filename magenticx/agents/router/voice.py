import asyncio
import io
import re

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from pydantic import SecretStr

from core.error_handling import provider_error_handler
from core.security.internal_trust import require_internal_caller
from core.settings import settings
from core.logging import get_logger
from harness.models.credentials import ProviderCredentials, key_missing_error, require_provider_credentials
from harness.models.errors import auth_failure_provider, key_invalid_error
from harness.models.providers.openai import sdk_client
from schema import (
    ReadAloudRequest,
    SpeakerSessionRequest,
    SpeakerSessionResponse,
    TranscriptionResponse,
)
from utils import generate_read_aloud_audio
from utils.realtime_speaker import open_speaker_session

logger = get_logger(__name__)

router = APIRouter()


def openai_key(credentials: ProviderCredentials) -> SecretStr:
    """The caller's OpenAI key: voice, dictation and read-aloud are OpenAI-only (plan 47 §3.6)."""
    key = credentials.get("openai")
    if key is None:
        raise key_missing_error(["openai"])
    return key


#: A language code as the bridge sends it (``el``, ``en``).
_LANGUAGE_CODE = re.compile(r"^[a-z]{2,3}$")
#: At most this many languages are passed on.
_MAX_LANGUAGES = 4


def _languages_field(model: str, raw: str | None) -> dict[str, list[str]]:
    """``{"languages": [...]}`` for a model that takes them (gpt-transcribe), else nothing.

    Only well-formed codes pass. Older models (gpt-4o-*-transcribe, whisper-1)
    have no such field; they get the hint through ``prompt`` alone.
    """
    if not raw or not model.startswith("gpt-transcribe"):
        return {}
    codes = [code.strip() for code in raw.split(",") if _LANGUAGE_CODE.match(code.strip())]
    return {"languages": codes[:_MAX_LANGUAGES]} if codes else {}


@router.post(
    "/dictate/transcribe",
    response_model=TranscriptionResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def transcribe_audio(
    file: UploadFile = File(...),
    # The languages the speaker likely uses, as a hint ("The speaker speaks Greek
    # or English."), built by the bridge from its known-language table; a hint,
    # never a locale lock. Voice mode sends it, dictation does not.
    prompt: str | None = Form(default=None, max_length=200),
    # The same languages as codes ("el,en"), for a model that takes them.
    languages: str | None = Form(default=None, max_length=40),
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> TranscriptionResponse:
    """
    Transcribe an uploaded audio file using OpenAI's Speech-to-Text capability, on the caller's key.
    """
    api_key = openai_key(credentials)
    stt_model = settings.runtime_models.dictation
    logger.info("dictation_request_received", "Dictation request received")

    if not file.filename:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Audio file upload is required.",
        )

    try:
        audio_bytes = await file.read()
    except Exception as exc:
        logger.warning(
            "dictation_read_failed",
            "Failed to read dictation upload",
            exc_info=True,
            failure_reason="upload_read_failed",
        )
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Failed to read the uploaded audio file.",
        ) from exc

    if not audio_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded audio file is empty.",
        )

    content_type = (file.content_type or "application/octet-stream").strip().lower()
    logger.info("dictation_upload_read", "Dictation upload read successfully", content_type=content_type, upload_bytes=len(audio_bytes))

    audio_stream = io.BytesIO(audio_bytes)
    audio_stream.name = file.filename

    try:
        logger.info("dictation_provider_started", "Dictation provider request started", provider="openai", model=stt_model)
        # One client per request on the caller's key; the SDK call is blocking.
        transcription = await asyncio.to_thread(
            sdk_client(api_key).audio.transcriptions.create,
            model=stt_model,
            file=audio_stream,
            **({"prompt": prompt} if prompt else {}),
            **_languages_field(stt_model, languages),
        )
    except Exception as exc:
        if auth_failure_provider(exc) is not None:
            raise key_invalid_error("openai") from exc
        provider_error_handler.raise_provider_error(
            logger,
            exc,
            event="dictation_provider_failed",
            message="OpenAI transcription request failed",
            public_detail="Transcription is temporarily unavailable. Please try again.",
            provider="openai",
            operation="dictation",
            model=stt_model,
        )

    text = getattr(transcription, "text", None)
    if text is None and isinstance(transcription, dict):
        text = transcription.get("text")

    if text is None:
        logger.error(
            "dictation_provider_invalid_payload",
            "Transcription provider response did not include text",
            provider="openai",
            model=stt_model,
            failure_reason="missing_text",
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Transcription returned an invalid response. Please try again.",
        )
    logger.info("dictation_transcribed", "Dictation transcribed successfully", provider="openai", model=stt_model, transcript_length=len(text))
    return TranscriptionResponse(text=text)


@router.post(
    "/speech/read-aloud",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def generate_read_aloud_speech(
    req: ReadAloudRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
):
    """Generate spoken audio for an AI response, on the caller's OpenAI key."""
    audio = await generate_read_aloud_audio(req, openai_key(credentials))
    audio_format = settings.runtime_models.read_aloud_format
    media_type = "audio/mpeg" if audio_format == "mp3" else f"audio/{audio_format}"
    return StreamingResponse(
        io.BytesIO(audio),
        media_type=media_type,
        headers={
            "Content-Disposition": f'inline; filename="read-aloud.{audio_format}"',
        },
    )


@router.post(
    "/voice/speaker-session",
    response_model=SpeakerSessionResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def create_speaker_session(
    req: SpeakerSessionRequest,
    credentials: ProviderCredentials = Depends(require_provider_credentials),
) -> SpeakerSessionResponse:
    """Voice mode's realtime reader: OpenAI's WebRTC answer for the browser's offer, on the caller's key."""
    return await open_speaker_session(req.sdp, req.voice, openai_key(credentials))
