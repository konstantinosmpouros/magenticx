"""Voice DTOs: read-aloud TTS and dictation transcription."""
from typing import Optional
from pydantic import BaseModel, Field


class ReadAloudRequest(BaseModel):
    """Structured payload for generating spoken audio from AI response text."""
    text: str
    voice: Optional[str] = Field(default=None, min_length=1)


class TranscriptionResponse(BaseModel):
    """Speech-to-text transcription payload returned to the bridge."""
    text: str
