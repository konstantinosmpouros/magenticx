"""The providers this service can build models for: one module each (plan 47 §3.11).

:func:`provider_adapter` is the only way to get one; it reads the admin's
``LLM_ENDPOINTS`` each time, so an endpoint exists exactly when it is
configured. A user's custom model server (``endpoint:custom-<hex>``, plan 47
§3.12) exists exactly when the call's credentials carry it: it is built from
the request's ``X-Provider-Endpoints`` entry and always reached through the
egress proxy. Adding a provider is a module here and one entry in ``_BUILTIN``.
"""
from __future__ import annotations

from core.settings import settings
from harness.models.credentials import ProviderCredentials, current_credentials
from harness.models.errors import UnknownProvider
from harness.models.providers.anthropic import AnthropicProvider
from harness.models.providers.base import KeyCheck, ProviderAdapter
from harness.models.providers.endpoint import EndpointProvider
from harness.models.providers.google import GoogleProvider
from harness.models.providers.openai import OpenAIProvider
from harness.models.providers.xai import XAIProvider
from harness.models.spec import ENDPOINT_PREFIX, is_custom_provider_id, provider_of

#: In ``BUILTIN_PROVIDERS`` order, which is the side-call order (plan 47 §5).
_BUILTIN: dict[str, ProviderAdapter] = {
    adapter.id: adapter
    for adapter in (OpenAIProvider(), AnthropicProvider(), GoogleProvider(), XAIProvider())
}


def native_search_adapter(spec: str | None) -> ProviderAdapter | None:
    """The built-in provider of ``spec`` when its own web search can serve research, else ``None``.

    Only a built-in adapter can say so: an admin endpoint or a user's custom
    model server has no web search of its own. The choice comes from the
    model the run is on, never from a message.
    """
    provider = provider_of(spec) if spec else None
    adapter = _BUILTIN.get(provider) if provider else None
    return adapter if adapter is not None and adapter.native_web_search else None


def provider_adapter(provider_id: str, credentials: ProviderCredentials | None = None) -> ProviderAdapter:
    """The adapter for ``provider_id``; :class:`UnknownProvider` when there is none.

    A custom server comes only from ``credentials`` (default: the ones bound
    for this request or task run), never from settings.
    """
    adapter = _BUILTIN.get(provider_id)
    if adapter is not None:
        return adapter
    if is_custom_provider_id(provider_id):
        custom = (credentials if credentials is not None else current_credentials()).endpoint(provider_id)
        if custom is not None:
            return EndpointProvider.custom(custom)
    elif provider_id.startswith(ENDPOINT_PREFIX):
        endpoint = settings.model_catalog.endpoint(provider_id[len(ENDPOINT_PREFIX):])
        if endpoint is not None:
            return EndpointProvider(endpoint)
    raise UnknownProvider(provider_id)


def all_adapters() -> list[ProviderAdapter]:
    """Every provider this deployment has, in side-call order: built-ins, then the admin's endpoints.

    Never a user's custom server: side calls (titles, suggestions) and the
    catalogue are platform-wide, and custom servers are one user's own.
    """
    return [*_BUILTIN.values(), *(EndpointProvider(endpoint) for endpoint in settings.model_catalog.endpoints)]


__all__ = ["KeyCheck", "ProviderAdapter", "all_adapters", "native_search_adapter", "provider_adapter"]
