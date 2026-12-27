"""User preferences + personalization DTOs (personality presets, custom instructions)
and the "Get started" checklist (onboarding: lesson states + the card's hidden flag)."""
from typing import Any, Literal, get_args

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


# Personality presets recognised by the agents service (its registry lives in
# agents `harness/personalization/personalization.py`). Kept in lockstep manually; the agents
# side is fail-closed, so an id it doesn't know collapses to "default" there
# instead of erroring — drift degrades gracefully.
PERSONALITY_IDS = frozenset(
    {"default", "professional", "friendly", "candid", "quirky", "efficient", "cynical", "nerdy"}
)


class CustomInstructions(BaseModel):
    """User-authored custom instructions (Settings → Personalization).

    Injected into deep-agent system prompts while ``enabled`` is true. Length
    caps mirror the agents-side re-validation (defense in depth); control
    characters are stripped here so the stored document is already clean.
    """
    model_config = ConfigDict(populate_by_name=True)

    enabled: bool = False
    nickname: str = Field(default="", max_length=100)
    occupation: str = Field(default="", max_length=150)
    traits: str = Field(default="", max_length=1500)
    about: str = Field(default="", max_length=1500)

    @field_validator("nickname", "occupation", "traits", "about", mode="before")
    @classmethod
    def _sanitize_text(cls, value: Any) -> str:
        """Coerce to a clean string: drop control chars (newlines/tabs survive —
        the long fields are legitimately multi-line) and trim edges. Length is
        enforced by the field caps afterwards, rejecting oversize payloads."""
        if not isinstance(value, str):
            return ""
        return "".join(ch for ch in value if ch in "\n\t" or ord(ch) >= 32).strip()


# Interface languages the UI ships (plan 54). Kept in lockstep with the UI's
# registry (`agentic_ui/src/shared/lib/consts/languages.ts`); a vitest reads
# this tuple and fails when the two drift.
UiLanguage = Literal["en", "el", "de", "es", "fr", "it", "pt"]
UI_LANGUAGES: tuple[str, ...] = get_args(UiLanguage)


def normalize_ui_language(value: Any) -> str | None:
    """A stored or sent interface language, or None ("follow the browser").

    Fail-closed like the voice and personality: an unknown code (a language
    removed in a newer deploy, a hand-edited row) reads as None, never an error.
    """
    candidate = value.strip().lower() if isinstance(value, str) else ""
    return candidate if candidate in UI_LANGUAGES else None


class UiLanguageIn(BaseModel):
    """``PUT /v1/preferences/{user_id}/ui-language``: the interface language, or null for "Auto".

    The key is required (null is a choice, "follow the browser"); an unknown
    code is a 422.
    """
    model_config = ConfigDict(extra="forbid")

    uiLanguage: UiLanguage | None


class UiLanguageOut(BaseModel):
    """The stored interface language; null = follow the browser."""

    uiLanguage: UiLanguage | None = None


# After how many months with nothing new a chat is archived; 0 = never.
AutoArchiveMonths = Literal[0, 1, 3, 6]
AUTO_ARCHIVE_MONTHS: tuple[int, ...] = get_args(AutoArchiveMonths)
#: What a user who never chose gets (the column's default too).
AUTO_ARCHIVE_DEFAULT_MONTHS = 1


class AutoArchiveSetting(BaseModel):
    """``GET|PUT /v1/preferences/{user_id}/auto-archive``: when unused chats are archived."""
    model_config = ConfigDict(extra="forbid")

    autoArchiveMonths: AutoArchiveMonths


class UserPreferences(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    suggestionsEnabled: bool = Field(
        default=True,
        validation_alias=AliasChoices("suggestions_enabled", "suggestionsEnabled"),
        serialization_alias="suggestionsEnabled",
    )
    showMessageTokenUsage: bool = Field(
        default=False,
        validation_alias=AliasChoices("show_message_token_usage", "showMessageTokenUsage"),
        serialization_alias="showMessageTokenUsage",
    )
    searchPastConvs: bool = Field(
        default=False,
        validation_alias=AliasChoices("search_past_convs", "searchPastConvs"),
        serialization_alias="searchPastConvs",
    )
    useMemory: bool = Field(
        default=True,
        validation_alias=AliasChoices("use_memory", "useMemory"),
        serialization_alias="useMemory",
    )
    personality: str = Field(default="default")
    customInstructions: CustomInstructions = Field(
        default_factory=CustomInstructions,
        validation_alias=AliasChoices("custom_instructions", "customInstructions"),
        serialization_alias="customInstructions",
    )
    voiceModeVoice: str = Field(
        default="alloy",
        validation_alias=AliasChoices("voice_mode_voice", "voiceModeVoice"),
        serialization_alias="voiceModeVoice",
    )
    # The interface language (plan 54); null = follow the browser. Read-only in
    # this document: the full-replace PUT ignores it, and only
    # ``PUT …/ui-language`` writes it, so an older cached UI that omits the
    # field can never reset it.
    uiLanguage: str | None = Field(
        default=None,
        validation_alias=AliasChoices("ui_language", "uiLanguage"),
        serialization_alias="uiLanguage",
    )

    @field_validator("uiLanguage", mode="before")
    @classmethod
    def _normalize_ui_language(cls, value: Any) -> str | None:
        """Unknown codes read as None (fail-closed, see ``normalize_ui_language``)."""
        return normalize_ui_language(value)

    @field_validator("personality", mode="before")
    @classmethod
    def _normalize_personality(cls, value: Any) -> str:
        """Fail-closed preset validation: anything outside the registry —
        malformed input or a preset removed in a newer deploy — collapses to
        "default" (same stance as voice normalization) instead of erroring."""
        candidate = value.strip().lower() if isinstance(value, str) else ""
        return candidate if candidate in PERSONALITY_IDS else "default"


# ---------------------------------------------------------------------------
# The "Get started" checklist (onboarding)
# ---------------------------------------------------------------------------
#: The checklist's lessons, in the order the card shows them.
OnboardingLessonId = Literal["provider", "chat", "agent", "automation", "plugin", "files", "personalize"]
ONBOARDING_LESSON_IDS: tuple[str, ...] = get_args(OnboardingLessonId)

#: How a lesson ended. Absent = not met yet.
OnboardingLessonState = Literal["done", "skipped"]
ONBOARDING_LESSON_STATES: tuple[str, ...] = get_args(OnboardingLessonState)


class OnboardingState(BaseModel):
    """The user's checklist: how each lesson ended, and whether the card is hidden.

    Served by ``GET``/``PATCH /v1/preferences/{user_id}/onboarding`` as
    ``{"lessons": {...}, "hidden": false}``. The defaults (no lesson, shown)
    are a newcomer's; users who existed before the checklist shipped were
    marked hidden by migration 0072.
    """
    model_config = ConfigDict(extra="forbid")

    lessons: dict[OnboardingLessonId, OnboardingLessonState] = Field(default_factory=dict)
    hidden: bool = False


class OnboardingPatch(BaseModel):
    """A change to the checklist: only what is sent changes.

    ``lessons`` is merged key by key over what is stored (a ``done`` lesson is
    never downgraded to ``skipped``); ``hidden`` is set when sent. A patch that
    changes nothing is refused (422) rather than written.
    """
    model_config = ConfigDict(extra="forbid")

    lessons: dict[OnboardingLessonId, OnboardingLessonState] | None = Field(
        default=None, max_length=len(ONBOARDING_LESSON_IDS)
    )
    hidden: StrictBool | None = None

    @model_validator(mode="after")
    def _changes_something(self) -> "OnboardingPatch":
        """Refuse an empty patch: no lesson and no ``hidden``."""
        if not self.lessons and self.hidden is None:
            raise ValueError("Send at least one lesson or the hidden flag.")
        return self
