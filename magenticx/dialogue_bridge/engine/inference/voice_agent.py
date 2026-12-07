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
"""
from __future__ import annotations

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.settings import settings
from engine.inference import voice_languages
from engine.inference.speech import generate_read_aloud_audio, transcribe_dictation_audio
from engine.inference.spoken_answer import speakable
from engine.inference.voice import load_owned_voice_conversation, recent_texts, transcription_prompt
from schema import DictationResponse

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


__all__ = ["parse_browser_languages", "speak", "transcribe_turn"]
