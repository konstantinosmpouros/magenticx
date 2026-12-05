"""Model specs and provider ids: the one place that knows how ``provider:model`` is spelled.

A provider id is ``openai``, ``anthropic``, ``google``, ``xai`` or
``endpoint:<id>`` (an admin-defined OpenAI-compatible endpoint); a model spec
is ``<provider id>:<model>``, so an endpoint model reads
``endpoint:vllm:llama-3.3-70b`` (plan 47 §5). Everything that splits a spec
goes through :func:`parse_spec`, so the endpoint's extra colon is handled once.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

#: The built-in providers, in the order side calls try them (plan 47 §5);
#: admin endpoints come after them, in their configured order.
BUILTIN_PROVIDERS: tuple[str, ...] = ("openai", "anthropic", "google", "xai")

#: ``endpoint:<id>`` — the id as ``LLM_ENDPOINTS`` allows it.
ENDPOINT_PREFIX = "endpoint:"
_ENDPOINT_ID = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")

#: The reserved prefix of a user's custom server id (``custom-<hex>``).
CUSTOM_ENDPOINT_PREFIX = "custom-"
#: ``endpoint:custom-<16 hex>`` — a custom server's whole provider id.
_CUSTOM_PROVIDER_ID = re.compile(r"^endpoint:custom-[0-9a-f]{16}$")

#: A model id as providers spell them (``gpt-6-luna``, ``models/gemini-…`` is
#: normalised before it gets here, ``meta-llama/Llama-3.3-70B``).
_MODEL_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$")

#: A dated snapshot suffix: ``gpt-5-2025-08-07``, ``claude-opus-4-5-20251101``.
_DATED_SUFFIX = re.compile(r"-(\d{4}-\d{2}-\d{2}|\d{8})$")


class InvalidModelSpec(ValueError):
    """A string that is not a ``provider:model`` spec of a known provider kind."""


@dataclass(frozen=True)
class ModelSpec:
    """A parsed spec: which provider, which model."""

    provider: str
    model: str

    @property
    def spec(self) -> str:
        """The spec string again (``provider:model``)."""
        return f"{self.provider}:{self.model}"


def is_provider_id(value: str) -> bool:
    """Whether ``value`` names a provider kind this service can build (an endpoint need not exist)."""
    if value in BUILTIN_PROVIDERS:
        return True
    if value.startswith(ENDPOINT_PREFIX):
        return bool(_ENDPOINT_ID.match(value[len(ENDPOINT_PREFIX):]))
    return False


def is_custom_provider_id(value: object) -> bool:
    """Whether ``value`` is a user's custom model server (``endpoint:custom-<16 hex>``)."""
    return isinstance(value, str) and bool(_CUSTOM_PROVIDER_ID.match(value))


def is_model_id(value: str) -> bool:
    """Whether ``value`` is a plausible provider model id (bounded, no whitespace)."""
    return bool(_MODEL_ID.match(value))


def parse_spec(spec: str) -> ModelSpec:
    """Split ``spec`` into its provider id and model; :class:`InvalidModelSpec` otherwise."""
    if not isinstance(spec, str):
        raise InvalidModelSpec("a model spec is a string")
    if spec.startswith(ENDPOINT_PREFIX):
        endpoint_id, sep, model = spec[len(ENDPOINT_PREFIX):].partition(":")
        provider = f"{ENDPOINT_PREFIX}{endpoint_id}"
    else:
        provider, sep, model = spec.partition(":")
    if not sep or not is_provider_id(provider) or not is_model_id(model):
        raise InvalidModelSpec("not a provider:model spec of a known provider")
    return ModelSpec(provider=provider, model=model)


def provider_of(spec: str) -> str | None:
    """The provider id of ``spec``, or ``None`` when it is not a valid spec."""
    try:
        return parse_spec(spec).provider
    except InvalidModelSpec:
        return None


def base_model(model: str) -> str | None:
    """The base model of a dated snapshot (``gpt-5-2025-08-07`` → ``gpt-5``), else ``None``."""
    base = _DATED_SUFFIX.sub("", model)
    return base if base != model and base else None


__all__ = [
    "BUILTIN_PROVIDERS",
    "CUSTOM_ENDPOINT_PREFIX",
    "ENDPOINT_PREFIX",
    "InvalidModelSpec",
    "ModelSpec",
    "base_model",
    "is_custom_provider_id",
    "is_model_id",
    "is_provider_id",
    "parse_spec",
    "provider_of",
]
