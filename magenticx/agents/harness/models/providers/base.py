"""What every provider module does (plan 47 §3.11): build a model, check a key, apply an effort.

A provider module is one :class:`ProviderAdapter`. It builds the provider's
LangChain chat model on the caller's key (never an environment fallback: the
key is always passed explicitly), tests a key with the provider's own list
call (``GET /models`` and the like, :data:`settings.model_catalog.validate_timeout_seconds`),
reads the facts that list carries about each model, and says how one effort
level is spelled in that provider's call settings. A provider that offers
embedding models also builds its LangChain embeddings client on the caller's
key (:meth:`ProviderAdapter.build_embeddings`). Adding a
provider is one more module and one more entry in ``providers/__init__.py``.

**A refusal is not an outage.** The list call's answer is sorted three ways:
401/403 is the key rejected (``auth``); 400/402/404/409/422 is the provider
refusing the request for a reason it states (``refused`` — a key not scoped
to an Anthropic workspace, no credit left, a wrong base URL); 429, 5xx, a
timeout, a connection failure or a body we cannot read is ``unreachable``.
For ``auth`` and ``refused`` the provider's own words are kept (:func:`provider_message`:
control characters stripped, whitespace collapsed, 300 characters at most,
and every credential the call sent replaced by ``***``) so the user reads why;
they are returned to the bridge, never logged.

**Per-provider options** (``X-Provider-Options``) reach an adapter as a small
``{name: value}`` mapping: today only Anthropic's ``workspace_id``.
"""
from __future__ import annotations

import json
import re
from abc import ABC, abstractmethod
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

import httpx
from langchain_core.embeddings import Embeddings
from langchain_core.language_models import BaseChatModel
from pydantic import SecretStr

from core.logging import get_logger
from core.settings import EffortLevel, settings
from harness.models.errors import EmbeddingsUnsupported
from harness.models.facts import ModelFacts, layer_from_langchain_profile, model_profile

logger = get_logger(__name__)

#: A key check's answer (plan 47 §5, ``POST /providers/{id}/validate``).
CheckReason = Literal["ok", "auth", "refused", "unreachable"]

#: A provider's own error text, as the user reads it, at most this long.
MAX_MESSAGE_CHARS = 300
#: Statuses that are the provider refusing this request for a stated reason (not an outage).
REFUSED_STATUSES = frozenset({400, 402, 404, 409, 422})
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
_SPACES = re.compile(r"\s+")
#: A credential shorter than this is not scrubbed (it would scrub ordinary words).
_MIN_SECRET_CHARS = 8

#: A provider's model list is small; a response over this is refused.
MAX_LIST_BYTES = 8 * 1024 * 1024
#: How much of a refusal's body is read for the provider's message.
MAX_ERROR_BYTES = 64 * 1024
#: Pages of a paginated model list followed at most (Anthropic, Google).
MAX_LIST_PAGES = 20


@dataclass(frozen=True)
class KeyCheck:
    """The outcome of testing one key: valid or why not, the model ids it lists, their facts."""

    valid: bool
    reason: CheckReason
    models: list[str] = field(default_factory=list)
    # model id -> what the provider itself says about it (a catalogue layer).
    facts: dict[str, dict[str, Any]] = field(default_factory=dict)
    # The provider's own words for ``auth`` / ``refused`` (scrubbed, bounded); never logged.
    message: str | None = None

    @classmethod
    def failed(cls, reason: CheckReason, message: str | None = None) -> "KeyCheck":
        return cls(valid=False, reason=reason, message=message)


class ListUnreachable(Exception):
    """The provider could not be asked (network, timeout, 429, 5xx, a body we cannot read)."""


class _ListAnswered(Exception):
    """The provider answered the list call with a refusal; ``message`` is its own words, scrubbed."""

    summary = "provider refused the request"

    def __init__(self, message: str | None = None, status_code: int | None = None) -> None:
        super().__init__(self.summary)
        self.message = message
        self.status_code = status_code


class ListUnauthorized(_ListAnswered):
    """The provider refused the key (401/403)."""

    summary = "provider refused the key"


class ListRefused(_ListAnswered):
    """The provider refused the request for a reason it states (400/402/404/409/422)."""


#: The headers and query parameters that carry a key in some provider's list call.
_CREDENTIAL_NAMES = frozenset({"authorization", "x-api-key", "x-goog-api-key", "api-key", "key"})


def _secrets_sent(headers: Mapping[str, str], params: Mapping[str, str] | None) -> list[str]:
    """The keys this call sent (credential headers and query values, ``Bearer`` stripped), to scrub."""
    values: list[str] = []
    for name, value in [*headers.items(), *((params or {}).items())]:
        if name.lower() not in _CREDENTIAL_NAMES:
            continue
        text = str(value)
        values.append(text)
        if text.lower().startswith("bearer "):
            values.append(text[7:])
    return [v for v in values if len(v) >= _MIN_SECRET_CHARS]


def provider_message(body: bytes, secrets: list[str]) -> str | None:
    """The provider's own error text from ``body``: ``error.message`` (OpenAI, Anthropic, xAI,
    OpenAI-compatible servers, Google), else a short plain-text body; scrubbed and bounded."""
    text: str | None = None
    try:
        payload = json.loads(body)
    except ValueError:
        payload = None
    if isinstance(payload, Mapping):
        error = payload.get("error")
        if isinstance(error, Mapping) and isinstance(error.get("message"), str):
            text = error["message"]
        elif isinstance(error, str):
            text = error
        elif isinstance(payload.get("message"), str):
            text = payload["message"]
        elif isinstance(payload.get("detail"), str):
            text = payload["detail"]
    elif payload is None:
        decoded = body[:2000].decode("utf-8", errors="replace").strip()
        # A short plain-text answer only; an HTML page says nothing useful.
        if decoded and not decoded.lstrip().startswith("<"):
            text = decoded
    if not text:
        return None
    for secret in sorted(secrets, key=len, reverse=True):
        text = text.replace(secret, "***")
    text = _SPACES.sub(" ", _CONTROL.sub(" ", text)).strip()
    if len(text) > MAX_MESSAGE_CHARS:
        text = text[:MAX_MESSAGE_CHARS - 1].rstrip() + "…"
    return text or None


async def get_json(
    url: str,
    *,
    headers: Mapping[str, str],
    params: Mapping[str, str] | None = None,
    client: httpx.AsyncClient | None = None,
) -> Any:
    """One GET of a provider's list call: JSON back, or :class:`ListUnauthorized` / :class:`ListUnreachable`.

    Bounded: the validate timeout, no redirects (a key must not follow one to
    another host), a size cap. Nothing about the key or the body is logged.
    ``client`` replaces the default direct client (a custom server's egress
    client); it is closed here either way. 401/403 → :class:`ListUnauthorized`,
    400/402/404/409/422 → :class:`ListRefused` (both with the provider's own
    words, every credential sent scrubbed), anything else → :class:`ListUnreachable`.
    """
    secrets = _secrets_sent(headers, params)
    timeout = httpx.Timeout(settings.model_catalog.validate_timeout_seconds)
    if client is None:
        client = httpx.AsyncClient(timeout=timeout, follow_redirects=False)
    try:
        async with client:
            async with client.stream("GET", url, headers=dict(headers), params=params, timeout=timeout) as response:
                status_code = response.status_code
                if status_code in (401, 403) or status_code in REFUSED_STATUSES:
                    raw = bytearray()
                    async for chunk in response.aiter_bytes():
                        raw.extend(chunk)
                        if len(raw) > MAX_ERROR_BYTES:
                            break
                    message = provider_message(bytes(raw[:MAX_ERROR_BYTES]), secrets)
                    if status_code in (401, 403):
                        raise ListUnauthorized(message, status_code)
                    raise ListRefused(message, status_code)
                if status_code != 200:
                    raise ListUnreachable(f"status {status_code}")
                body = bytearray()
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_LIST_BYTES:
                        raise ListUnreachable("model list too large")
    except httpx.HTTPError as exc:
        raise ListUnreachable(type(exc).__name__) from None
    try:
        return json.loads(bytes(body))
    except ValueError:
        raise ListUnreachable("model list is not JSON") from None


def secret_value(api_key: SecretStr | None) -> str:
    """The key as the list call sends it (``""`` for none: the provider then answers 401)."""
    return api_key.get_secret_value() if api_key else ""


def list_items(payload: Any, field_name: str) -> list[Any]:
    """The entries of a model list's ``field_name`` array; :class:`ListUnreachable` for any other shape."""
    items = payload.get(field_name) if isinstance(payload, Mapping) else None
    if not isinstance(items, list):
        raise ListUnreachable("unexpected model list shape")
    return items


class ProviderAdapter(ABC):
    """One provider: how its models are built, how its keys are checked, its quirks."""

    #: The provider id (``openai``, ``endpoint:vllm``, …).
    id: str
    #: Its display name.
    name: str
    #: Whether a call needs a key (an admin endpoint may not).
    needs_key: bool = True

    #: The installed LangChain package's profile table (offline fallback facts).
    langchain_profiles: Mapping[str, Mapping[str, Any]] = {}

    #: The provider runs its own web search on the user's key and answers with
    #: citations that carry each page's URL and title (plan 06: Deep Research's
    #: search when the user has no web search MCP server). The bridge keeps the
    #: same list (``engine.account.providers.offering.NATIVE_WEB_SEARCH_PROVIDERS``);
    #: a test pins the two together.
    native_web_search: bool = False

    def native_web_search_tool(self) -> dict[str, Any] | None:
        """The provider's own web search tool, as bound to its chat model; ``None`` without one.

        One bound call runs at most one search where the provider lets that be
        said (the research budget counts each call as one search).
        """
        return None

    def native_search_bind_kwargs(self) -> dict[str, Any]:
        """Call settings that go with :meth:`native_web_search_tool` (a cap on its uses)."""
        return {}

    def langchain_layer(self, model: str) -> dict[str, Any]:
        """What the installed LangChain package knows about ``model`` (possibly stale)."""
        return layer_from_langchain_profile(self.langchain_profiles.get(model))

    def endpoint_layers(self) -> dict[str, dict[str, Any]]:
        """Facts the admin states for this provider's models (endpoints only)."""
        return {}

    def common_kwargs(self, facts: ModelFacts | None) -> dict[str, Any]:
        """Settings every built model carries: its window profile, a timeout, bounded retries."""
        kwargs: dict[str, Any] = {
            "timeout": settings.model_catalog.request_timeout_seconds,
            "max_retries": settings.model_catalog.max_retries,
        }
        profile = model_profile(facts)
        if profile is not None:
            kwargs["profile"] = profile
        return kwargs

    @abstractmethod
    def build(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None, **kwargs: Any) -> BaseChatModel:
        """The provider's chat model for ``model`` on ``api_key``; ``kwargs`` are call-site extras."""

    def build_embeddings(self, model: str, api_key: SecretStr | None, facts: ModelFacts | None) -> Embeddings:
        """The provider's embeddings client for ``model`` on ``api_key``.

        Raises :class:`EmbeddingsUnsupported` by default: a provider without
        embedding models (Anthropic, xAI) overrides nothing.
        """
        raise EmbeddingsUnsupported(f"{self.id}:{model}")

    @abstractmethod
    async def check_key(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        """Test ``api_key`` with the provider's list call; the ids it lists and their facts.

        ``options`` are this provider's from ``X-Provider-Options`` (Anthropic's workspace id).
        """

    def build_with_options(
        self, model: str, api_key: SecretStr | None, facts: ModelFacts | None,
        options: Mapping[str, str] | None, **kwargs: Any,
    ) -> BaseChatModel:
        """:meth:`build` with this provider's options applied (none by default: only Anthropic has any)."""
        return self.build(model, api_key, facts, **kwargs)

    def stale_thinking_settings(self, current: Mapping[str, Any], exc: Exception) -> dict[str, Any] | None:
        """The call settings that get past ``exc`` when it refuses the history's earlier thinking.

        ``None`` for any other error, and for a provider whose thinking is not
        tied to what came before it (the default).
        """
        return None

    def effort_settings(self, model: Any, current: Mapping[str, Any], effort: EffortLevel) -> dict[str, Any]:
        """The call settings that make ``model`` think at ``effort`` (the level is known to be listed)."""
        return {"reasoning_effort": effort}

    async def run_check(self, api_key: SecretStr | None, options: Mapping[str, str] | None = None) -> KeyCheck:
        """:meth:`check_key` with the list failures mapped to the contract's reasons.

        The provider's message is returned, never logged (only the reason and status).
        """
        try:
            return await self.check_key(api_key, options)
        except ListUnauthorized as exc:
            return KeyCheck.failed("auth", exc.message)
        except ListRefused as exc:
            logger.info("provider_validate_refused", "The provider refused the model list request",
                        provider=self.id, status_code=exc.status_code)
            return KeyCheck.failed("refused", exc.message)
        except ListUnreachable as exc:
            logger.warning("provider_validate_unreachable", "The provider's model list could not be read",
                           provider=self.id, reason=str(exc))
            return KeyCheck.failed("unreachable")


__all__ = [
    "CheckReason",
    "KeyCheck",
    "ListRefused",
    "ListUnauthorized",
    "ListUnreachable",
    "ProviderAdapter",
    "get_json",
    "list_items",
    "provider_message",
    "secret_value",
]
