"""Voice helpers shared by voice mode, read-aloud and preferences.

* The user's **voice**: one catalogue (``settings.voice.supported_realtime_voices``)
  for voice mode's spoken answers, read-aloud and the Settings preview;
  :func:`normalize_realtime_voice` clamps any value to it, and
  :func:`preferred_realtime_voice` resolves the one to use (requested, else the
  saved preference, else the default). The "realtime" in the names is the
  catalogue's origin (OpenAI's voice set), not the retired Realtime session.
* The **conversation** voice mode speaks in: :func:`load_owned_voice_conversation`
  (the user's own, else 404) and :func:`recent_texts`, what its likely languages
  are read from (``voice_languages``); :func:`recent_history_texts`, the user's
  other latest conversations, when this one shows no language of its own.
* The **speech-to-text hint**: :func:`transcription_prompt`, the likely
  languages by name — never client text.
"""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, UserPreferencesTable
from core.settings import settings
from engine.inference import voice_languages
from utils.validators import validate_convId_full


def normalize_realtime_voice(voice: str | None) -> str:
    """``voice`` lowercased if it is in the catalogue, else the default voice."""
    selected = (voice or settings.voice.default_realtime_voice).strip().lower()
    return selected if selected in settings.voice.supported_realtime_voices else settings.voice.default_realtime_voice


async def load_owned_voice_conversation(db: AsyncSession, user_id: str, conversation_id: str) -> ConversationTable:
    """The user's own conversation (404 otherwise), with its messages."""
    return await validate_convId_full(user_id, conversation_id, db)


def recent_texts(conversation: ConversationTable | None) -> list[str]:
    """The conversation's message texts, oldest first: what its languages are read from."""
    if conversation is None:
        return []
    return [(message.content or "") for message in (getattr(conversation, "messages", []) or [])]


#: How many of the user's latest conversations their usual language is read from.
_HISTORY_CONVERSATIONS = 8


async def recent_history_texts(db: AsyncSession, user_id: str) -> list[str]:
    """The last-message previews of the user's latest conversations, newest first.

    One indexed read (``ix_conversations_user_usage_updated``), previews only —
    never a message body.
    """
    result = await db.execute(
        select(ConversationTable.last_message_preview)
        .where(ConversationTable.user_id == user_id)
        .order_by(ConversationTable.usage_updated_at.desc().nulls_last())
        .limit(_HISTORY_CONVERSATIONS)
    )
    return [preview for preview in result.scalars() if preview]


def transcription_prompt(languages: list[str]) -> str:
    """The speech-to-text hint for a turn: the likely languages, by name.

    A hint, not a locale lock: speech in another language is still transcribed.
    """
    names = voice_languages.language_names(languages)
    return f"The speaker speaks {' or '.join(names)}." if names else ""


async def preferred_realtime_voice(db: AsyncSession, user_id: str, requested_voice: str | None) -> str:
    """The voice to speak in: the requested one, else the user's saved one, else the default."""
    if requested_voice:
        return normalize_realtime_voice(requested_voice)
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    preferences = result.scalar_one_or_none()
    return normalize_realtime_voice(preferences.voice_mode_voice if preferences else None)
