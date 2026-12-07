"""Voice DTOs: dictation, read-aloud preview, and realtime voice sessions."""
import json
from typing import Annotated, Any, Literal, Optional
from pydantic import BaseModel, Field, field_validator
from schema.conversations.conversations import ConversationSummary


class DictationResponse(BaseModel):
    """Speech-to-text transcription payload returned to the UI."""
    text: str


class ReadAloudPreviewRequest(BaseModel):
    """Payload for previewing a read-aloud voice from profile settings."""
    voice: str = Field(default="alloy", min_length=1)
    text: str = Field(default="Hey! I am your AI speaker.", min_length=1, max_length=120)


#: A browser's SDP offer is a few kilobytes; anything near this is not one.
SDP_MAX_CHARS = 20_000
#: One spoken turn's transcript: minutes of speech, far past a real turn.
TRANSCRIPT_MAX_CHARS = 20_000
#: The raw realtime event kept with a transcript turn, serialised.
RAW_EVENT_MAX_BYTES = 16_384


class RealtimeVoiceSessionIn(BaseModel):
    """Browser SDP offer plus conversation context for a realtime voice session.

    Every field is bounded: the offer is forwarded to the agents service and on
    to OpenAI, so an oversized body is refused here, before any paid call.
    """
    agentId: str = Field(..., min_length=1, max_length=128)
    conversationId: Optional[str] = Field(default=None, max_length=64)
    sdp: str = Field(..., min_length=1, max_length=SDP_MAX_CHARS)
    voice: Optional[str] = Field(default=None, max_length=32)
    #: The browser's `navigator.languages`, most preferred first: one of the
    #: hints for the languages the user is likely to speak (only known language
    #: codes are ever used; see engine/inference/voice_languages.py).
    browserLanguages: list[Annotated[str, Field(max_length=35)]] = Field(default_factory=list, max_length=8)


class VoiceSpeakIn(BaseModel):
    """One piece of a streaming answer for voice mode to speak.

    `text` is bounded here and again, tighter, by ``VOICE_SPEAK_MAX_CHARS`` in the
    engine; `voice` falls back to the user's saved voice.
    """
    text: str = Field(..., min_length=1, max_length=4000)
    voice: Optional[str] = Field(default=None, max_length=32)


class RealtimeVoiceSessionOut(BaseModel):
    """SDP answer and conversation context for a realtime voice session."""
    sdp: str
    model: str
    voice: str


class RealtimeVoiceConversationEventIn(BaseModel):
    """Persist a completed realtime voice transcript turn into the conversation."""
    conversationId: str = Field(..., max_length=64)
    role: Literal["user", "assistant"]
    transcript: str = Field(..., min_length=1, max_length=TRANSCRIPT_MAX_CHARS)
    itemId: Optional[str] = Field(default=None, max_length=128)
    responseId: Optional[str] = Field(default=None, max_length=128)
    rawEvent: Optional[dict] = None

    @field_validator("rawEvent")
    @classmethod
    def _bounded_raw_event(cls, value: Optional[dict[str, Any]]) -> Optional[dict[str, Any]]:
        """The raw event is stored with the message: refuse one over RAW_EVENT_MAX_BYTES."""
        if value is not None and len(json.dumps(value, default=str).encode("utf-8")) > RAW_EVENT_MAX_BYTES:
            raise ValueError(f"rawEvent is larger than {RAW_EVENT_MAX_BYTES} bytes.")
        return value


class RealtimeVoiceEndIn(BaseModel):
    conversationId: str = Field(..., max_length=64)


class RealtimeVoiceEndOut(BaseModel):
    summary: ConversationSummary
