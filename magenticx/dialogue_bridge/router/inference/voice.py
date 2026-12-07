from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, status
from core.logging import get_logger, set_context
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.security.rate_limit import voice_session_rate_limit
from core.database import get_db
from core.settings import settings
from schema import (
    ConversationSummary,
    MessageIn,
    MessageOut,
    RealtimeVoiceConversationEventIn,
    RealtimeVoiceEndIn,
    RealtimeVoiceEndOut,
    RealtimeVoiceSessionIn,
    RealtimeVoiceSessionOut,
    UpdateConversationResponse,
)
from engine.conversations.conversations import _preview, init_message
from engine.conversations.messages import get_owned_message
from engine.inference.voice import (
    build_voice_instructions,
    create_realtime_session_with_agents,
    load_owned_voice_conversation,
    load_realtime_agent,
    preferred_realtime_voice,
    recent_texts,
    transcription_prompt,
)
from engine.inference.voice_languages import likely_languages
from utils.validators import validate_userId


router = APIRouter()
logger = get_logger(__name__)


@router.post(
    "/realtime/{user_id}/session",
    response_model=RealtimeVoiceSessionOut,
    status_code=status.HTTP_200_OK,
    summary="Create a realtime voice WebRTC session",
)
async def createRealtimeVoiceSession(
    user_id: str,
    payload: RealtimeVoiceSessionIn,
    _current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    # Opens a paid OpenAI Realtime session — strict per-user ceiling.
    # After auth + CSRF on purpose: the bucket is keyed on the path's {user_id},
    # so it must only ever count requests that user actually made.
    _rate_limited: None = Depends(voice_session_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> RealtimeVoiceSessionOut:
    set_context(user_id=user_id, conversation_id=payload.conversationId)
    agent = await load_realtime_agent(db, payload.agentId)
    conversation = await load_owned_voice_conversation(db, user_id, payload.conversationId) if payload.conversationId else None

    if conversation and conversation.agent_id != agent.id:
        # The composer's agent is not the conversation's (the picker moved on):
        # voice still starts, just without that conversation as its context —
        # its history belongs to another agent's persona.
        logger.info("realtime_voice_context_skipped", "Voice session started without the conversation's context",
                    reason="agent_mismatch")
        conversation = None

    voice = await preferred_realtime_voice(db, user_id, payload.voice)
    # The one or two languages the user likely speaks: from the conversation's
    # script, then the browser's languages (no picker; see voice_languages).
    languages = likely_languages(recent_texts(conversation), payload.browserLanguages)
    model = settings.voice.realtime_model
    upstream = await create_realtime_session_with_agents(
        user_id=user_id,
        sdp=payload.sdp,
        model=model,
        voice=voice,
        instructions=build_voice_instructions(agent, conversation, languages),
        transcription_prompt=transcription_prompt(languages),
        metadata={
            "user_id": user_id,
            "conversation_id": conversation.id if conversation else None,
            "agent_id": agent.id,
            "voice_mode_languages": ",".join(languages),
        },
    )
    logger.info("realtime_voice_session_created", "Realtime voice session created", conversation_id=conversation.id if conversation else None, agent_id=agent.id, model=model, voice=voice, voice_mode_languages=languages)
    return RealtimeVoiceSessionOut(
        sdp=upstream["sdp"],
        model=str(upstream.get("model") or model),
        voice=str(upstream.get("voice") or voice),
    )


@router.post(
    "/realtime/{user_id}/conversation-event",
    response_model=UpdateConversationResponse,
    status_code=status.HTTP_201_CREATED,
    summary="Persist a realtime voice transcript turn",
)
async def persistRealtimeVoiceConversationEvent(
    user_id: str,
    payload: RealtimeVoiceConversationEventIn,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
) -> UpdateConversationResponse:
    set_context(user_id=user_id, conversation_id=payload.conversationId)
    conversation = await load_owned_voice_conversation(db, user_id, payload.conversationId)
    transcript = payload.transcript.strip()
    if not transcript:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Transcript cannot be empty.")

    parent_message_id = conversation.messages[-1].id if conversation.messages else None
    message_payload = MessageIn(
        sender="user" if payload.role == "user" else "ai",
        type="audio",
        content=transcript,
        parentMessageId=parent_message_id,
        rawEvents=[payload.rawEvent] if payload.rawEvent else [],
    )
    message = await init_message(db, conversation, message_payload, parent_message_id=parent_message_id)
    conversation.last_message_preview = _preview(transcript)
    conversation.last_message_at = datetime.now()
    await db.commit()

    message_row = await get_owned_message(db, conversation.id, message.id)
    await db.refresh(conversation, attribute_names=["updated_at", "last_message_preview", "agent"])
    logger.info(
        "realtime_voice_transcript_persisted",
        "Realtime voice transcript persisted",
        message_id=message.id,
        role=payload.role,
        transcript_length=len(transcript),
    )
    return UpdateConversationResponse(
        message=MessageOut.model_validate(message_row),
        summary=ConversationSummary.model_validate(conversation),
    )


@router.post(
    "/realtime/{user_id}/end",
    response_model=RealtimeVoiceEndOut,
    status_code=status.HTTP_200_OK,
    summary="Finalize a realtime voice session",
)
async def endRealtimeVoiceSession(
    user_id: str,
    payload: RealtimeVoiceEndIn,
    _current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
) -> RealtimeVoiceEndOut:
    set_context(user_id=user_id, conversation_id=payload.conversationId)
    conversation = await load_owned_voice_conversation(db, user_id, payload.conversationId)
    await db.refresh(conversation, attribute_names=["updated_at", "last_message_preview", "agent"])
    logger.info("realtime_voice_session_ended", "Realtime voice session ended", conversation_id=conversation.id)
    return RealtimeVoiceEndOut(summary=ConversationSummary.model_validate(conversation))
