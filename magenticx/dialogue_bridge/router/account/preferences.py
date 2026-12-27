"""User preferences routes (``/v1/preferences``): the settings document, the
last approval mode, the "Get started" checklist (onboarding), the interface
language (plan 54) and when unused chats are archived."""
from fastapi import APIRouter, Depends, status
from core.logging import get_logger, set_context
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.security.rate_limit import (
    onboarding_read_rate_limit,
    onboarding_write_rate_limit,
    ui_language_read_rate_limit,
    ui_language_write_rate_limit,
)
from schema import (
    ApprovalModeIn,
    ApprovalModeOut,
    AutoArchiveSetting,
    OnboardingPatch,
    OnboardingState,
    UiLanguageIn,
    UiLanguageOut,
    UserPreferences,
)
from engine.account.onboarding import apply_onboarding_patch, load_onboarding
from engine.account.preferences import (
    load_auto_archive,
    load_preferences,
    load_ui_language,
    save_preferences,
    set_auto_archive,
    set_ui_language,
)
from engine.agents.approval_modes import last_mode, set_last_mode
from utils.validators import validate_userId


router = APIRouter()
logger = get_logger(__name__)


@router.get("/{user_id}/approval-mode", response_model=ApprovalModeOut, status_code=status.HTTP_200_OK)
async def get_last_approval_mode(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
):
    """The approval mode the person last used: a new chat starts in it (plan 39)."""
    set_context(user_id=user_id)
    return ApprovalModeOut(mode=await last_mode(db, user_id))


@router.put(
    "/{user_id}/approval-mode",
    response_model=ApprovalModeOut,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def set_last_approval_mode(
    user_id: str,
    payload: ApprovalModeIn,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
):
    """Pick the mode before a chat exists (the new-chat composer); the first run starts in it."""
    set_context(user_id=user_id)
    await set_last_mode(db, user_id, payload.mode)
    await db.commit()
    logger.info("approval_mode_last_set", "Set the approval mode a new chat starts in", mode=payload.mode)
    return ApprovalModeOut(mode=payload.mode)


@router.get("/{user_id}/onboarding", response_model=OnboardingState, status_code=status.HTTP_200_OK)
async def get_onboarding(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(onboarding_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> OnboardingState:
    """The "Get started" checklist: how each lesson ended and whether the card is hidden."""
    set_context(user_id=user_id)
    return await load_onboarding(db, user_id)


@router.patch(
    "/{user_id}/onboarding",
    response_model=OnboardingState,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def patch_onboarding(
    user_id: str,
    payload: OnboardingPatch,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(onboarding_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> OnboardingState:
    """Mark lessons done or skipped, or hide/show the card; only what is sent changes."""
    set_context(user_id=user_id)
    state = await apply_onboarding_patch(db, user_id, payload)
    await db.commit()
    logger.info(
        "onboarding_updated",
        "Updated the Get started checklist",
        lessons=dict(payload.lessons or {}),
        hidden=payload.hidden,
    )
    return state


@router.get("/{user_id}/ui-language", response_model=UiLanguageOut, status_code=status.HTTP_200_OK)
async def get_ui_language(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(ui_language_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> UiLanguageOut:
    """The interface language (null = follow the browser): read on every app load to sync devices."""
    set_context(user_id=user_id)
    return UiLanguageOut(uiLanguage=await load_ui_language(db, user_id))


@router.put(
    "/{user_id}/ui-language",
    response_model=UiLanguageOut,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def put_ui_language(
    user_id: str,
    payload: UiLanguageIn,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(ui_language_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> UiLanguageOut:
    """Set the interface language (the account menu's Language dialog), or null to follow the browser.

    Its own route rather than a field of the full-replace PUT, so a client that
    omits the field (an older cached UI) can never reset it.
    """
    set_context(user_id=user_id)
    stored = await set_ui_language(db, user_id, payload.uiLanguage)
    await db.commit()
    logger.info("ui_language_set", "Set the interface language", ui_language=stored or "auto")
    return UiLanguageOut(uiLanguage=stored)


@router.get("/{user_id}/auto-archive", response_model=AutoArchiveSetting, status_code=status.HTTP_200_OK)
async def get_auto_archive(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AutoArchiveSetting:
    """After how many months with nothing new a chat is archived (0 = never)."""
    set_context(user_id=user_id)
    return AutoArchiveSetting(autoArchiveMonths=await load_auto_archive(db, user_id))


@router.put(
    "/{user_id}/auto-archive",
    response_model=AutoArchiveSetting,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def put_auto_archive(
    user_id: str,
    payload: AutoArchiveSetting,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AutoArchiveSetting:
    """Choose it; the next daily pass follows it. Its own route, like the interface
    language, so the full-replace PUT of an older page can never reset it."""
    set_context(user_id=user_id)
    await set_auto_archive(db, user_id, payload.autoArchiveMonths)
    await db.commit()
    logger.info("auto_archive_set", "Set when unused chats are archived", months=payload.autoArchiveMonths)
    return payload


@router.get("/{user_id}", response_model=UserPreferences, status_code=status.HTTP_200_OK)
async def get_user_preferences(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
):
    """
    Return generic user preferences (future-proof JSON) scoped to the given user.
    """
    set_context(user_id=user_id)
    preferences = await load_preferences(db, user_id)
    if preferences is None:
        logger.info("preferences_defaulted", "No stored user preferences found")
        return UserPreferences()

    logger.info("preferences_loaded", "Loaded user preferences")
    return preferences


@router.put("/{user_id}", response_model=UserPreferences, status_code=status.HTTP_200_OK)
async def upsert_user_preferences(
    user_id: str,
    payload: UserPreferences,
    _: AuthUser = Depends(validate_userId),
    __: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
):
    """
    Replace the user's preferences document with the provided payload.
    """
    set_context(user_id=user_id)
    saved = await save_preferences(db, user_id, payload)
    await db.commit()
    # Custom-instruction content is user PII — log only the enabled flag and
    # the personality preset id, never the text itself.
    logger.info(
        "preferences_updated",
        "Updated user preferences",
        suggestions_enabled=saved.suggestionsEnabled,
        personality=saved.personality,
        custom_instructions_enabled=saved.customInstructions.enabled,
        voice_mode_voice=saved.voiceModeVoice,
    )
    return saved
