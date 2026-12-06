"""Model providers per user (plan 47): the lifecycle, the daily check, and credential delivery.

**The lifecycle** (§3.2) is configure → key → validate → enable, one state per
(user, provider), derived from one ``user_providers`` row (no row =
``not_configured``; :func:`provider_state`). **Only ``active`` feeds anything
else**: the pickers, the runs and the side calls.

* **Save a key** — plan 46's store seals it (``user_secrets.put``, purpose
  ``llm_provider:<provider_id>:api_key``) inside the request's transaction,
  then the agents service tests it (``POST /providers/{id}/validate``, the key
  in ``X-Provider-Credentials``). A key the provider rejects (``auth``) is
  **not stored**: the transaction is rolled back, so a replaced key stays as it
  was, and the route answers ``422 provider_key_rejected``. A provider that
  cannot be reached leaves ``configured``; a pass gives ``validated`` — or
  ``active`` again when it was switched on before (a replaced broken key).
* **Test** re-runs the call with the stored key; a rejection now marks the
  provider ``broken``.
* **Turn on** needs a passed test (``409 provider_not_validated``); **turn
  off** works from any state at once, without a fresh sign-in.
* **Remove** deletes the key and the row.
* **Broken** is also set by any model call that the provider refused (agents
  answers ``401 provider_key_invalid``, or a run error event with that code)
  and by the daily check of active providers (:func:`run_provider_daily_check`).

**Delivery** (§3.7): :func:`credentials_for` checks that every provider a call
needs is ``active`` and only then has the store open those keys (reason
``model_call``, with the run id) for the outgoing request; the caller puts them
in one header (:func:`credentials_header`) and nowhere else — never the run
config, the event log, a trial draft, a task row or a log. :func:`side_call_credentials`
is the side calls' variant (titles, suggestions): the one provider of the
conversation agent's main model when it is active, or nothing (the side call
is then skipped, never failed). There is no fallback provider anywhere.

**Custom servers** (§3.12): a user's own OpenAI-compatible server is one
more provider of theirs, ``endpoint:custom-<16 hex>`` (``engine.account.model_servers``;
added, edited and removed by ``engine.account.custom_servers``). It goes
through this same lifecycle on its ``user_providers`` row; what differs is
that its base URL and model facts live on the user's ``user_model_servers``
row and travel with the call in a second header, ``X-Provider-Endpoints``
(:func:`credentials_header`), resolved from the owner's row at send time and
never from client input. Every provider list here is per user
(:func:`user_offered_providers`): nobody else ever sees, tests or uses
another user's server.

**Never logged**: a key, a hint, a custom server's URL or a provider's own
error text. Audit events carry keyed hashes of the user and the provider id.
"""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

import httpx
from fastapi import HTTPException, status
from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import SessionLocal, UserModelServerTable, UserProviderTable
from core.logging import get_context, get_logger, hash_identifier
from core.security.internal_trust import internal_service_headers
from core.security.tls import get_httpx_verify
from core.settings import settings
from engine.account import model_servers, user_secrets
# A module object: model_availability imports this module too (the cycle resolves at call time).
import engine.agents.model_availability as model_availability
from engine.account.step_up import has_secrets_window
from engine.agents.service_urls import AGENTS_SERVICE_URL
from schema import CustomServerModelOut, ProviderOut, ProvidersResponse
from utils.public_url import url_host

logger = get_logger(__name__)

#: The header every model-backed agents route reads the user's keys from.
CREDENTIALS_HEADER = "X-Provider-Credentials"
#: The header that carries the user's custom servers a call needs (base URL + model facts).
ENDPOINTS_HEADER = "X-Provider-Endpoints"
#: The header that carries non-secret provider settings (Anthropic's workspace id).
OPTIONS_HEADER = "X-Provider-Options"
#: The providers that take options, and which.
_PROVIDER_OPTIONS = {"anthropic": ("workspace_id",)}
#: Above this the two headers risk the agents service's 16 KiB header limit.
_HEADER_WARN_BYTES = 12 * 1024

#: The built-in providers, in the order side calls try them (plan 47 §5).
BUILTIN_PROVIDERS: tuple[tuple[str, str], ...] = (
    ("openai", "OpenAI"),
    ("anthropic", "Anthropic"),
    ("google", "Google"),
    ("xai", "xAI"),
)
ENDPOINT_PREFIX = "endpoint:"

#: Error codes on the model-backed routes (plan 47 §5).
CODE_INACTIVE = "provider_inactive"
CODE_INVALID = "provider_key_invalid"
CODE_MISSING = "provider_key_missing"
CODE_REJECTED = "provider_key_rejected"
CODE_NOT_VALIDATED = "provider_not_validated"
CODE_OPTION_UNSUPPORTED = "provider_option_unsupported"
#: The codes that block a model call before it starts.
PROVIDER_BLOCK_CODES = frozenset({CODE_INACTIVE, CODE_INVALID, CODE_MISSING})

#: Coarse reasons a provider turned ``broken`` — never the provider's text.
BROKEN_REASONS = frozenset({"provider_401", "provider_403", "provider_refused", "revoked"})


# ---------------------------------------------------------------------------
# The providers the platform offers
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class ProviderInfo:
    """One provider a user can set up: a built-in one, an admin endpoint, or their own custom server."""

    id: str
    name: str
    kind: str  # "builtin" | "endpoint" | "custom"
    needs_key: bool = True


def offered_providers() -> list[ProviderInfo]:
    """The built-in providers, then the admin's endpoints (``LLM_ENDPOINTS``), in side-call order."""
    providers = [ProviderInfo(id=pid, name=name, kind="builtin") for pid, name in BUILTIN_PROVIDERS]
    providers.extend(
        ProviderInfo(id=f"{ENDPOINT_PREFIX}{e['id']}", name=e["name"], kind="endpoint", needs_key=bool(e["needs_key"]))
        for e in settings.providers.endpoints
    )
    return providers


def provider_info(provider_id: str) -> ProviderInfo | None:
    """The platform provider with that id, or None (an unknown id, a removed endpoint, a custom server)."""
    return next((p for p in offered_providers() if p.id == provider_id), None)


def is_known_provider_id(provider_id: str) -> bool:
    """Whether ``provider_id`` names a platform provider or has a custom server's shape (owner not checked)."""
    return provider_info(provider_id) is not None or model_servers.is_custom_provider_id(provider_id)


def _custom_info(server: UserModelServerTable) -> ProviderInfo:
    return ProviderInfo(id=model_servers.provider_id_of(server.id), name=server.name, kind="custom",
                        needs_key=bool(server.needs_key))


async def _user_offering(
    db: AsyncSession, user_id: str
) -> tuple[list[ProviderInfo], dict[str, UserModelServerTable]]:
    """The providers this user can set up, in side-call order, and their custom servers by provider id."""
    servers = {model_servers.provider_id_of(row.id): row for row in await model_servers.user_servers(db, user_id)}
    return [*offered_providers(), *(_custom_info(row) for row in servers.values())], servers


async def user_offered_providers(db: AsyncSession, user_id: str) -> list[ProviderInfo]:
    """The platform's providers, then this user's own custom servers (oldest first)."""
    return (await _user_offering(db, user_id))[0]


async def user_provider_info(db: AsyncSession, user_id: str, provider_id: str) -> ProviderInfo | None:
    """One provider this user can set up: a platform one, or a custom server of **theirs** (never another user's)."""
    if model_servers.is_custom_provider_id(provider_id):
        row = await model_servers.server_row(db, user_id, model_servers.server_id_of(provider_id))
        return _custom_info(row) if row is not None else None
    return provider_info(provider_id)


def provider_order(provider_id: str) -> int:
    """A provider's place in the side-call order; custom servers and unknown ids last."""
    for index, info in enumerate(offered_providers()):
        if info.id == provider_id:
            return index
    return len(BUILTIN_PROVIDERS) + 10_000


def provider_of_spec(spec: str | None) -> str | None:
    """The provider id of a model spec: ``openai:gpt-6`` → ``openai``,
    ``endpoint:vllm:qwen3`` → ``endpoint:vllm``; None when it names none."""
    if not isinstance(spec, str) or ":" not in spec:
        return None
    head, _, rest = spec.partition(":")
    if head == "endpoint":
        endpoint_id, sep, model = rest.partition(":")
        return f"{ENDPOINT_PREFIX}{endpoint_id}" if endpoint_id and sep and model else None
    return head if head and rest else None


def model_of_spec(spec: str) -> str:
    """The model id part of a spec (what the provider's own list names)."""
    provider = provider_of_spec(spec) or ""
    return spec[len(provider) + 1:] if provider else spec


def secret_purpose(provider_id: str) -> str:
    """The plan 46 store purpose of a provider's key."""
    return f"llm_provider:{provider_id}:api_key"


async def require_offered(db: AsyncSession, user_id: str, provider_id: str) -> ProviderInfo:
    """The provider, if this user can set it up; 404 otherwise (another user's server too)."""
    info = await user_provider_info(db, user_id, provider_id)
    if info is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": "provider_not_found", "message": "No such provider."})
    return info


async def _server_for(db: AsyncSession, user_id: str, provider_id: str) -> UserModelServerTable | None:
    """The user's own custom server behind ``provider_id`` (None for a platform provider)."""
    if not model_servers.is_custom_provider_id(provider_id):
        return None
    return await model_servers.server_row(db, user_id, model_servers.server_id_of(provider_id))


# ---------------------------------------------------------------------------
# State
# ---------------------------------------------------------------------------
def provider_state(row: UserProviderTable | None) -> str:
    """The derived state (§4): never stored, so it can never disagree with itself."""
    if row is None:
        return "not_configured"
    if row.validation == "failed_auth":
        return "broken"
    if row.validation == "passed":
        if row.enabled:
            return "active"
        return "inactive" if row.disabled_at is not None else "validated"
    return "configured"


def _utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def _rows(db: AsyncSession, user_id: str) -> dict[str, UserProviderTable]:
    rows = (await db.execute(select(UserProviderTable).where(UserProviderTable.user_id == user_id))).scalars()
    return {row.provider_id: row for row in rows}


async def provider_row(db: AsyncSession, user_id: str, provider_id: str) -> UserProviderTable | None:
    """The user's lifecycle row for one provider (``None`` = ``not_configured``)."""
    return (
        await db.execute(
            select(UserProviderTable).where(
                UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id
            )
        )
    ).scalar_one_or_none()


async def provider_states(db: AsyncSession, user_id: str) -> dict[str, str]:
    """Every provider this user can set up, with its state (``not_configured`` without a row)."""
    rows = await _rows(db, user_id)
    return {info.id: provider_state(rows.get(info.id)) for info in await user_offered_providers(db, user_id)}


async def provider_names(db: AsyncSession, user_id: str) -> dict[str, str]:
    """Display names of every provider this user can set up (their custom servers' too)."""
    return {info.id: info.name for info in await user_offered_providers(db, user_id)}


async def active_provider_models(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """The user's active providers → the model ids each one's key listed, in side-call order.

    Custom servers come last, oldest first: the order of the user's list.
    """
    rows = await _rows(db, user_id)
    infos = await user_offered_providers(db, user_id)
    return {
        info.id: _listed_models(rows[info.id])
        for info in infos
        if provider_state(rows.get(info.id)) == "active"
    }


async def custom_catalog_rows(db: AsyncSession, user_id: str) -> dict[str, dict[str, Any]]:
    """This user's custom servers' models as catalogue rows (``spec`` → row), for the pickers and checks."""
    rows: dict[str, dict[str, Any]] = {}
    for server in await model_servers.user_servers(db, user_id):
        rows.update(model_servers.catalog_rows(server))
    return rows


# ---------------------------------------------------------------------------
# The provider objects the UI shows
# ---------------------------------------------------------------------------
def _server_models_out(server: UserModelServerTable) -> list[CustomServerModelOut]:
    out = []
    for model in sorted(model_servers.server_models(server)):
        window, source = model_servers.effective_window(model_servers.server_models(server)[model])
        out.append(CustomServerModelOut(id=model, contextWindow=window, contextSource=source))  # type: ignore[arg-type]
    return out


def row_options(row: UserProviderTable | None) -> dict[str, str]:
    """A provider row's non-secret options (``{"workspace_id": …}``), only the known ones."""
    raw = row.options if row is not None and isinstance(row.options, dict) else {}
    allowed = _PROVIDER_OPTIONS.get(row.provider_id, ()) if row is not None else ()
    return {k: v for k, v in raw.items() if k in allowed and isinstance(v, str) and v}


def _listed_models(row: UserProviderTable | None) -> list[str]:
    """The model ids a provider's key listed at its last check (none without a row)."""
    return [m for m in (row.models or []) if isinstance(m, str)] if row is not None else []


def _offered_count(provider_id: str, row: UserProviderTable | None,
                   catalog: dict[str, dict[str, Any]] | None) -> int:
    """How many chat models the pickers offer from this provider (every listed id without a catalogue)."""
    listed = _listed_models(row)
    if catalog is None:
        return len(listed)
    return len(model_availability.offered_rows(catalog, provider_id, listed, "chat"))


async def _catalog_for(db: AsyncSession, user_id: str, rows: Iterable[UserProviderTable]) -> dict[str, dict[str, Any]] | None:
    """The user's catalogue when some row lists models (to count the offered ones); None if unreadable."""
    if not any(row.models for row in rows):
        return {}
    try:
        return await model_availability.user_catalog(db, user_id)
    except HTTPException:
        return None


async def _out(db: AsyncSession, info: ProviderInfo, row: UserProviderTable | None, *, window: bool,
               metas: dict[str, user_secrets.UserSecretMeta] | None = None,
               server: UserModelServerTable | None = None,
               catalog: dict[str, dict[str, Any]] | None = None) -> ProviderOut:
    meta = (metas or {}).get(secret_purpose(info.id))
    if window and metas is None and row is not None and row.secret_id:
        found = await user_secrets.list_meta(db, user_id=row.user_id, purpose_prefix=f"llm_provider:{info.id}:")
        meta = next((m for m in found if m.purpose == secret_purpose(info.id)), None)
    return ProviderOut(
        id=info.id,
        name=info.name,
        kind=info.kind,  # type: ignore[arg-type]
        needsKey=info.needs_key,
        state=provider_state(row),  # type: ignore[arg-type]
        brokenReason=row.broken_reason if row is not None and row.validation == "failed_auth" else None,
        validatedAt=row.validated_at if row is not None else None,
        lastCheckedAt=row.last_checked_at if row is not None else None,
        modelCount=_offered_count(info.id, row, catalog),
        workspaceId=row_options(row).get("workspace_id"),
        keyHint=meta.hint if window and meta is not None else None,
        createdAt=(row.created_at if window and row is not None else None),
        baseUrl=server.base_url if server is not None else None,
        baseUrlHost=url_host(server.base_url) if server is not None else None,
        serverModels=_server_models_out(server) if server is not None else None,
    )


async def list_providers(db: AsyncSession, user_id: str, session_id: str) -> ProvidersResponse:
    """Every offered provider with the user's state; the hint and dates only inside the window."""
    window = await has_secrets_window(session_id)
    rows = await _rows(db, user_id)
    infos, servers = await _user_offering(db, user_id)
    metas: dict[str, user_secrets.UserSecretMeta] = {}
    if window:
        metas = {m.purpose: m for m in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix="llm_provider:")}
    catalog = await _catalog_for(db, user_id, rows.values())
    return ProvidersResponse(
        providers=[
            await _out(db, info, rows.get(info.id), window=window, metas=metas, server=servers.get(info.id),
                       catalog=catalog)
            for info in infos
        ]
    )


async def provider_out(db: AsyncSession, user_id: str, provider_id: str, session_id: str) -> ProviderOut:
    """One provider object, as the list shows it (after a write)."""
    info = await require_offered(db, user_id, provider_id)
    window = await has_secrets_window(session_id)
    row = await provider_row(db, user_id, provider_id)
    return await _out(db, info, row, window=window, server=await _server_for(db, user_id, provider_id),
                      catalog=await _catalog_for(db, user_id, [row] if row is not None else []))


# ---------------------------------------------------------------------------
# The test call (through the agents service)
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class Validation:
    """What the agents service said about a key: ``ok``, ``auth``, ``refused`` or ``unreachable``.

    ``refused`` = the provider answered the request with an error of its own
    (400, 402, 404 …: a key not scoped to a workspace, no credit, a wrong
    URL) — like ``auth``, the key is not stored; only a timeout, a connection
    error or a 5xx is ``unreachable``.

    ``facts`` is filled for a custom server only: per listed model, its context
    window and where it came from (the server, or a models.dev match).
    """

    reason: str
    models: tuple[str, ...] = ()
    facts: dict[str, Any] = field(default_factory=dict)
    # The provider's own words when it refused (``auth`` / ``refused``): shown to the user as theirs.
    message: str | None = None


_VALIDATE_URL = f"{AGENTS_SERVICE_URL.rstrip('/')}/providers/{{provider_id}}/validate"
#: A provider's model list is bounded: anything beyond is not a chat model list.
_MAX_MODELS = 2000


class ProviderKeys(dict):
    """The keys a call needs (``{provider id: key}``), with its custom servers and provider options.

    The ``dict`` itself is the keys; ``endpoints`` is ``{provider id:
    {"base_url", "egress": true, "models"}}`` for the custom servers among
    them (:func:`model_servers.endpoint_wire`), ``options`` the non-secret
    provider settings. Held for the one request; :func:`credentials_header`
    turns it into the headers.
    """

    def __init__(self, keys: dict[str, str] | None = None, endpoints: dict[str, Any] | None = None,
                 options: dict[str, dict[str, str]] | None = None) -> None:
        super().__init__(keys or {})
        self.endpoints: dict[str, Any] = dict(endpoints or {})
        # Non-secret provider settings: ``{"anthropic": {"workspace_id": …}}``.
        self.options: dict[str, dict[str, str]] = {k: dict(v) for k, v in (options or {}).items() if v}

    def __repr__(self) -> str:  # never a key or a URL
        return f"ProviderKeys(providers={sorted(self)})"

    __str__ = __repr__


def credentials_header(credentials: dict[str, str]) -> dict[str, str]:
    """The headers that carry a call's keys to the agents service.

    ``X-Provider-Credentials`` is ``{provider_id: key}`` as JSON; when the call
    needs custom servers (:class:`ProviderKeys` with ``endpoints``),
    ``X-Provider-Endpoints`` carries their base URLs and model facts; with
    ``options`` (Anthropic's workspace id), ``X-Provider-Options`` carries them.
    """
    headers = {CREDENTIALS_HEADER: json.dumps(dict(credentials), separators=(",", ":"))}
    endpoints = getattr(credentials, "endpoints", None)
    if endpoints:
        headers[ENDPOINTS_HEADER] = json.dumps(endpoints, separators=(",", ":"))
    options = getattr(credentials, "options", None)
    if options:
        headers[OPTIONS_HEADER] = json.dumps(options, separators=(",", ":"))
    size = sum(len(value) for value in headers.values())
    if size > _HEADER_WARN_BYTES:
        logger.warning("provider_headers_large", "The provider headers are close to the agents header limit",
                       size=size, providers=len(credentials), endpoints=len(endpoints or {}))
    return headers


async def _validate_with_agents(provider_id: str, key: str, endpoint: dict[str, Any] | None = None,
                                options: dict[str, str] | None = None) -> Validation:
    """``POST /providers/{id}/validate`` with the key in the header. Never raises: any
    failure of the agents service itself is ``unreachable`` (the key stays ``configured``).

    ``endpoint`` is a custom server's wire definition (its base URL, no
    models): it travels in ``X-Provider-Endpoints`` next to the key.
    """
    headers = internal_service_headers(get_context().get("request_id"))
    headers.update(credentials_header(
        ProviderKeys({provider_id: key}, {provider_id: endpoint} if endpoint is not None else None,
                     {provider_id: options} if options else None)
    ))
    url = _VALIDATE_URL.format(provider_id=provider_id)
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(settings.providers.validate_timeout_seconds), verify=get_httpx_verify()
        ) as client:
            response = await client.post(url, headers=headers)
    except httpx.HTTPError as exc:
        logger.warning("provider_validate_unreachable", "The agents service could not test a provider key",
                       provider=provider_id, error_type=type(exc).__name__)
        return Validation("unreachable")
    if response.status_code >= 400:
        logger.warning("provider_validate_failed", "The agents service refused to test a provider key",
                       provider=provider_id, status_code=response.status_code)
        return Validation("unreachable")
    try:
        body = response.json()
    except ValueError:
        return Validation("unreachable")
    if not isinstance(body, dict):
        return Validation("unreachable")
    reason = body.get("reason")
    if body.get("valid") is True or reason == "ok":
        raw = body.get("models")
        models = tuple(dict.fromkeys(
            m for m in (raw if isinstance(raw, list) else [])[:_MAX_MODELS] if isinstance(m, str) and 0 < len(m) <= 200
        ))
        facts = body.get("facts") if endpoint is not None and isinstance(body.get("facts"), dict) else {}
        return Validation("ok", models, facts)
    if reason in ("auth", "refused"):
        return Validation(reason, message=_provider_message(body.get("message")))
    return Validation("unreachable")


def _provider_message(raw: Any) -> str | None:
    """The provider's own error text as the agents service passed it: plain, one line, ≤ 300 characters."""
    if not isinstance(raw, str):
        return None
    text = " ".join("".join(ch if ch.isprintable() else " " for ch in raw).split())
    return text[:300] or None


def _apply_pass(row: UserProviderTable, result: Validation, now: datetime,
                server: UserModelServerTable | None = None) -> None:
    """A passed test: the row is ``passed`` with the listed models; a custom server keeps their facts."""
    if server is not None:
        # A custom server lists at most MAX_SERVER_MODELS; their facts land on its own row.
        result = Validation(result.reason, result.models[:model_servers.MAX_SERVER_MODELS], result.facts)
        server.models = model_servers.merge_tested_models(server.models, result.models, result.facts)
        server.updated_at = now
    row.validation = "passed"
    row.validated_at = now
    row.last_checked_at = now
    row.broken_at = None
    row.broken_reason = None
    row.models = list(result.models)
    row.models_fetched_at = now
    row.updated_at = now


def _probe(server: UserModelServerTable | None) -> dict[str, Any] | None:
    """A custom server's definition for a test call: its base URL, no models."""
    return model_servers.endpoint_wire(server, models=()) if server is not None else None


def _broken_reason(reason: str) -> str:
    """A known coarse reason (``BROKEN_REASONS``); anything else is recorded as ``provider_401``."""
    return reason if reason in BROKEN_REASONS else "provider_401"


def _apply_rejection(row: UserProviderTable, result: Validation, now: datetime, *, user_id: str,
                     source: str) -> None:
    """A stored key the provider refused at a test (``auth`` / ``refused``): the row turns ``broken``."""
    reason = "provider_401" if result.reason == "auth" else "provider_refused"
    row.validation = "failed_auth"
    row.broken_at = now
    row.broken_reason = _broken_reason(reason)
    row.last_checked_at = now
    row.updated_at = now
    logger.warning("provider_broken", "A provider rejected a stored key", provider=row.provider_id,
                   reason=reason, source=source, user_ref=hash_identifier(user_id))


def reset_to_untested(row: UserProviderTable, now: datetime) -> None:
    """Back to ``configured`` (a key saved but not tested, or a server moved): off, no models, nothing broken.

    An untested key is never on (the table's CHECK says so too).
    """
    row.validation = "unchecked"
    row.enabled = False
    row.validated_at = None
    row.broken_at = None
    row.broken_reason = None
    row.models = None
    row.models_fetched_at = None
    row.updated_at = now


# ---------------------------------------------------------------------------
# Lifecycle writes
# ---------------------------------------------------------------------------
async def save_key(db: AsyncSession, user_id: str, provider_id: str, api_key: str, session_id: str,
                   *, workspace_id: str | None = None) -> ProviderOut:
    """Seal the key, test it at once, keep it only when the provider accepted it — and turn it on.

    One transaction: the sealed secret and the row are written, the test runs,
    and a rejection rolls both back — a rejected key is never stored, and a key
    it was replacing stays exactly as it was. A provider that **refuses** the
    request (401/403, or its own error such as Anthropic's "not scoped to a
    workspace") is a rejection too, and its own words come back as
    ``providerMessage``. A provider that cannot be reached (timeout, 5xx)
    leaves the key saved but ``configured`` and off (an untested key is never
    on); a pass makes it ``active`` at once — one step, the user may turn it
    off later. ``workspace_id`` (Anthropic only) is stored on the row as a
    non-secret option, sent with the test and every later call.
    """
    info = await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    key = api_key.strip()
    if info.needs_key and not key:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "provider_key_empty", "message": "Paste the key first."})
    if workspace_id and "workspace_id" not in _PROVIDER_OPTIONS.get(provider_id, ()):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_OPTION_UNSUPPORTED,
                                    "message": f"{info.name} takes no workspace id."})
    options = {"workspace_id": workspace_id} if workspace_id else None
    now = _utcnow()
    try:
        meta = await user_secrets.put(db, user_id=user_id, purpose=secret_purpose(provider_id), value=key) if key else None
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        row = UserProviderTable(user_id=user_id, provider_id=provider_id, enabled=False, validation="unchecked",
                                created_at=now, updated_at=now)
        db.add(row)
    row.secret_id = meta.id if meta is not None else None
    row.options = options
    if server is not None and key:
        server.needs_key = True
    await db.flush()

    result = await _validate_with_agents(provider_id, key, _probe(server), options)
    if result.reason in ("auth", "refused"):
        await db.rollback()
        logger.info("provider_key_rejected", "A provider rejected a key; nothing was stored",
                    provider=provider_id, reason=result.reason, user_ref=hash_identifier(user_id))
        message = (f"{info.name} rejected this key. Check it and try again." if key
                   else f"{info.name} asks for an API key. Add one and try again.")
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": CODE_REJECTED, "message": message, "providerMessage": result.message})
    if result.reason == "ok":
        _apply_pass(row, result, now, server)
        # One step: a key that passed its test is on (the user can turn it off).
        row.enabled = True
        row.disabled_at = None
    else:
        # Saved but not tested: never on until a test passes.
        reset_to_untested(row, now)
        row.last_checked_at = now
    await db.commit()
    logger.info("provider_key_saved", "A provider key was saved and tested", provider=provider_id,
                outcome=result.reason, state=provider_state(row), user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def retest_provider(db: AsyncSession, user_id: str, provider_id: str, session_id: str) -> ProviderOut:
    """Run the test call again with the stored key; update the state and the model list."""
    info = await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                            detail={"code": "provider_not_configured", "message": "Set this provider up first."})
    key = ""
    if info.needs_key or row.secret_id:
        try:
            key = await user_secrets.read_for_call(
                db, user_id=user_id, purpose=secret_purpose(provider_id), reason="validate"
            ) or ""
        except user_secrets.UserSecretsError as exc:
            raise exc.to_http() from exc
        if info.needs_key and not key:
            raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                                detail={"code": CODE_MISSING, "message": "No key is saved for this provider."})
    result = await _validate_with_agents(provider_id, key, _probe(server), row_options(row))
    now = _utcnow()
    if result.reason == "ok":
        _apply_pass(row, result, now, server)
    elif result.reason in ("auth", "refused"):
        _apply_rejection(row, result, now, user_id=user_id, source="test")
    else:
        row.last_checked_at = now
        row.updated_at = now
    await db.commit()
    logger.info("provider_tested", "A provider key was tested", provider=provider_id, outcome=result.reason,
                user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def set_enabled(db: AsyncSession, user_id: str, provider_id: str, enabled: bool, session_id: str) -> ProviderOut:
    """Turn a provider on (needs a passed test) or off (always, at once)."""
    await require_offered(db, user_id, provider_id)
    row = await provider_row(db, user_id, provider_id)
    if row is None:
        if not enabled:
            return await provider_out(db, user_id, provider_id, session_id)
        raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                            detail={"code": CODE_NOT_VALIDATED, "message": "Test the key before turning it on."})
    now = _utcnow()
    if enabled:
        if row.validation != "passed":
            raise HTTPException(status_code=status.HTTP_409_CONFLICT,
                                detail={"code": CODE_NOT_VALIDATED, "message": "Test the key before turning it on."})
        row.enabled = True
        row.disabled_at = None
    else:
        row.enabled = False
        row.disabled_at = now
    row.updated_at = now
    await db.commit()
    logger.info("provider_toggled", "A provider was turned on" if enabled else "A provider was turned off",
                provider=provider_id, enabled=enabled, user_ref=hash_identifier(user_id))
    return await provider_out(db, user_id, provider_id, session_id)


async def remove_provider(db: AsyncSession, user_id: str, provider_id: str) -> None:
    """Delete the key and the row: the provider is ``not_configured`` and unused at once.

    A custom server has no ``not_configured``: removing it deletes the server too.
    """
    await require_offered(db, user_id, provider_id)
    server = await _server_for(db, user_id, provider_id)
    if server is not None:
        await db.delete(server)
    try:
        await user_secrets.remove(db, user_id=user_id, purpose=secret_purpose(provider_id))
    except user_secrets.UserSecretsError as exc:
        raise exc.to_http() from exc
    await db.execute(
        delete(UserProviderTable).where(
            UserProviderTable.user_id == user_id, UserProviderTable.provider_id == provider_id
        )
    )
    await db.commit()
    logger.info("provider_removed", "A provider and its key were removed", provider=provider_id,
                user_ref=hash_identifier(user_id))


async def mark_broken(user_id: str, provider_id: str, *, reason: str = "provider_401", source: str = "call") -> bool:
    """A provider refused the user's key during a call: mark it ``broken`` (own session).

    Only a ``passed`` row moves (an untested one stays as it is); ``enabled``
    is kept, so a replaced key returns to ``active`` if it was on. Never
    raises: a failure to record it costs the banner, not the caller's answer.
    """
    if not is_known_provider_id(provider_id):
        return False
    now = _utcnow()
    try:
        async with SessionLocal() as db:
            result = await db.execute(
                update(UserProviderTable)
                .where(
                    UserProviderTable.user_id == user_id,
                    UserProviderTable.provider_id == provider_id,
                    UserProviderTable.validation == "passed",
                )
                .values(validation="failed_auth", broken_at=now, last_checked_at=now, updated_at=now,
                        broken_reason=_broken_reason(reason))
            )
            await db.commit()
    except SQLAlchemyError as exc:
        logger.warning("provider_broken_not_recorded", "Could not mark a provider broken",
                       provider=provider_id, error_type=type(exc).__name__)
        return False
    if result.rowcount:
        logger.warning("provider_broken", "A provider rejected the user's key", provider=provider_id,
                       reason=reason, source=source, user_ref=hash_identifier(user_id))
    return bool(result.rowcount)


async def broken_from_response(user_id: str, response: httpx.Response, *, source: str) -> Optional[str]:
    """If an agents response is ``401 provider_key_invalid``, mark that provider broken; its id."""
    if response.status_code != status.HTTP_401_UNAUTHORIZED:
        return None
    try:
        detail = (response.json() or {}).get("detail")
    except ValueError:
        return None
    if isinstance(detail, dict) and detail.get("code") == CODE_INVALID and isinstance(detail.get("provider"), str):
        await mark_broken(user_id, detail["provider"], source=source)
        return detail["provider"]
    return None


async def raise_if_key_rejected(user_id: str, response: httpx.Response, *, source: str) -> None:
    """For a route: an agents ``401 provider_key_invalid`` marks the provider broken and is its ``409``."""
    broken = await broken_from_response(user_id, response, source=source)
    if broken:
        raise ProviderAccessError(CODE_INVALID, [broken]).to_http()


def block_code(exc: Exception) -> str | None:
    """The provider code (``PROVIDER_BLOCK_CODES``) of a start refused for a provider, else None.

    Lets the headless starters (scheduled fires, queued sends, task wake-ups)
    tell "a provider is off" — never fixed by waiting — from a busy conversation.
    """
    detail = getattr(exc, "detail", None)
    code = detail.get("code") if isinstance(detail, dict) else None
    return code if code in PROVIDER_BLOCK_CODES else None


# ---------------------------------------------------------------------------
# Blocking and delivery
# ---------------------------------------------------------------------------
def _name(provider_id: str, names: dict[str, str] | None) -> str:
    if names and provider_id in names:
        return names[provider_id]
    info = provider_info(provider_id)
    if info is not None:
        return info.name
    return "Your custom server" if model_servers.is_custom_provider_id(provider_id) else provider_id


def _names(provider_ids: Iterable[str], names: dict[str, str] | None = None) -> str:
    found = [_name(p, names) for p in provider_ids]
    return " and ".join(found) if len(found) <= 2 else ", ".join(found[:-1]) + f" and {found[-1]}"


class ProviderAccessError(Exception):
    """A call needs a provider that is not active: blocked before anything is sent (§3.4, §3.8).

    ``names`` gives the display names of the user's own custom servers (the
    platform's are known here); the message never shows a raw id.
    """

    def __init__(self, code: str, providers: Iterable[str] = (), *, agent_id: str | None = None,
                 names: dict[str, str] | None = None) -> None:
        self.code = code
        self.providers = sorted(set(providers), key=provider_order)
        self.agent_id = agent_id
        self.names = dict(names or {})
        super().__init__(code)

    @property
    def status_code(self) -> int:
        return status.HTTP_428_PRECONDITION_REQUIRED if self.code == CODE_MISSING else status.HTTP_409_CONFLICT

    @property
    def message(self) -> str:
        if self.code == CODE_MISSING:
            return "Set up a model provider in Settings → Providers to use this."
        names = _names(self.providers, self.names)
        if self.code == CODE_INVALID:
            return f"{names} rejected your key. Replace it in Settings → Providers or pick another model."
        verb = "is" if len(self.providers) == 1 else "are"
        return f"{names} {verb} off. Turn it on or pick another model."

    def detail(self) -> dict[str, Any]:
        """The contract's ``detail`` object (plus a readable ``message``)."""
        if self.code == CODE_MISSING:
            return {"code": CODE_MISSING, "message": self.message}
        return {"code": self.code, "providers": self.providers, "agentId": self.agent_id, "message": self.message}

    def to_http(self, *, agent_id: str | None = None) -> HTTPException:
        if agent_id is not None:
            self.agent_id = agent_id
        return HTTPException(status_code=self.status_code, detail=self.detail())


def check_states(needed: Iterable[str], states: dict[str, str], names: dict[str, str] | None = None) -> None:
    """Raise :class:`ProviderAccessError` unless every needed provider is ``active``.

    A broken one wins (``provider_key_invalid``: the user must replace a key);
    then nothing set up to use (``428 provider_key_missing``: no provider is
    active and none of the needed ones is even configured — §3.8's "nothing is
    configured"); then the ones that are off (``provider_inactive``: "OpenAI
    is off", which names what to turn on). An unknown provider counts as off.
    """
    needed = list(dict.fromkeys(p for p in needed if p))
    broken = [p for p in needed if states.get(p) == "broken"]
    if broken:
        raise ProviderAccessError(CODE_INVALID, broken, names=names)
    nothing_active = not any(state == "active" for state in states.values())
    if nothing_active and all(states.get(p, "not_configured") == "not_configured" for p in needed):
        raise ProviderAccessError(CODE_MISSING)
    inactive = [p for p in needed if states.get(p) != "active"]
    if inactive:
        raise ProviderAccessError(CODE_INACTIVE, inactive, names=names)


async def require_active(db: AsyncSession, user_id: str, needed: Iterable[str]) -> None:
    """The check alone, on the caller's session (save-free paths: workflow start)."""
    check_states(needed, await provider_states(db, user_id), await provider_names(db, user_id))


async def _open_keys(db: AsyncSession, user_id: str, provider_ids: list[str], *, run_id: str | None,
                     infos: dict[str, ProviderInfo]) -> dict[str, str]:
    """Open the stored key of each provider for one model call (``infos``: the user's offering by id)."""
    keys: dict[str, str] = {}
    for provider_id in provider_ids:
        info = infos.get(provider_id)
        value = await user_secrets.read_for_call(
            db, user_id=user_id, purpose=secret_purpose(provider_id), reason="model_call", run_id=run_id
        )
        if value is None and (info is None or info.needs_key):
            # Active row, key gone (removed in between): treat as off, never as keyless.
            raise ProviderAccessError(CODE_INACTIVE, [provider_id], names={info.id: info.name} if info else None)
        keys[provider_id] = value or ""
    return keys


def _models_for(provider_id: str, specs: Iterable[str | None] | None) -> list[str] | None:
    """The model ids of ``provider_id`` among ``specs`` (None: every offered model of the server)."""
    if specs is None:
        return None
    return [model_of_spec(spec) for spec in specs if spec and provider_of_spec(spec) == provider_id]


def _endpoints(servers: dict[str, UserModelServerTable], provider_ids: Iterable[str],
               specs: Iterable[str | None] | None) -> dict[str, Any]:
    """The wire definitions of the custom servers among ``provider_ids``, from the owner's own rows."""
    specs = list(specs) if specs is not None else None
    return {
        pid: model_servers.endpoint_wire(servers[pid], _models_for(pid, specs))
        for pid in provider_ids if pid in servers
    }


def _options(rows: dict[str, UserProviderTable], provider_ids: Iterable[str]) -> dict[str, dict[str, str]]:
    """The non-secret options of the providers among ``provider_ids`` that have any."""
    return {pid: options for pid in provider_ids if (options := row_options(rows.get(pid)))}


async def credentials_for(
    user_id: str, provider_ids: Iterable[str], *, run_id: str | None = None, kind: str = "run",
    specs: Iterable[str | None] | None = None,
) -> ProviderKeys:
    """The keys of exactly the providers a call needs, each checked ``active`` first.

    Opens its own short session (the run worker holds none between legs).
    Raises :class:`ProviderAccessError` when one is not active, and
    ``HTTPException(503 secrets_unavailable)`` when the store cannot open a key
    — never a cached or shared key. A custom server among them comes with its
    definition (``ProviderKeys.endpoints``), read from the **owner's** row now;
    ``specs`` (the models the call runs) limits the model facts sent, so the
    header stays small. Keep the result for the one request.
    """
    needed = list(dict.fromkeys(p for p in provider_ids if p))
    async with SessionLocal() as db:
        infos_list, servers = await _user_offering(db, user_id)
        infos = {info.id: info for info in infos_list}
        rows = await _rows(db, user_id)
        states = {pid: provider_state(rows.get(pid)) for pid in infos}
        check_states(needed, states, {pid: info.name for pid, info in infos.items()})
        try:
            keys = await _open_keys(db, user_id, needed, run_id=run_id, infos=infos)
        except user_secrets.UserSecretsError as exc:
            raise exc.to_http() from exc
        endpoints = _endpoints(servers, needed, specs)
        options = _options(rows, needed)
    logger.info("provider_credentials_opened", "Opened provider keys for a model call", kind=kind,
                providers=needed, run_ref=hash_identifier(run_id) if run_id else None,
                user_ref=hash_identifier(user_id))
    return ProviderKeys(keys, endpoints, options)


async def provider_headers(user_id: str, provider_ids: Iterable[str], *, kind: str, run_id: str | None = None,
                           specs: Iterable[str | None] | None = None) -> dict[str, str]:
    """:func:`credentials_for` as the request headers (:func:`credentials_header`) of one call.

    Raises like :func:`credentials_for`; for the background callers (a run or
    workflow leg) that turn a refusal into a failed run.
    """
    return credentials_header(await credentials_for(user_id, provider_ids, run_id=run_id, kind=kind, specs=specs))


async def required_headers(user_id: str, provider_ids: Iterable[str], *, kind: str,
                           run_id: str | None = None, specs: Iterable[str | None] | None = None) -> dict[str, str]:
    """:func:`provider_headers` for a route that cannot run without these providers.

    Dictation, read-aloud and realtime voice (OpenAI only, §3.6), manual
    compaction: a provider that is not active is the route's ``409`` / ``428``.
    """
    try:
        return await provider_headers(user_id, provider_ids, kind=kind, run_id=run_id, specs=specs)
    except ProviderAccessError as exc:
        raise exc.to_http() from exc


async def side_call_credentials(user_id: str, spec: str | None, *, kind: str) -> ProviderKeys | None:
    """The key of ``spec``'s provider for a side call (title, suggestions), or ``None`` to skip it.

    A side call runs on the conversation agent's own main model (plan 47
    §3.6), so it needs that one provider and nothing else. It is skipped,
    never failed and never moved to another provider, when there is no main
    model, its provider is not active, or its key cannot be opened. A custom
    server comes with its definition, like a run's.
    """
    provider_id = provider_of_spec(spec)
    if provider_id is None:
        return None
    try:
        return await credentials_for(user_id, [provider_id], kind=kind, specs=[spec])
    except ProviderAccessError as exc:
        logger.info("provider_side_call_skipped", "A side call was skipped: its model's provider is not active",
                    kind=kind, code=exc.code, providers=exc.providers, user_ref=hash_identifier(user_id))
    except HTTPException as exc:  # secrets_unavailable: the store could not open the key
        logger.warning("provider_side_call_key_unavailable", "Could not open the key for a side call",
                       kind=kind, status_code=exc.status_code, user_ref=hash_identifier(user_id))
    except SQLAlchemyError as exc:
        logger.warning("provider_side_call_credentials_failed", "Could not read the user's providers for a side call",
                       kind=kind, error_type=type(exc).__name__)
    return None


async def all_active_credentials(user_id: str, *, run_id: str | None, needed: Iterable[str] | None = None) -> ProviderKeys:
    """The active keys of the providers in ``needed`` (all active when None), skipping the rest.

    For plan 46's internal credentials endpoint (a live async task or workflow
    run): only active providers, never an error for one that is off — the
    task's own call then fails the way a run's would. Custom servers come with
    their definitions (every offered model: the answer is a body, not a header).
    """
    wanted_ids = None if needed is None else set(needed)
    async with SessionLocal() as db:
        infos_list, servers = await _user_offering(db, user_id)
        infos = {info.id: info for info in infos_list}
        rows = await _rows(db, user_id)
        wanted = [
            pid for pid in infos
            if provider_state(rows.get(pid)) == "active" and (wanted_ids is None or pid in wanted_ids)
        ]
        keys: dict[str, str] = {}
        for provider_id in wanted:
            try:
                keys.update(await _open_keys(db, user_id, [provider_id], run_id=run_id, infos=infos))
            except ProviderAccessError:
                continue
            except user_secrets.UserSecretsError as exc:
                raise exc.to_http() from exc
        endpoints = _endpoints(servers, list(keys), None)
        options = _options(rows, keys)
    return ProviderKeys(keys, endpoints, options)


# ---------------------------------------------------------------------------
# The daily check of active providers
# ---------------------------------------------------------------------------
async def check_due_providers_once() -> int:
    """Re-test one batch of active providers not checked within the interval; returns how many.

    A pass refreshes the model list; a rejection marks the provider ``broken``;
    an unreachable provider is only stamped (checked again next interval). Each
    row is tested with no transaction open, then written in its own.
    """
    cutoff = _utcnow() - timedelta(hours=settings.providers.check_interval_hours)
    async with SessionLocal() as db:
        due = (
            await db.execute(
                select(UserProviderTable.id, UserProviderTable.user_id, UserProviderTable.provider_id)
                .where(
                    UserProviderTable.enabled.is_(True),
                    UserProviderTable.validation == "passed",
                    or_(UserProviderTable.last_checked_at.is_(None), UserProviderTable.last_checked_at < cutoff),
                )
                .order_by(UserProviderTable.last_checked_at.asc().nullsfirst(), UserProviderTable.id)
                .limit(settings.providers.check_batch_size)
            )
        ).all()
    checked = 0
    for row_id, user_id, provider_id in due:
        try:
            async with SessionLocal() as db:
                info = await user_provider_info(db, user_id, provider_id)
                server = await _server_for(db, user_id, provider_id)
                probe = _probe(server)
                options = row_options(await provider_row(db, user_id, provider_id))
                key = await user_secrets.read_for_call(
                    db, user_id=user_id, purpose=secret_purpose(provider_id), reason="validate"
                ) or ""
        except user_secrets.UserSecretsError as exc:
            logger.warning("provider_check_key_unavailable", "Could not open a provider key for the daily check",
                           provider=provider_id, error_type=type(exc).__name__)
            continue
        if info is None or (info.needs_key and not key):
            result = Validation("unreachable")
        else:
            result = await _validate_with_agents(provider_id, key, probe, options)
        del key
        now = _utcnow()
        async with SessionLocal() as db:
            row = await db.get(UserProviderTable, row_id)
            if row is None or row.validation != "passed":
                continue
            if result.reason == "ok":
                _apply_pass(row, result, now, await _server_for(db, user_id, provider_id))
            elif result.reason in ("auth", "refused"):
                _apply_rejection(row, result, now, user_id=user_id, source="daily_check")
            else:
                row.last_checked_at = now
            await db.commit()
        checked += 1
    if checked:
        logger.info("provider_daily_check", "Checked active providers", checked=checked)
    return checked


async def run_provider_daily_check(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan): the daily re-test of every active provider.

    Wakes every ``PROVIDER_CHECK_LOOP_SECONDS``; a full batch looks again at
    once. Errors are logged and the loop lives on — a dead loop would leave
    revoked keys looking active until a run trips on them.
    """
    while not stop_event.is_set():
        checked = 0
        try:
            checked = await check_due_providers_once()
        except SQLAlchemyError as exc:
            logger.warning("provider_daily_check_failed", "The provider check could not reach the database",
                           error_type=type(exc).__name__)
        except Exception:
            # The loop's last guard (like the MCP sweep's): a dead loop would leave
            # revoked keys looking active, far worse than one logged failure.
            logger.error("provider_daily_check_unexpected_error", "Unexpected error in the provider check",
                         exc_info=True)
        if checked >= settings.providers.check_batch_size:
            continue
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=settings.providers.check_loop_seconds)
        except asyncio.TimeoutError:
            pass


# ---------------------------------------------------------------------------
# Data export (plan 27) and the account purge (plan 32)
# ---------------------------------------------------------------------------
#: Exported columns, named one by one: never the secret, its id or anything else.
EXPORT_COLUMNS = (
    UserProviderTable.provider_id, UserProviderTable.enabled, UserProviderTable.validation,
    UserProviderTable.validated_at, UserProviderTable.last_checked_at, UserProviderTable.broken_at,
    UserProviderTable.disabled_at, UserProviderTable.broken_reason, UserProviderTable.models,
    UserProviderTable.models_fetched_at, UserProviderTable.embedding_model, UserProviderTable.options,
    UserProviderTable.created_at,
    UserProviderTable.updated_at,
)


@dataclass(frozen=True)
class _StateView:
    """The three columns :func:`provider_state` reads, from an exported row instead of an ORM row."""

    enabled: bool
    validation: str
    disabled_at: Optional[datetime]


def export_row(row: dict[str, Any]) -> dict[str, Any]:
    """One exported provider: its id, derived state, dates and model count."""
    models = row.pop("models", None) or []
    state = provider_state(_StateView(row["enabled"], row["validation"], row["disabled_at"]))  # type: ignore[arg-type]
    return {**row, "state": state, "model_count": len(models)}


#: A custom server's exported columns: never a key (it is not on this row).
EXPORT_SERVER_COLUMNS = (
    UserModelServerTable.id, UserModelServerTable.name, UserModelServerTable.base_url,
    UserModelServerTable.needs_key, UserModelServerTable.models, UserModelServerTable.created_at,
    UserModelServerTable.updated_at,
)


async def purge_user(db: AsyncSession, user_id: str) -> int:
    """Delete every provider row and custom server of the user (their keys go with ``user_secrets.purge_user``)."""
    result = await db.execute(delete(UserProviderTable).where(UserProviderTable.user_id == user_id))
    servers = await db.execute(delete(UserModelServerTable).where(UserModelServerTable.user_id == user_id))
    return (result.rowcount or 0) + (servers.rowcount or 0)


__all__ = [
    "BUILTIN_PROVIDERS",
    "CODE_INACTIVE",
    "CODE_INVALID",
    "CODE_MISSING",
    "CODE_NOT_VALIDATED",
    "CODE_REJECTED",
    "CREDENTIALS_HEADER",
    "ENDPOINTS_HEADER",
    "EXPORT_COLUMNS",
    "EXPORT_SERVER_COLUMNS",
    "OPTIONS_HEADER",
    "PROVIDER_BLOCK_CODES",
    "ProviderAccessError",
    "ProviderInfo",
    "ProviderKeys",
    "Validation",
    "active_provider_models",
    "all_active_credentials",
    "block_code",
    "broken_from_response",
    "check_due_providers_once",
    "check_states",
    "credentials_for",
    "credentials_header",
    "custom_catalog_rows",
    "export_row",
    "is_known_provider_id",
    "list_providers",
    "mark_broken",
    "model_of_spec",
    "offered_providers",
    "provider_headers",
    "provider_info",
    "provider_names",
    "provider_of_spec",
    "provider_order",
    "provider_out",
    "provider_row",
    "provider_state",
    "provider_states",
    "purge_user",
    "raise_if_key_rejected",
    "remove_provider",
    "require_active",
    "require_offered",
    "required_headers",
    "reset_to_untested",
    "retest_provider",
    "row_options",
    "run_provider_daily_check",
    "save_key",
    "secret_purpose",
    "set_enabled",
    "side_call_credentials",
    "user_offered_providers",
    "user_provider_info",
]
