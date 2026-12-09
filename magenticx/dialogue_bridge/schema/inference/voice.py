"""Voice DTOs: dictation, read-aloud preview, and voice mode's spoken answer."""
from typing import Optional
from pydantic import BaseModel, Field


class DictationResponse(BaseModel):
    """Speech-to-text transcription payload returned to the UI."""
    text: str


class VoiceSpeakerIn(BaseModel):
    """The browser's WebRTC offer for voice mode's realtime reader; `voice` falls back to the saved one."""
    sdp: str = Field(..., min_length=1, max_length=20_000)
    voice: Optional[str] = Field(default=None, max_length=32)


class VoiceSpeakerOut(BaseModel):
    """OpenAI's WebRTC answer, and the model and voice the reader runs on."""
    sdp: str = Field(..., max_length=20_000)
    model: str = Field(..., max_length=64)
    voice: str = Field(..., max_length=32)


class ReadAloudPreviewRequest(BaseModel):
    """Payload for previewing a read-aloud voice from profile settings."""
    voice: str = Field(default="alloy", min_length=1)
    text: str = Field(default="Hey! I am your AI speaker.", min_length=1, max_length=120)


class VoiceSpeakIn(BaseModel):
    """One piece of a streaming answer for voice mode to speak.

    `text` is bounded here and again, tighter, by ``VOICE_SPEAK_MAX_CHARS`` in the
    engine; `voice` falls back to the user's saved voice.
    """
    text: str = Field(..., min_length=1, max_length=4000)
    voice: Optional[str] = Field(default=None, max_length=32)
