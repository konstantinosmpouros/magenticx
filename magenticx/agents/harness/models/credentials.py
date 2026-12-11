"""This request's provider keys (plan 47 §3.7): request-scoped, never in the graph config.

The bridge resolves the run owner's keys for every provider a call needs and
sends them in one header, ``X-Provider-Credentials`` (a JSON object
``{"<provider id>": "<api key>"}``, only ``active`` providers). A model-backed
route takes them with :func:`require_provider_credentials`, which answers
``428 provider_key_missing`` when there are none and otherwise binds them to a
contextvar for the request. An agent captures them when it is constructed
(``BaseAgent.credentials``) and hands them to ``build_chat_model`` explicitly.

Where they must never be: the run config, the run context (both checkpointed
by LangGraph and traced to Langfuse), the event log, a task row, a log line.
The values are ``SecretStr``, so a stray ``repr`` prints asterisks, and a
malformed header is refused without echoing what it held. A background task
(plan 41) outlives its request: its runner fetches its owner's keys from the
bridge (``utils.mcp_access.fetch_background_provider_credentials``) and binds
them inside the task's own asyncio task, whose context no other request shares.

**Custom model servers** (plan 47 §3.12). A user's own OpenAI-compatible
server is provider ``endpoint:custom-<16 hex>``; its base URL and the facts of
its models travel with the keys, in a second header, ``X-Provider-Endpoints``
(``{"endpoint:custom-<hex>": {"base_url", "egress": true, "models": {id: facts}}}``),
resolved by the bridge from the owner's own rows at send time. They are held
here, on the same object, as :class:`CustomEndpoint` entries: one contextvar
carries both, so wherever a key is visible its server is too, and nowhere
else. A header endpoint must name a provider the keys header carries, must
say ``egress: true`` (it is reached only through the stack's egress proxy) and
must be an ``https`` URL on port 443 without credentials, query or fragment;
anything else is refused whole (``provider_endpoints_invalid``), without
echoing what it held. The URL is never logged and never in a ``repr``.

**Provider options** (``X-Provider-Options``): settings a provider needs
beside the key, per provider — today only Anthropic's ``workspace_id`` (a key
scoped to several workspaces must name one). ``{"anthropic": {"workspace_id":
"<id>"}}``; any other provider, field or a malformed value is refused whole
(``provider_options_invalid``), never echoed, never logged.
"""
from __future__ import annotations

import json
import re
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any

from fastapi import HTTPException, Request, status
from pydantic import SecretStr, ValidationError

from core.security.mcp_egress import McpEgressRefused, check_endpoint_url
from core.settings import LlmEndpointModel
from harness.models.spec import ENDPOINT_PREFIX, is_custom_provider_id, is_model_id, is_provider_id

#: The header the keys travel in, bridge → agents (and agents → rag later).
PROVIDER_CREDENTIALS_HEADER = "X-Provider-Credentials"

#: The header a user's custom servers travel in, bridge → agents (plan 47 §3.12).
PROVIDER_ENDPOINTS_HEADER = "X-Provider-Endpoints"

#: Bounds on the header: a handful of providers, each with a short key.
MAX_HEADER_BYTES = 16 * 1024
MAX_PROVIDERS = 32
MAX_KEY_CHARS = 1024

#: Bounds on the endpoints header: a user has at most 10 servers.
MAX_ENDPOINTS = 16
MAX_ENDPOINT_MODELS = 200
MAX_BASE_URL_CHARS = 300
_ENDPOINT_FIELDS = frozenset({"base_url", "egress", "models"})

#: The header a provider's options travel in (Anthropic's workspace id), bridge → agents.
PROVIDER_OPTIONS_HEADER = "X-Provider-Options"
MAX_OPTIONS_BYTES = 2 * 1024
#: provider id -> option name -> the pattern its value must match. Nothing else is accepted.
_OPTION_RULES: dict[str, dict[str, re.Pattern[str]]] = {
    "anthropic": {"workspace_id": re.compile(r"^[A-Za-z0-9_-]{1,100}$")},
}


class InvalidProviderCredentials(ValueError):
    """The header is malformed. The message never quotes its content."""


class InvalidProviderEndpoints(InvalidProviderCredentials):
    """The endpoints header (or the background answer's ``endpoints``) is malformed. Never quotes it."""


class InvalidProviderOptions(InvalidProviderCredentials):
    """The options header (or the background answer's ``options``) is malformed. Never quotes it."""


def parse_options(data: Any) -> dict[str, Mapping[str, str]]:
    """Validate a decoded options object: known providers, known fields, values by their pattern."""
    if data is None:
        return {}
    if not isinstance(data, Mapping):
        raise InvalidProviderOptions("Provider options must be a JSON object.")
    options: dict[str, Mapping[str, str]] = {}
    for provider, fields in data.items():
        rules = _OPTION_RULES.get(provider) if isinstance(provider, str) else None
        if rules is None or not isinstance(fields, Mapping):
            raise InvalidProviderOptions("Provider options name an unknown provider.")
        values: dict[str, str] = {}
        for name, value in fields.items():
            pattern = rules.get(name) if isinstance(name, str) else None
            if pattern is None or not isinstance(value, str) or not pattern.match(value):
                raise InvalidProviderOptions("A provider option is unknown or malformed.")
            values[name] = value
        if values:
            options[provider] = MappingProxyType(values)
    return options


@dataclass(frozen=True, repr=False)
class CustomEndpoint:
    """One user's custom model server for this call: where it is and what its models are.

    Always reached through the egress proxy (that is what ``egress: true``
    promised). ``models`` maps a model id to the facts the bridge stored for
    it (the server's own list, a models.dev match or the user's entry).
    """

    provider_id: str
    base_url: str
    models: Mapping[str, LlmEndpointModel]

    def __repr__(self) -> str:  # never the URL
        return f"CustomEndpoint(provider_id={self.provider_id!r}, models={len(self.models)})"

    __str__ = __repr__


def _check_base_url(value: Any) -> str:
    """A custom server's base URL, if acceptable: http(s), a host, any port, no userinfo/query/fragment."""
    if not isinstance(value, str) or not value or len(value) > MAX_BASE_URL_CHARS:
        raise InvalidProviderEndpoints("A custom server's base URL is malformed.")
    if "?" in value or "#" in value or any(ch.isspace() for ch in value):
        raise InvalidProviderEndpoints("A custom server's base URL may not carry a query or fragment.")
    try:
        check_endpoint_url(value)
    except McpEgressRefused:
        raise InvalidProviderEndpoints("A custom server's base URL is not allowed.") from None
    return value.rstrip("/")


def parse_endpoints(data: Any, providers: frozenset[str]) -> dict[str, CustomEndpoint]:
    """Validate a decoded endpoints object against the call's ``providers``.

    Raises :class:`InvalidProviderEndpoints` (whole, never partly accepted).
    """
    if data is None:
        return {}
    if not isinstance(data, Mapping):
        raise InvalidProviderEndpoints("Provider endpoints must be a JSON object.")
    if len(data) > MAX_ENDPOINTS:
        raise InvalidProviderEndpoints("Too many custom servers in the endpoints.")
    endpoints: dict[str, CustomEndpoint] = {}
    for provider_id, entry in data.items():
        if not is_custom_provider_id(provider_id):
            raise InvalidProviderEndpoints("Provider endpoints may only name custom servers.")
        if provider_id not in providers:
            raise InvalidProviderEndpoints("A custom server in the endpoints has no credentials entry.")
        if not isinstance(entry, Mapping) or not set(entry) <= _ENDPOINT_FIELDS:
            raise InvalidProviderEndpoints("A custom server entry is malformed.")
        if entry.get("egress") is not True:
            raise InvalidProviderEndpoints("A custom server must be reached through the egress proxy.")
        base_url = _check_base_url(entry.get("base_url"))
        raw_models = entry.get("models") or {}
        if not isinstance(raw_models, Mapping) or len(raw_models) > MAX_ENDPOINT_MODELS:
            raise InvalidProviderEndpoints("A custom server's model list is malformed.")
        models: dict[str, LlmEndpointModel] = {}
        for model_id, facts in raw_models.items():
            if not isinstance(model_id, str) or not is_model_id(model_id):
                raise InvalidProviderEndpoints("A custom server's model id is malformed.")
            try:
                models[model_id] = LlmEndpointModel.model_validate(facts if facts is not None else {})
            except ValidationError:
                raise InvalidProviderEndpoints("A custom server's model facts are malformed.") from None
        endpoints[provider_id] = CustomEndpoint(provider_id, base_url, MappingProxyType(models))
    return endpoints


class ProviderCredentials:
    """The provider keys of one request (or one background task run), by provider id.

    Immutable once built; values stay ``SecretStr`` until a provider module
    hands one to its client. Empty means "this call has no providers". An
    admin endpoint that needs no key arrives as ``{"endpoint:<id>": ""}``: it
    is a provider of this call with no key (:meth:`get` is ``None``).
    """

    __slots__ = ("_keys", "_keyless", "_endpoints", "_options")

    def __init__(
        self,
        keys: Mapping[str, SecretStr | str] | None = None,
        endpoints: Mapping[str, CustomEndpoint] | None = None,
        options: Mapping[str, Mapping[str, str]] | None = None,
    ) -> None:
        self._keys: dict[str, SecretStr] = {}
        self._keyless: set[str] = set()
        for provider, value in (keys or {}).items():
            secret = value if isinstance(value, SecretStr) else SecretStr(value)
            if secret.get_secret_value():
                self._keys[provider] = secret
            else:
                self._keyless.add(provider)
        # Only custom servers this call also carries a key (or a keyless entry) for.
        self._endpoints: Mapping[str, CustomEndpoint] = MappingProxyType(
            {pid: endpoint for pid, endpoint in (endpoints or {}).items() if pid in self}
        )
        self._options: Mapping[str, Mapping[str, str]] = MappingProxyType(dict(options or {}))

    @staticmethod
    def _decode(raw: str, error: type[InvalidProviderCredentials], what: str, limit: int = MAX_HEADER_BYTES) -> Any:
        """One header's JSON, bounded in size; ``error`` (never quoting it) when it is not."""
        if len(raw.encode("utf-8")) > limit:
            raise error(f"The provider {what} header is too large.")
        try:
            return json.loads(raw)
        except ValueError:
            raise error(f"The provider {what} header is not JSON.") from None

    @classmethod
    def from_header(
        cls, raw: str | None, endpoints_raw: str | None = None, options_raw: str | None = None,
    ) -> "ProviderCredentials":
        """Parse the headers; :class:`InvalidProviderCredentials` (or its endpoints subclass) when malformed.

        ``raw`` is ``X-Provider-Credentials``: only a JSON object of known
        provider ids to non-empty strings without whitespace. ``endpoints_raw``
        is ``X-Provider-Endpoints`` and ``options_raw`` ``X-Provider-Options``
        (see the module doc). Absent (``None`` or blank) is an empty set.
        """
        data: Any = {} if raw is None or not raw.strip() else cls._decode(raw, InvalidProviderCredentials, "credentials")
        endpoints: Any = None
        if endpoints_raw is not None and endpoints_raw.strip():
            endpoints = cls._decode(endpoints_raw, InvalidProviderEndpoints, "endpoints")
        options: Any = None
        if options_raw is not None and options_raw.strip():
            options = cls._decode(options_raw, InvalidProviderOptions, "options", MAX_OPTIONS_BYTES)
        return cls.from_mapping(data, endpoints, options)

    @classmethod
    def from_mapping(cls, data: Any, endpoints: Any = None, options: Any = None) -> "ProviderCredentials":
        """Validate a decoded ``{provider id: key}`` object (the header's, or the bridge's answer).

        ``endpoints`` is the decoded endpoints object, checked against these
        providers; ``options`` the decoded provider options.
        """
        if not isinstance(data, Mapping):
            raise InvalidProviderCredentials("Provider credentials must be a JSON object.")
        if len(data) > MAX_PROVIDERS:
            raise InvalidProviderCredentials("Too many providers in the credentials.")
        keys: dict[str, SecretStr] = {}
        for provider, value in data.items():
            if not isinstance(provider, str) or not is_provider_id(provider):
                raise InvalidProviderCredentials("Provider credentials name an unknown provider.")
            if isinstance(value, str) and value == "" and provider.startswith(ENDPOINT_PREFIX):
                keys[provider] = SecretStr("")  # a keyless admin endpoint (the bridge's convention)
                continue
            if (
                not isinstance(value, str)
                or not value
                or len(value) > MAX_KEY_CHARS
                or any(ch.isspace() or ord(ch) < 32 for ch in value)
            ):
                raise InvalidProviderCredentials("A provider key in the credentials is malformed.")
            keys[provider] = SecretStr(value)
        return cls(keys, parse_endpoints(endpoints, frozenset(keys)), parse_options(options))

    def get(self, provider: str) -> SecretStr | None:
        """The key for ``provider``, or ``None`` when this call carries none."""
        return self._keys.get(provider)

    def endpoint(self, provider: str) -> CustomEndpoint | None:
        """The custom server ``provider`` names in this call, or ``None``."""
        return self._endpoints.get(provider)

    def options(self, provider: str) -> Mapping[str, str]:
        """``provider``'s options in this call (``{}`` when none)."""
        return self._options.get(provider) or MappingProxyType({})

    @property
    def endpoints(self) -> Mapping[str, CustomEndpoint]:
        """This call's custom servers, by provider id (read-only)."""
        return self._endpoints

    def providers(self) -> frozenset[str]:
        """The provider ids this call may use (with a key, or a keyless endpoint)."""
        return frozenset(self._keys) | frozenset(self._keyless)

    def __bool__(self) -> bool:
        return bool(self._keys) or bool(self._keyless)

    def __contains__(self, provider: object) -> bool:
        return provider in self._keys or provider in self._keyless

    def __repr__(self) -> str:  # never the values
        return f"ProviderCredentials(providers={sorted(self.providers())})"

    __str__ = __repr__

    def __reduce__(self) -> Any:
        # Never pickled/deep-copied into a checkpoint or a cache: fail loudly instead.
        raise TypeError("ProviderCredentials must not be serialized")


#: The current request's (or task run's) credentials.
_current: ContextVar[ProviderCredentials | None] = ContextVar("provider_credentials", default=None)


def current_credentials() -> ProviderCredentials:
    """The credentials bound for this request or task run; empty when none were bound."""
    return _current.get() or ProviderCredentials()


def bind_credentials(credentials: ProviderCredentials) -> None:
    """Bind ``credentials`` for the rest of the current context (one request / one task run).

    Not reset on purpose: a request's context ends with its task, and a
    streaming response's generator runs in a child of it, which must still see them.
    """
    _current.set(credentials)


@contextmanager
def credentials_bound(credentials: ProviderCredentials) -> Iterator[ProviderCredentials]:
    """Bind ``credentials`` inside a block, then restore what was bound before (tests, one-off calls)."""
    token = _current.set(credentials)
    try:
        yield credentials
    finally:
        _current.reset(token)


def key_missing_error(providers: list[str] | None = None) -> HTTPException:
    """The contract's ``428 provider_key_missing`` (with the providers lacking a key, when known)."""
    detail: dict[str, Any] = {"code": "provider_key_missing"}
    if providers:
        detail["providers"] = sorted(providers)
    return HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED, detail=detail)


def parse_request_credentials(request: Request) -> ProviderCredentials:
    """This request's credentials (and custom servers) from its headers; 422 (without the content) when malformed."""
    try:
        return ProviderCredentials.from_header(
            request.headers.get(PROVIDER_CREDENTIALS_HEADER),
            request.headers.get(PROVIDER_ENDPOINTS_HEADER),
            request.headers.get(PROVIDER_OPTIONS_HEADER),
        )
    except InvalidProviderOptions as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "provider_options_invalid", "message": str(exc)},
        ) from None
    except InvalidProviderEndpoints as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "provider_endpoints_invalid", "message": str(exc)},
        ) from None
    except InvalidProviderCredentials as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail={"code": "provider_credentials_invalid", "message": str(exc)},
        ) from None


async def require_provider_credentials(request: Request) -> ProviderCredentials:
    """Dependency for every model-backed route: the header's keys, bound for this request.

    Absent or ``{}`` → ``428 {"detail": {"code": "provider_key_missing"}}``.
    An ``async`` dependency on purpose: FastAPI awaits it in the request's own
    context, so the binding is visible to the handler and to its stream.
    """
    credentials = parse_request_credentials(request)
    if not credentials:
        raise key_missing_error()
    bind_credentials(credentials)
    return credentials


async def bind_request_credentials(request: Request) -> ProviderCredentials:
    """Dependency for a route whose model calls are optional (a workflow run: only its
    LLM steps need a key): the header's keys bound for the request, possibly none.
    A step that needs a missing key fails with ``provider_key_missing`` itself."""
    credentials = parse_request_credentials(request)
    bind_credentials(credentials)
    return credentials


__all__ = [
    "PROVIDER_CREDENTIALS_HEADER",
    "PROVIDER_ENDPOINTS_HEADER",
    "PROVIDER_OPTIONS_HEADER",
    "CustomEndpoint",
    "InvalidProviderCredentials",
    "InvalidProviderEndpoints",
    "InvalidProviderOptions",
    "ProviderCredentials",
    "bind_credentials",
    "bind_request_credentials",
    "credentials_bound",
    "current_credentials",
    "key_missing_error",
    "parse_endpoints",
    "parse_options",
    "parse_request_credentials",
    "require_provider_credentials",
]
