"""``build_chat_model(spec, credentials)``: every chat model this service runs is built here (plan 47 §3.7).

``build_embeddings(spec, credentials)`` is its twin for the user's embedding
model: only a spec the catalogue knows as ``kind = embedding``, on a provider
that embeds, on the caller's key.

A spec (``anthropic:claude-sonnet-5-5``, ``endpoint:vllm:llama``) becomes that
provider's LangChain chat model on the caller's key, from the request's
:class:`ProviderCredentials` — never a key from the environment, never a
shared or cached client. A spec whose provider has no key in the credentials
raises :class:`ProviderKeyMissing` (fail closed, no other provider is tried).

**The spec stays next to the instance.** Context windows, the stock-summarizer
exclusion, the blocking general-purpose switch, effort and usage need to know
which model an instance is; they read:

* the window from the instance's ``profile`` (set here from the catalogue);
* the spec from ``metadata["model_spec"]`` (:func:`model_spec_of`), so
  effort and the catalogue lookups never guess the provider from the class
  (an admin endpoint is a ``ChatOpenAI`` too);
* deepagents' harness-profile key from :func:`harness_key` — the
  ``<ls_provider>:<model>`` deepagents derives itself for an instance.
"""
from __future__ import annotations

from typing import Any

from deepagents._models import get_model_identifier, get_model_provider
from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from pydantic import SecretStr

from harness.models.catalog import model_facts
from harness.models.credentials import ProviderCredentials
from harness.models.errors import EmbeddingsUnsupported, ProviderKeyMissing
from harness.models.providers import ProviderAdapter, provider_adapter
from harness.models.spec import ModelSpec, is_custom_provider_id, parse_spec

#: The metadata key a built model carries its spec under.
MODEL_SPEC_KEY = "model_spec"


def _adapter(parsed: ModelSpec, credentials: ProviderCredentials) -> ProviderAdapter:
    """The adapter for ``parsed``'s provider; a custom server exists only in its call's credentials."""
    if is_custom_provider_id(parsed.provider) and parsed.provider not in credentials:
        raise ProviderKeyMissing(parsed.provider)
    return provider_adapter(parsed.provider, credentials)


def _api_key(parsed: ModelSpec, credentials: ProviderCredentials, adapter: ProviderAdapter) -> SecretStr | None:
    """The call's key for ``parsed``'s provider; :class:`ProviderKeyMissing` (fail closed) when it has none.

    Only active providers are sent, so a provider missing from the call is
    never replaced by another one; an endpoint that needs no key may have none.
    """
    if parsed.provider not in credentials:
        raise ProviderKeyMissing(parsed.provider)
    api_key = credentials.get(parsed.provider)
    if api_key is None and adapter.needs_key:
        raise ProviderKeyMissing(parsed.provider)
    return api_key


def build_chat_model(spec: str, credentials: ProviderCredentials, **kwargs: Any) -> BaseChatModel:
    """The chat model for ``spec`` on the key ``credentials`` hold for its provider.

    ``kwargs`` are call-site settings (a temperature, ``max_tokens``). Raises
    :class:`~harness.models.spec.InvalidModelSpec` for a malformed spec,
    :class:`~harness.models.errors.UnknownProvider` for an endpoint that is
    not configured, :class:`ProviderKeyMissing` when the call has no key for it.
    """
    parsed = parse_spec(spec)
    adapter = _adapter(parsed, credentials)
    api_key = _api_key(parsed, credentials, adapter)
    return adapter.build_with_options(
        parsed.model, api_key, model_facts(parsed.spec, credentials), credentials.options(parsed.provider),
        metadata={MODEL_SPEC_KEY: parsed.spec}, **kwargs,
    )


def build_embeddings(spec: str, credentials: ProviderCredentials) -> Embeddings:
    """The embeddings client for ``spec`` on the key ``credentials`` hold for its provider.

    Raises :class:`EmbeddingsUnsupported` unless the catalogue describes
    ``spec`` as an embedding model (and not hidden) and its provider can embed,
    :class:`ProviderKeyMissing` when the call has no key for the provider. Never
    cached: one client per request, like every model.
    """
    parsed = parse_spec(spec)
    adapter = _adapter(parsed, credentials)
    facts = model_facts(parsed.spec, credentials)
    if facts is None or facts.kind != "embedding" or facts.hidden:
        raise EmbeddingsUnsupported(parsed.spec)
    return adapter.build_embeddings(parsed.model, _api_key(parsed, credentials, adapter), facts)


def model_spec_of(model: Any) -> str | None:
    """The ``provider:model`` spec a chat model was built for.

    The factory's stamp first; otherwise (a model built elsewhere — tests'
    fakes, LangChain internals) LangSmith's provider and model name.
    """
    metadata = getattr(model, "metadata", None)
    if isinstance(metadata, dict) and isinstance(metadata.get(MODEL_SPEC_KEY), str):
        return metadata[MODEL_SPEC_KEY]
    try:
        params = model._get_ls_params()
    except (AttributeError, TypeError, NotImplementedError):
        return None
    provider, name = params.get("ls_provider"), params.get("ls_model_name")
    if not isinstance(provider, str) or not isinstance(name, str) or not provider or not name:
        return None
    return f"{provider}:{name}"


def harness_key(model: Any) -> str | None:
    """The key deepagents looks a model instance's ``HarnessProfile`` up by, or ``None``.

    For an instance, ``create_deep_agent`` gets no spec and resolves
    ``<ls_provider>:<model id>`` itself (``google_genai:gemini-…`` for Gemini,
    ``openai:<id>`` for an admin endpoint); a string spec is its own key.
    """
    if isinstance(model, str):
        return model or None
    if not isinstance(model, BaseChatModel):
        return None
    provider, identifier = get_model_provider(model), get_model_identifier(model)
    return f"{provider}:{identifier}" if provider and identifier else None


__all__ = [
    "MODEL_SPEC_KEY",
    "build_chat_model",
    "build_embeddings",
    "harness_key",
    "model_spec_of",
]
