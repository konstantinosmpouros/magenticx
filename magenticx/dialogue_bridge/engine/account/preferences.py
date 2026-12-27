"""A user's preferences: the stored row, read back as the API's ``UserPreferences``.

The voice is normalized on the way in and out (an unknown voice falls back to
the default), so a stale stored value never reaches the client. Voice mode has
no language preference: its languages are inferred per session
(``engine.inference.voice_languages``). The caller owns the transaction: ``save_preferences`` stages the row and
the route commits.

The interface language (plan 54) rides along on the read but is written only by
``set_ui_language``: the full-replace save leaves it as stored.
"""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserPreferencesTable
from engine.inference.voice import normalize_realtime_voice
from schema import AUTO_ARCHIVE_DEFAULT_MONTHS, UserPreferences, normalize_ui_language


async def load_preferences(db: AsyncSession, user_id: str) -> UserPreferences | None:
    """The user's stored preferences, or None when they never saved any."""
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    row: UserPreferencesTable | None = result.scalar_one_or_none()
    if row is None:
        return None

    payload: dict = {
        "suggestions_enabled": bool(row.suggestions_enabled),
        "show_message_token_usage": bool(row.show_message_token_usage),
        "search_past_convs": bool(row.search_past_convs),
        "use_memory": bool(row.use_memory),
        # Schema-level validators normalize both: unknown personality ids
        # collapse to "default", stored custom-instruction text is re-sanitized.
        "personality": row.personality,
        "custom_instructions": row.custom_instructions if isinstance(row.custom_instructions, dict) else {},
        "voice_mode_voice": normalize_realtime_voice(row.voice_mode_voice),
        "ui_language": row.ui_language,
    }
    return UserPreferences.model_validate(payload)


async def save_preferences(db: AsyncSession, user_id: str, payload: UserPreferences) -> UserPreferences:
    """Stage the user's whole preferences document (insert or replace); return it as stored.

    Not committed — the route commits.
    """
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    existing: UserPreferencesTable | None = result.scalar_one_or_none()
    voice_mode_voice = normalize_realtime_voice(payload.voiceModeVoice)
    # Already normalized by the schema: personality is fail-closed against the
    # preset registry, custom-instruction text sanitized + length-capped.
    custom_instructions = payload.customInstructions.model_dump(mode="json")
    if existing:
        existing.suggestions_enabled = bool(payload.suggestionsEnabled)
        existing.show_message_token_usage = bool(payload.showMessageTokenUsage)
        existing.search_past_convs = bool(payload.searchPastConvs)
        existing.use_memory = bool(payload.useMemory)
        existing.personality = payload.personality
        existing.custom_instructions = custom_instructions
        existing.voice_mode_voice = voice_mode_voice
    else:
        db.add(
            UserPreferencesTable(
                user_id=user_id,
                suggestions_enabled=bool(payload.suggestionsEnabled),
                show_message_token_usage=bool(payload.showMessageTokenUsage),
                search_past_convs=bool(payload.searchPastConvs),
                use_memory=bool(payload.useMemory),
                personality=payload.personality,
                custom_instructions=custom_instructions,
                voice_mode_voice=voice_mode_voice,
            )
        )

    return UserPreferences(
        suggestionsEnabled=bool(payload.suggestionsEnabled),
        showMessageTokenUsage=bool(payload.showMessageTokenUsage),
        searchPastConvs=bool(payload.searchPastConvs),
        useMemory=bool(payload.useMemory),
        personality=payload.personality,
        customInstructions=payload.customInstructions,
        voiceModeVoice=voice_mode_voice,
        # Not part of this write: echo what is stored, so the client never
        # reads "Auto" back after saving an unrelated setting.
        uiLanguage=existing.ui_language if existing else None,
    )


async def load_ui_language(db: AsyncSession, user_id: str) -> str | None:
    """The stored interface language, or None (no row, NULL, or a code this build does not ship)."""
    result = await db.execute(
        select(UserPreferencesTable.ui_language).where(UserPreferencesTable.user_id == user_id)
    )
    return normalize_ui_language(result.scalar_one_or_none())


async def set_ui_language(db: AsyncSession, user_id: str, code: str | None) -> str | None:
    """Stage the user's interface language (None = follow the browser); return it as stored.

    Creates the row with every other column at its default when the user never
    saved a preference. Not committed — the route commits.
    """
    stored = normalize_ui_language(code)
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    existing: UserPreferencesTable | None = result.scalar_one_or_none()
    if existing:
        existing.ui_language = stored
    else:
        db.add(UserPreferencesTable(user_id=user_id, ui_language=stored))
    return stored


async def load_auto_archive(db: AsyncSession, user_id: str) -> int:
    """After how many months the user's unused chats are archived (0 = never)."""
    result = await db.execute(
        select(UserPreferencesTable.auto_archive_months).where(UserPreferencesTable.user_id == user_id)
    )
    stored = result.scalar_one_or_none()
    return AUTO_ARCHIVE_DEFAULT_MONTHS if stored is None else stored


async def set_auto_archive(db: AsyncSession, user_id: str, months: int) -> None:
    """Stage when the user's unused chats are archived. Not committed: the route commits."""
    result = await db.execute(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    existing: UserPreferencesTable | None = result.scalar_one_or_none()
    if existing:
        existing.auto_archive_months = months
    else:
        db.add(UserPreferencesTable(user_id=user_id, auto_archive_months=months))
