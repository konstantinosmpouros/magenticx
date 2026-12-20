"""The test call of a provider key, through the agents service, and its result on the row.

``POST /providers/{id}/validate`` with the key in ``X-Provider-Credentials``;
the answer is ``ok``, ``auth``, ``refused`` or ``unreachable``
(:class:`Validation`). A pass stores the listed models (and a custom server's
facts on its own row); a rejection of a stored key marks the row ``broken``.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

import httpx

from core.database import UserModelServerTable, UserProviderTable
from core.http.peers import peer_client
from core.logging import get_context, get_logger, hash_identifier
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.account import model_servers
from engine.account.providers.access import BROKEN_REASONS
from engine.account.providers.delivery import ProviderKeys, credentials_header
from engine.agents.service_urls import AGENTS_SERVICE_URL

logger = get_logger(__name__)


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
        async with peer_client(httpx.Timeout(settings.providers.validate_timeout_seconds)) as client:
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

