"""Delivering a user's provider keys to one model call (plan 47 §3.7).

:func:`credentials_for` checks that every provider a call needs is
``active`` and only then has the store open those keys (reason
``model_call``, with the run id); the caller puts them in one header
(:func:`credentials_header`) and nowhere else. :func:`side_call_credentials`
is the side calls' variant: the conversation agent's main-model provider when
it is active, or nothing (the side call is then skipped, never failed).
"""
from __future__ import annotations

import json
from collections.abc import Iterable
from typing import Any

from fastapi import HTTPException
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import SessionLocal, UserModelServerTable, UserProviderTable
from core.logging import get_logger, hash_identifier
from engine.account import model_servers, user_secrets
from engine.account.providers.access import CODE_INACTIVE, ProviderAccessError, check_states
from engine.account.providers.offering import (
    ProviderInfo,
    _user_offering,
    model_of_spec,
    provider_of_spec,
    secret_purpose,
)
from engine.account.providers.records import _rows, provider_state, row_options

logger = get_logger(__name__)


#: The header every model-backed agents route reads the user's keys from.
CREDENTIALS_HEADER = "X-Provider-Credentials"
#: The header that carries the user's custom servers a call needs (base URL + model facts).
ENDPOINTS_HEADER = "X-Provider-Endpoints"
#: The header that carries non-secret provider settings (Anthropic's workspace id).
OPTIONS_HEADER = "X-Provider-Options"
#: Above this the two headers risk the agents service's 16 KiB header limit.
_HEADER_WARN_BYTES = 12 * 1024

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

    Dictation, read-aloud and voice mode (OpenAI only, §3.6), manual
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

