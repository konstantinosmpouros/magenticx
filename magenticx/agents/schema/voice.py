"""Voice DTOs: read-aloud TTS and dictation transcription."""
from typing import Optional
from pydantic import BaseModel, Field


class ReadAloudRequest(BaseModel):
    """Structured payload for generating spoken audio from AI response text."""
    text: str = Field(max_length=50_000)
    voice: Optional[str] = Field(default=None, min_length=1)


class SpeakerSessionRequest(BaseModel):
    """The browser's WebRTC offer for voice mode's realtime reader, and its voice."""
    sdp: str = Field(min_length=1, max_length=20_000)
    voice: Optional[str] = Field(default=None, max_length=32)


class SpeakerSessionResponse(BaseModel):
    """OpenAI's WebRTC answer, and the model and voice the reader runs on."""
    sdp: str
    model: str
    voice: str


class TranscriptionResponse(BaseModel):
    """Speech-to-text transcription payload returned to the bridge."""
    text: str
