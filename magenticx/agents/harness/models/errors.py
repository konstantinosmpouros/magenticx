"""What a model call can fail with because of the user's provider setup (plan 47 §3.8, §5).

Two cases the bridge acts on, both by code:

* ``provider_key_missing`` — the call needs a provider it was given no key for
  (``ProviderKeyMissing``, raised when a model is built). Before a run starts
  it is a ``428``; mid-run (a sub-agent on another provider) a run error event.
* ``provider_key_invalid`` — the provider answered 401/403 (a revoked or wrong
  key). The route answers ``401 {"code": "provider_key_invalid", "provider": …}``
  or the stream emits a ``RUN_ERROR`` with that code; the bridge then marks the
  provider ``broken``.

A third, ``endpoint_egress_unavailable``, is the deployment's: a user's custom
model server is reached only through the egress proxy, and none is configured
(``MCP_GATEWAY_URL`` empty), so it cannot be called at all — never directly.

:func:`auth_failure_provider` reads that second case out of whatever the SDKs
raised (LangChain sometimes wraps it), and says which provider it was: the
OpenAI SDK serves OpenAI, xAI and every admin endpoint, so its error is told
apart by the host it was sent to.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Any
from urllib.parse import urlsplit

import anthropic
import openai
from fastapi import HTTPException, status
from google.genai import errors as google_errors

from core.settings import settings
from harness.models.credentials import current_credentials
from harness.models.spec import ENDPOINT_PREFIX

#: Status codes that mean "this key may not do this".
_AUTH_STATUSES = frozenset({401, 403})

_OPENAI_HOSTS = {"api.openai.com": "openai", "api.x.ai": "xai"}


class ProviderKeyMissing(LookupError):
    """A model was asked for on a provider this call carries no key for."""

    code = "provider_key_missing"

    def __init__(self, provider: str) -> None:
        super().__init__(f"No key for provider {provider!r} in this call.")
        self.provider = provider


class EmbeddingsUnsupported(LookupError):
    """The provider offers no embedding model (Anthropic, xAI), or the spec is not one."""

    code = "embedding_model_unsupported"

    def __init__(self, spec: str) -> None:
        super().__init__(f"{spec!r} is not an embedding model this service can run.")
        self.spec = spec


class EndpointEgressUnavailable(LookupError):
    """A custom model server was asked for, but no egress proxy is configured to reach it through."""

    code = "endpoint_egress_unavailable"

    def __init__(self, provider: str) -> None:
        super().__init__(f"Provider {provider!r} is reached only through the egress proxy, which is not configured.")
        self.provider = provider


class UnknownProvider(LookupError):
    """A spec names a provider kind or an endpoint this deployment does not have."""

    def __init__(self, provider: str) -> None:
        super().__init__(f"Unknown provider {provider!r}.")
        self.provider = provider


class ProviderKeyInvalid(PermissionError):
    """The provider refused the key (401/403); carries which provider it was."""

    code = "provider_key_invalid"

    def __init__(self, provider: str) -> None:
        super().__init__(f"Provider {provider!r} rejected the key.")
        self.provider = provider


def _hostname(url: Any) -> str | None:
    """``url``'s host, lower-cased (``None`` when it has none or is not a URL)."""
    try:
        return (urlsplit(str(url)).hostname or "").lower() or None
    except ValueError:
        return None


def _host_provider(url: Any) -> str | None:
    """The provider an OpenAI-SDK request went to, by its host."""
    host = _hostname(url)
    if host is None:
        return None
    # A user's custom server first (it may even proxy api.openai.com): its 401
    # must never mark their built-in key broken.
    for provider_id, custom in current_credentials().endpoints.items():
        if _hostname(custom.base_url) == host:
            return provider_id
    if host in _OPENAI_HOSTS:
        return _OPENAI_HOSTS[host]
    for endpoint in settings.model_catalog.endpoints:
        if _hostname(endpoint.base_url) == host:
            return f"{ENDPOINT_PREFIX}{endpoint.id}"
    return None


def _one(exc: BaseException) -> str | None:
    """The provider ``exc`` itself says rejected the key, without following its causes."""
    if isinstance(exc, ProviderKeyInvalid):
        return exc.provider
    if isinstance(exc, anthropic.APIStatusError) and exc.status_code in _AUTH_STATUSES:
        return "anthropic"
    if isinstance(exc, openai.APIStatusError) and exc.status_code in _AUTH_STATUSES:
        request = getattr(exc.response, "request", None)
        return _host_provider(getattr(request, "url", None)) or "openai"
    if isinstance(exc, google_errors.APIError) and (
        exc.code in _AUTH_STATUSES
        # Gemini answers a bad key with 400 INVALID_ARGUMENT, reason API_KEY_INVALID.
        or (exc.code == 400 and "API_KEY_INVALID" in json.dumps(exc.details, default=str))
    ):
        return "google"
    return None


def _chain(exc: BaseException) -> Iterator[BaseException]:
    """``exc`` and what caused it (``__cause__``, else ``__context__``), each once — a cycle ends the walk."""
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        yield current
        current = current.__cause__ or current.__context__


def auth_failure_provider(exc: BaseException) -> str | None:
    """The provider whose 401/403 caused ``exc`` (anywhere in its chain), or ``None``."""
    return next((provider for link in _chain(exc) if (provider := _one(link)) is not None), None)


def key_invalid_error(provider: str) -> HTTPException:
    """The contract's ``401 provider_key_invalid`` for a route (not a stream)."""
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail={"code": ProviderKeyInvalid.code, "provider": provider},
    )


def provider_error_code(exc: BaseException) -> tuple[str, str] | None:
    """``(code, provider)`` for a provider-setup failure anywhere in ``exc``'s chain, else ``None``.

    Used by the run-error encoder so a stream ends with the code the bridge acts on.
    """
    for link in _chain(exc):
        if isinstance(link, (ProviderKeyMissing, EndpointEgressUnavailable)):
            return link.code, link.provider
    provider = auth_failure_provider(exc)
    return (ProviderKeyInvalid.code, provider) if provider is not None else None


__all__ = [
    "EmbeddingsUnsupported",
    "EndpointEgressUnavailable",
    "ProviderKeyInvalid",
    "ProviderKeyMissing",
    "UnknownProvider",
    "auth_failure_provider",
    "key_invalid_error",
    "provider_error_code",
]
