"""Notifications on the phone: the switches, and the address the app gives its phone.

The address goes in and never comes out.
"""
from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from schema.account.preferences import normalize_ui_language


class PushAddressIn(BaseModel):
    """``PUT /v1/notifications/{user_id}/device``: what Google gave this phone, and its language."""

    model_config = ConfigDict(extra="forbid")

    # What Firebase hands out: letters, digits and a few signs, about 160 characters today.
    token: str = Field(min_length=20, max_length=1024, pattern=r"^[A-Za-z0-9_:.\-]+$")
    language: Optional[str] = Field(default=None, max_length=35)
    # This app takes a notification off when a ``withdraw`` message names its tag.
    withdraws: StrictBool = False

    @field_validator("language", mode="after")
    @classmethod
    def _known_language(cls, value: str | None) -> str | None:
        """``pt-BR`` speaks ``pt``; a language the texts are not in is no language."""
        return normalize_ui_language((value or "").partition("-")[0])


class SeenIn(BaseModel):
    """``POST /v1/notifications/{user_id}/seen``: the chat or the workflow in front of the person."""

    model_config = ConfigDict(extra="forbid")

    conversation_id: Optional[str] = Field(default=None, min_length=1, max_length=64)
    workflow_id: Optional[str] = Field(default=None, min_length=1, max_length=64)

    @model_validator(mode="after")
    def _one_of_them(self) -> SeenIn:
        if (self.conversation_id is None) == (self.workflow_id is None):
            raise ValueError("Name a conversation or a workflow, one of them.")
        return self


class NotificationSettingsIn(BaseModel):
    """``PUT /v1/notifications/{user_id}``: what is given changes, the rest stays."""

    model_config = ConfigDict(extra="forbid")

    answers: Optional[StrictBool] = None
    questions: Optional[StrictBool] = None
    schedules: Optional[StrictBool] = None
    workflows: Optional[StrictBool] = None
    agents: StrictBool | None = None


class PhoneOut(BaseModel):
    """A phone that gets the notifications, as the devices list names it."""

    device: Optional[str] = None
    system: Optional[str] = None


class NotificationSettingsOut(BaseModel):
    """``available``: whether this deployment sends notifications at all.

    ``questions``: what waits for the person, in a chat, a schedule or a workflow.
    ``agents``: what an agent tells them itself while it works (``notify_user``).
    """

    available: bool
    answers: bool
    questions: bool
    schedules: bool
    workflows: bool
    agents: bool
    phones: list[PhoneOut]
