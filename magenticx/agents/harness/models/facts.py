"""One model's facts, as the catalogue describes it (plan 47 §3.10).

A *layer* is what one source says about a model: a dict of the facts it
knows, validated by :class:`FactLayer` whatever the source (models.dev, the
provider's own list, the installed LangChain profile, an admin override, a
row read back from the database) — numbers bounded, unknown fields dropped, a
level outside the effort vocabulary skipped. :class:`ModelFacts` is the merge
of a model's layers, with the source of each fact; ``offered`` is the picker
rule's catalogue half, per kind: a chat model needs a known context window and
tool calling, an embedding model only to be one; neither may be hidden.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal, get_args

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from core.settings import EFFORT_LEVELS, MAX_EMBEDDING_DIMENSIONS, EffortLevel, ModelInput, ModelKind

#: Where a fact came from; the order is the merge order, strongest first.
FactSource = Literal["override", "provider", "models.dev", "langchain"]
SOURCES: tuple[FactSource, ...] = get_args(FactSource)

#: Every fact a layer may hold.
FACT_KEYS: tuple[str, ...] = (
    "name", "context_window", "max_output", "reasoning", "effort_levels", "default_effort",
    "tool_calling", "inputs", "release_date", "price", "temperature", "kind", "dimensions",
)

_MAX_TOKENS = 100_000_000
_INPUTS: tuple[str, ...] = get_args(ModelInput)
#: Our input kinds and the LangChain ``ModelProfile`` flag that states each.
_PROFILE_INPUT_FLAGS: tuple[tuple[str, str], ...] = (
    ("text", "text_inputs"), ("image", "image_inputs"), ("pdf", "pdf_inputs"),
)


class Price(BaseModel):
    """USD per million tokens — an estimate only (plan 47 decision 7)."""

    model_config = ConfigDict(extra="ignore")

    input: float = Field(ge=0, le=100_000)
    output: float = Field(ge=0, le=100_000)


class FactLayer(BaseModel):
    """What one source knows about one model. Every field optional; ``None`` = unknown."""

    model_config = ConfigDict(extra="ignore")

    name: str | None = Field(None, max_length=200)
    context_window: int | None = Field(None, gt=0, le=_MAX_TOKENS)
    max_output: int | None = Field(None, gt=0, le=_MAX_TOKENS)
    reasoning: bool | None = None
    effort_levels: list[EffortLevel] | None = None
    default_effort: EffortLevel | None = None
    tool_calling: bool | None = None
    inputs: list[ModelInput] | None = None
    release_date: str | None = Field(None, pattern=r"^\d{4}-\d{2}(-\d{2})?$")
    price: Price | None = None
    temperature: bool | None = None
    kind: ModelKind | None = None
    dimensions: int | None = Field(None, gt=0, le=MAX_EMBEDDING_DIMENSIONS)

    @field_validator("effort_levels", mode="before")
    @classmethod
    def _known_levels(cls, value: Any) -> Any:
        """Keep the vocabulary's levels, weakest first; never invent one."""
        if not isinstance(value, (list, tuple)):
            return None
        return [level for level in EFFORT_LEVELS if level in value]

    @field_validator("inputs", mode="before")
    @classmethod
    def _known_inputs(cls, value: Any) -> Any:
        """``text`` / ``image`` / ``pdf`` only; audio and video are not inputs the chat sends."""
        if not isinstance(value, (list, tuple)):
            return None
        return [kind for kind in _INPUTS if kind in value]

    @field_validator("context_window", "max_output", mode="before")
    @classmethod
    def _zero_is_unknown(cls, value: Any) -> Any:
        """models.dev and LangChain write 0 for "not a chat model"; that is unknown, not a window."""
        return None if value in (0, "0") else value


def clean_layer(data: Mapping[str, Any] | None) -> dict[str, Any]:
    """``data`` validated as a layer, unknown facts dropped (``{}`` when it is not one)."""
    if not isinstance(data, Mapping):
        return {}
    try:
        layer = FactLayer.model_validate(dict(data))
    except ValidationError:
        return {}
    return layer.model_dump(mode="json", exclude_none=True)


def layer_from_langchain_profile(profile: Mapping[str, Any] | None) -> dict[str, Any]:
    """A LangChain ``ModelProfile`` (the installed package's table) as a layer."""
    if not profile:
        return {}
    inputs = [kind for kind, flag in _PROFILE_INPUT_FLAGS if profile.get(flag)]
    return clean_layer({
        "name": profile.get("name"),
        "context_window": profile.get("max_input_tokens"),
        "max_output": profile.get("max_output_tokens"),
        "reasoning": profile.get("reasoning_output"),
        "effort_levels": profile.get("reasoning_effort_levels"),
        "default_effort": profile.get("reasoning_effort_default"),
        "tool_calling": profile.get("tool_calling"),
        "inputs": inputs or None,
        "release_date": profile.get("release_date"),
        "temperature": profile.get("temperature"),
    })


@dataclass(frozen=True)
class ModelFacts:
    """The merged description of one ``provider:model`` spec."""

    spec: str
    provider: str
    model: str
    name: str
    context_window: int | None = None
    max_output: int | None = None
    reasoning: bool | None = None
    effort_levels: tuple[EffortLevel, ...] = ()
    default_effort: EffortLevel | None = None
    tool_calling: bool | None = None
    inputs: tuple[str, ...] = ()
    release_date: str | None = None
    price: dict[str, float] | None = None
    # Internal: whether the model takes a temperature (side calls send one only then).
    temperature: bool | None = None
    # ``chat`` (also when no source says: a provider-listed id models.dev does not
    # describe is judged by the chat rule), ``embedding`` or ``other``.
    kind: ModelKind = "chat"
    # An embedding model's vector length, when a source states it (else learned from the first vector).
    dimensions: int | None = None
    hidden: bool = False
    sources: dict[str, FactSource] = field(default_factory=dict)
    fetched_at: datetime | None = None

    @property
    def offered(self) -> bool:
        """The catalogue's half of the picker rule for this model's kind, never when hidden.

        A chat model needs a known window and tool calling (plan 47 §3.3); an
        embedding model needs nothing more than being one; ``other`` never is.
        """
        if self.hidden:
            return False
        if self.kind == "embedding":
            return True
        return self.kind == "chat" and self.context_window is not None and self.tool_calling is True

    @property
    def chat_offered(self) -> bool:
        """Offered in the chat pickers (agents, sub-agents, workflow LLM nodes): an offered chat model."""
        return self.kind == "chat" and self.offered

    def to_wire(self) -> dict[str, Any]:
        """The ``GET /catalog/models`` row (plan 47 §5)."""
        return {
            "spec": self.spec,
            "provider": self.provider,
            "model": self.model,
            "name": self.name,
            "context_window": self.context_window,
            "max_output": self.max_output,
            "reasoning": self.reasoning,
            "effort_levels": list(self.effort_levels),
            "default_effort": self.default_effort,
            "tool_calling": self.tool_calling,
            "inputs": list(self.inputs),
            "release_date": self.release_date,
            "price": self.price,
            "kind": self.kind,
            "dimensions": self.dimensions,
            "offered": self.offered,
            # ``temperature`` is internal (side calls only), so it is not a wire fact.
            "sources": {fact: source for fact, source in self.sources.items() if fact != "temperature"},
            "fetched_at": self.fetched_at.isoformat() if self.fetched_at else None,
        }


def merge_layers(
    spec: str,
    provider: str,
    model: str,
    layers: list[tuple[FactSource, Mapping[str, Any]]],
    *,
    hidden: bool = False,
    fetched_at: datetime | None = None,
) -> ModelFacts:
    """Merge ``layers`` (strongest first): each fact from the first layer that knows it.

    The default effort, when no layer names one, is ``medium`` if the model's
    levels hold it (the providers' own default), credited to the source of
    the levels; otherwise none. Levels themselves are never guessed.
    """
    merged: dict[str, Any] = {}
    sources: dict[str, FactSource] = {}
    for source, layer in layers:
        for key in FACT_KEYS:
            if key not in merged and layer.get(key) is not None:
                merged[key] = layer[key]
                sources[key] = source
    levels = tuple(merged.get("effort_levels") or ())
    default = merged.get("default_effort")
    if default is not None and default not in levels:
        default = None
        sources.pop("default_effort", None)
    if default is None and "medium" in levels:
        default = "medium"
        sources["default_effort"] = sources["effort_levels"]
    return ModelFacts(
        spec=spec,
        provider=provider,
        model=model,
        name=str(merged.get("name") or model),
        context_window=merged.get("context_window"),
        max_output=merged.get("max_output"),
        reasoning=merged.get("reasoning"),
        effort_levels=levels,
        default_effort=default,
        tool_calling=merged.get("tool_calling"),
        inputs=tuple(merged.get("inputs") or ()),
        release_date=merged.get("release_date"),
        price=merged.get("price"),
        temperature=merged.get("temperature"),
        kind=merged.get("kind") or "chat",
        dimensions=merged.get("dimensions"),
        hidden=hidden,
        sources=sources,
        fetched_at=fetched_at,
    )


def model_profile(facts: ModelFacts | None) -> dict[str, Any] | None:
    """The LangChain ``profile`` a built model carries: its window feeds compaction and usage."""
    if facts is None:
        return None
    profile: dict[str, Any] = {}
    if facts.context_window is not None:
        profile["max_input_tokens"] = facts.context_window
    if facts.max_output is not None:
        profile["max_output_tokens"] = facts.max_output
    if facts.reasoning is not None:
        profile["reasoning_output"] = facts.reasoning
    if facts.tool_calling is not None:
        profile["tool_calling"] = facts.tool_calling
    if facts.inputs:
        profile.update({flag: kind in facts.inputs for kind, flag in _PROFILE_INPUT_FLAGS})
    return profile or None


__all__ = [
    "FACT_KEYS",
    "SOURCES",
    "FactLayer",
    "FactSource",
    "ModelFacts",
    "Price",
    "clean_layer",
    "layer_from_langchain_profile",
    "merge_layers",
    "model_profile",
]
