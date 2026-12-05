"""Settings → Providers and the per-agent model choice (plan 47 §5, bridge → UI).

camelCase on this edge, like every other bridge → UI shape. The contracts are
fixed by the plan; the UI's Zod schemas parse exactly these fields:

* ``ProvidersResponse`` — every provider the platform offers with the user's
  **state** for it; ``keyHint`` and ``createdAt`` are filled only inside the
  plan 46 fresh-sign-in window.
* ``CustomServerCreate`` / ``CustomServerUpdate`` / ``CustomServerModelWrite``
  — a user's own OpenAI-compatible server (plan 47 §3.12): add it (name,
  https base URL, optional write-only key), rename it or move it, and type the
  context window of a model nothing describes. It then appears in
  ``ProvidersResponse`` with ``kind = "custom"``, its URL and its models.
* ``ProviderKeyWrite`` / ``ProviderPatch`` — a key save (write-only: the key is
  a ``SecretStr``, never echoed, never in a response) and the on/off switch.
* ``PickerResponse`` — the picker list: offered models of active providers.
* ``EmbeddingModelChoiceOut`` / ``EmbeddingModelChoiceWrite`` — the user's
  embedding model for conversation search (plan 47 phase 4; chosen by the
  bridge, changeable in Settings → Personalization) and the options.
* ``AgentModelChoiceOut`` / ``AgentModelChoiceWrite`` — an agent's model
  slots with the user's overrides. ``GET /v1/agents/{uid}/{agent}/model`` also
  keeps the composer's older fields (``agentSlug``, ``model``, ``efforts``,
  ``defaultEffort``) for the effective main model, so one route serves both.
"""
from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator, model_validator

from schema.base import EffortLevel, UTCDateTime

#: A provider id on the wire: a built-in one, or ``endpoint:<id>`` from the admin's list.
PROVIDER_ID_PATTERN = r"^(?:openai|anthropic|google|xai|endpoint:[A-Za-z0-9][A-Za-z0-9_.-]{0,39})$"
#: A model spec: ``<provider>:<model>`` (``endpoint:<id>:<model>``).
MODEL_SPEC_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:/@+-]{2,255}$"
#: A model slot: ``main``, ``summarizer`` or a sub-agent path.
MODEL_SLOT_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:/ -]{0,255}$"

EmbeddingState = Literal["unset", "ready", "provider_inactive", "provider_broken", "model_unavailable"]
ProviderState = Literal["not_configured", "configured", "validated", "active", "inactive", "broken"]
ProviderKind = Literal["builtin", "endpoint", "custom"]
ContextSource = Literal["server", "models.dev", "user"]
#: A custom server's id on the wire (its provider id is ``endpoint:<server id>``).
SERVER_ID_PATTERN = r"^custom-[0-9a-f]{16}$"
SlotReason = Literal["provider_inactive", "provider_broken", "model_unavailable"]


class CustomServerModelOut(BaseModel):
    """One model a custom server listed at its last test, and its context window (if known)."""

    id: str
    contextWindow: Optional[int] = None
    # Where the window came from; null = unknown, so the model is not offered until the user enters it.
    contextSource: Optional[ContextSource] = None


class ProviderOut(BaseModel):
    """One provider and the user's state for it (``not_configured`` when they have no row).

    A custom server (``kind = "custom"``) also carries its base URL, the URL's
    host for display, and every model it listed with its context window.
    """

    id: str
    name: str
    kind: ProviderKind
    needsKey: bool
    state: ProviderState
    brokenReason: Optional[str] = None
    validatedAt: Optional[UTCDateTime] = None
    lastCheckedAt: Optional[UTCDateTime] = None
    # The chat models the pickers offer from this provider (not every id the key lists).
    modelCount: int = 0
    # Anthropic only: the workspace id sent with every call (not a secret).
    workspaceId: Optional[str] = None
    # Only inside the fresh-sign-in window (plan 46 decision 15); null otherwise.
    keyHint: Optional[str] = None
    createdAt: Optional[UTCDateTime] = None
    # Custom servers only (null otherwise).
    baseUrl: Optional[str] = None
    baseUrlHost: Optional[str] = None
    serverModels: Optional[list[CustomServerModelOut]] = None


class ProvidersResponse(BaseModel):
    """``GET /v1/providers/{user_id}``."""

    providers: list[ProviderOut]


#: An Anthropic workspace id (``wrkspc_…``): sent as ``anthropic-workspace-id``.
WORKSPACE_ID_PATTERN = r"^[A-Za-z0-9_-]{1,100}$"


class ProviderKeyWrite(BaseModel):
    """``PUT /v1/providers/{user_id}/{provider}/key``: the key (write-only) and, for Anthropic, a workspace id.

    ``workspaceId`` is only for an Anthropic key that is not scoped to a
    workspace (the provider then asks for ``anthropic-workspace-id`` on every
    call); null or absent = none. Not a secret: stored on the provider's row.
    """

    model_config = ConfigDict(extra="forbid")

    apiKey: SecretStr = Field(..., min_length=1, max_length=4096)
    workspaceId: Optional[str] = Field(None, pattern=WORKSPACE_ID_PATTERN)


class ProviderPatch(BaseModel):
    """``PATCH /v1/providers/{user_id}/{provider}``: turn it on or off."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool


def _clean_name(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    name = " ".join(value.split())
    if not name:
        raise ValueError("Give the server a name.")
    if any(ord(ch) < 32 for ch in name):
        raise ValueError("The name has characters it cannot have.")
    return name


class CustomServerCreate(BaseModel):
    """``POST /v1/providers/{user_id}/custom-servers``: a name, an https base URL, an optional key (write-only)."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=48)
    baseUrl: str = Field(..., min_length=1, max_length=300)
    apiKey: Optional[SecretStr] = Field(None, max_length=4096)

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        return _clean_name(value) or ""


class CustomServerUpdate(BaseModel):
    """``PATCH /v1/providers/{user_id}/custom-servers/{server_id}``: a new name and/or base URL."""

    model_config = ConfigDict(extra="forbid")

    name: Optional[str] = Field(None, min_length=1, max_length=48)
    baseUrl: Optional[str] = Field(None, min_length=1, max_length=300)

    @field_validator("name")
    @classmethod
    def _name(cls, value: Optional[str]) -> Optional[str]:
        return _clean_name(value)

    @model_validator(mode="after")
    def _something(self) -> "CustomServerUpdate":
        if self.name is None and self.baseUrl is None:
            raise ValueError("Send a name or a baseUrl.")
        return self


class CustomServerModelWrite(BaseModel):
    """``PATCH /v1/providers/{user_id}/custom-servers/{server_id}/models``: one model's context window (null clears it)."""

    model_config = ConfigDict(extra="forbid")

    model: str = Field(..., min_length=1, max_length=200)
    contextWindow: Optional[int] = Field(..., ge=1024, le=10_000_000)


class PickerModel(BaseModel):
    """One model a user may pick, with the catalogue's facts."""

    spec: str
    name: str
    contextWindow: Optional[int] = None
    maxOutput: Optional[int] = None
    reasoning: bool = False
    effortLevels: list[str] = Field(default_factory=list)
    defaultEffort: Optional[str] = None
    inputs: list[str] = Field(default_factory=list)
    releaseDate: Optional[str] = None


class PickerProvider(BaseModel):
    """One active provider's offered models, newest first."""

    id: str
    name: str
    models: list[PickerModel]


class PickerResponse(BaseModel):
    """``GET /v1/providers/{user_id}/models``: active providers only."""

    providers: list[PickerProvider]


class EmbeddingModelOption(BaseModel):
    """One embedding model the user's active providers offer, with its vector length when known."""

    spec: str
    name: str
    dimensions: Optional[int] = None
    releaseDate: Optional[str] = None


class EmbeddingModelProvider(BaseModel):
    """One active provider's embedding models, newest first."""

    id: str
    name: str
    models: list[EmbeddingModelOption]


class EmbeddingModelChoiceOut(BaseModel):
    """``GET`` / ``PUT /v1/providers/{user_id}/embedding-model`` (chosen by the bridge, changeable by the user).

    ``state``: ``unset`` (no model: conversation search is off), ``ready``, or
    why the chosen model cannot run now (its provider off or its key rejected,
    or the model no longer offered). ``pendingMessages`` = the user's messages
    still waiting to be embedded (or re-embedded after a model change).
    """

    spec: Optional[str] = None
    provider: Optional[str] = None
    state: EmbeddingState
    pendingMessages: int = 0
    providers: list[EmbeddingModelProvider]


class EmbeddingModelChoiceWrite(BaseModel):
    """``PUT /v1/providers/{user_id}/embedding-model``: one of the offered embedding models (``providers``)."""

    model_config = ConfigDict(extra="forbid")

    spec: str = Field(..., pattern=MODEL_SPEC_PATTERN)


class ModelSlotOut(BaseModel):
    """One model slot of an agent: its default, the user's choice and whether it can run."""

    slot: str
    label: str
    defaultSpec: Optional[str] = None
    # The user's override; null = the default.
    spec: Optional[str] = None
    effectiveSpec: Optional[str] = None
    provider: Optional[str] = None
    available: bool
    reason: Optional[SlotReason] = None


class AgentModelChoiceOut(BaseModel):
    """``GET`` / ``PUT /v1/agents/{user_id}/{agent_id}/model``.

    ``slots`` and ``runnable`` are plan 47's contract. ``agentSlug``,
    ``model``, ``efforts`` and ``defaultEffort`` are the composer's effort
    picker fields, kept on the same route and now describing the **effective**
    main model (the user's override when there is one).
    """

    agentSlug: str
    model: Optional[str] = None
    efforts: list[EffortLevel] = Field(default_factory=list)
    defaultEffort: Optional[EffortLevel] = None
    slots: list[ModelSlotOut]
    runnable: bool


class AgentModelChoiceWrite(BaseModel):
    """``PUT /v1/agents/{user_id}/{agent_id}/model``: some slots, or every slot at once.

    ``{"slots": {"<slot>": "<spec>" | null}}`` or ``{"all": "<spec>" | null}``;
    null is "back to default". Exactly one of the two keys.
    """

    model_config = ConfigDict(extra="forbid")

    slots: Optional[dict[str, Optional[str]]] = Field(None, max_length=64)
    all: Optional[str] = Field(None, pattern=MODEL_SPEC_PATTERN)

    @model_validator(mode="after")
    def _exactly_one(self) -> "AgentModelChoiceWrite":
        has_slots = "slots" in self.model_fields_set and self.slots is not None
        has_all = "all" in self.model_fields_set
        if has_slots == has_all:
            raise ValueError("Send either slots or all.")
        return self


__all__ = [
    "MODEL_SLOT_PATTERN",
    "MODEL_SPEC_PATTERN",
    "PROVIDER_ID_PATTERN",
    "SERVER_ID_PATTERN",
    "WORKSPACE_ID_PATTERN",
    "AgentModelChoiceOut",
    "AgentModelChoiceWrite",
    "ContextSource",
    "CustomServerCreate",
    "CustomServerModelOut",
    "CustomServerModelWrite",
    "CustomServerUpdate",
    "EmbeddingModelChoiceOut",
    "EmbeddingModelChoiceWrite",
    "EmbeddingModelOption",
    "EmbeddingModelProvider",
    "EmbeddingState",
    "ModelSlotOut",
    "PickerModel",
    "PickerProvider",
    "PickerResponse",
    "ProviderKeyWrite",
    "ProviderKind",
    "ProviderOut",
    "ProviderPatch",
    "ProviderState",
    "ProvidersResponse",
    "SlotReason",
]
