"""Voice mode's two calls when it runs the real agent (``engine/inference/voice_agent.py``).

``POST /v1/voice/agent/{user_id}/transcribe`` — one spoken turn (multipart
``audio``, the open ``conversationId`` and the browser's languages) to text.
``POST /v1/voice/agent/{user_id}/speak`` — one piece of the streaming answer to
speech (audio/mpeg). ``POST /v1/voice/agent/{user_id}/speaker`` — the
experimental realtime voice: the browser's WebRTC offer for a Realtime model
that reads every piece aloud, answered with OpenAI's SDP. The turn itself is sent as an ordinary message through the
inference routes, so the agent runs it with its tools, memory and checkpoint.

Thin: auth, CSRF, the voice-turn rate limit (after auth on purpose: the bucket
is keyed on the path's {user_id}), then the engine.
"""
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.logging import get_logger, set_context
from core.security.rate_limit import voice_turn_rate_limit
from engine.inference.speech import read_aloud_response, read_capped_dictation_audio
from engine.inference.voice import preferred_realtime_voice
from engine.inference.voice_agent import open_speaker, parse_browser_languages, speak, transcribe_turn
from schema import DictationResponse, VoiceSpeakerIn, VoiceSpeakerOut, VoiceSpeakIn
from utils.validators import validate_userId

router = APIRouter()
logger = get_logger(__name__)


@router.post(
    "/agent/{user_id}/transcribe",
    response_model=DictationResponse,
    status_code=status.HTTP_200_OK,
    summary="Transcribe one spoken turn of voice mode",
)
async def transcribeVoiceTurn(
    user_id: str,
    audio: UploadFile = File(...),
    conversationId: str | None = Form(default=None, max_length=64),
    browserLanguages: str | None = Form(default=None, max_length=400),
    _current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    _rate_limited: None = Depends(voice_turn_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> DictationResponse:
    """The turn's text, transcribed with the languages the user likely speaks as a hint."""
    set_context(user_id=user_id, conversation_id=conversationId)
    try:
        audio_bytes = await read_capped_dictation_audio(audio)
    except HTTPException:
        raise
    except OSError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Failed to read the audio.") from exc
    result = await transcribe_turn(
        db,
        user_id=user_id,
        audio=audio_bytes,
        filename=audio.filename,
        content_type=audio.content_type,
        conversation_id=conversationId,
        browser_languages=parse_browser_languages(browserLanguages),
    )
    logger.info("voice_turn_transcribed", "Voice turn transcribed", transcript_length=len(result.text))
    return result


@router.post(
    "/agent/{user_id}/speak",
    status_code=status.HTTP_200_OK,
    summary="Speak one piece of a streaming answer in voice mode",
)
async def speakVoiceAnswer(
    user_id: str,
    payload: VoiceSpeakIn,
    _current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    _rate_limited: None = Depends(voice_turn_rate_limit),
    db: AsyncSession = Depends(get_db),
):
    """Speech (audio/mpeg) for the text, in the user's voice."""
    set_context(user_id=user_id)
    voice = await preferred_realtime_voice(db, user_id, payload.voice)
    audio, content_type = await speak(payload.text, voice, user_id=user_id)
    logger.info("voice_answer_spoken", "Voice answer piece spoken", text_length=len(payload.text), audio_bytes=len(audio))
    extension = "mp3" if content_type == "audio/mpeg" else content_type.split("/")[-1]
    return read_aloud_response(audio, content_type, f"voice.{extension}")


@router.post(
    "/agent/{user_id}/speaker",
    response_model=VoiceSpeakerOut,
    status_code=status.HTTP_200_OK,
    summary="Open voice mode's realtime reader (WebRTC offer → answer)",
)
async def openVoiceSpeaker(
    user_id: str,
    payload: VoiceSpeakerIn,
    _current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    _rate_limited: None = Depends(voice_turn_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> VoiceSpeakerOut:
    """OpenAI's SDP answer for the browser's offer, in the user's voice."""
    set_context(user_id=user_id)
    voice = await preferred_realtime_voice(db, user_id, payload.voice)
    result = await open_speaker(payload.sdp, voice, user_id=user_id)
    logger.info("voice_speaker_opened", "Realtime reader session opened", model=result.model)
    return result
