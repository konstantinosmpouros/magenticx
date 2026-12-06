"""Where a run's MCP access bundle (plan 46 §4.6) and, for background work, its
provider keys (plan 47 §3.7) come from, and the rules for holding them.

* **Chat runs** (stream / resume legs): the bridge sends the bundle as
  ``mcp_access`` beside the run config. :func:`take_mcp_access` validates it
  and also removes any ``mcp_access`` a caller put inside ``config.context``,
  so the bundle can never reach the agent's context — which LangGraph
  checkpoints and Langfuse traces.
* **Background work** (async sub-agent tasks, workflow runs): the runner asks
  the bridge, over the internal hop (mTLS + the internal-caller header), with
  :func:`fetch_background_mcp_access`. The bridge answers only for a task or
  run that is live and owned by that user.

* **Provider keys of background work**: a task outlives the request that
  started it, so its runner asks the same endpoint for the owner's keys of
  their active providers (:func:`fetch_background_provider_credentials`).
  One answer serves both: ``{"mcp_access", "providers", "endpoints",
  "options"}`` — the bundle, the keys (``{"<id>": "<key>"}``), the custom
  servers among them and the per-provider options. Chat runs get the last
  three in the ``X-Provider-Credentials`` / ``-Endpoints`` / ``-Options``
  headers instead (``harness.models.credentials``).

Either way the bundle and the keys live in memory for the run only: never in
the run config, Redis, a task row, a log line or a trace. A bundle that is invalid is
refused without echoing its content (a Pydantic error would quote the input,
credentials included). No bundle means no MCP servers: the bundle is the
only source of them.
"""
from __future__ import annotations

from collections.abc import MutableMapping
from typing import Any

import httpx
from pydantic import ValidationError

from core.logging import get_logger
from core.security.internal_trust import internal_service_headers
from core.security.tls import get_httpx_client_cert, get_httpx_verify
from core.settings import settings
from harness.models.credentials import InvalidProviderCredentials, ProviderCredentials
from schema.mcp_access import CredentialsResponse, McpAccessBundle

logger = get_logger(__name__)

#: The key the bundle travels under.
MCP_ACCESS_FIELD = "mcp_access"


class McpAccessInvalid(ValueError):
    """The bundle failed validation. The message never quotes its content."""


def parse_mcp_access(raw: Any) -> McpAccessBundle | None:
    """The validated bundle, or ``None`` when there is none.

    Raises :class:`McpAccessInvalid` (with only the count of problems) when it
    is malformed.
    """
    if raw is None:
        return None
    try:
        return McpAccessBundle.model_validate(raw)
    except ValidationError as exc:
        raise McpAccessInvalid(f"Invalid MCP access bundle ({exc.error_count()} problems).") from None


def take_mcp_access(body_value: Any, config: Any) -> McpAccessBundle | None:
    """The run's bundle from its request, with any copy inside the context removed.

    ``body_value`` is the request's own ``mcp_access`` field — where the bundle
    belongs. A bundle a caller nested in ``config.context`` is taken out of it
    (mutating ``config``) before anything builds an agent from that config,
    and is used only when the body carries none.
    """
    nested: Any = None
    context = config.get("context") if isinstance(config, MutableMapping) else None
    if isinstance(context, MutableMapping) and MCP_ACCESS_FIELD in context:
        nested = context.pop(MCP_ACCESS_FIELD)
        logger.warning("mcp_access_in_context", "MCP access bundle sent inside the run context; moved out of it")
    return parse_mcp_access(body_value if body_value is not None else nested)


def _run_body(user_id: str, task_id: str | None, workflow_run_id: str | None) -> dict[str, str]:
    """The request body naming exactly one background run."""
    body: dict[str, str] = {"user_id": user_id}
    if task_id:
        body["task_id"] = task_id
    elif workflow_run_id:
        body["workflow_run_id"] = workflow_run_id
    else:
        raise ValueError("a background credentials fetch needs a task_id or a workflow_run_id")
    return body


async def _ask_bridge(body: dict[str, str], user_id: str) -> httpx.Response:
    """POST the bridge's internal credentials endpoint (mTLS + the internal-caller header, bounded)."""
    timeout = httpx.Timeout(settings.bridge.request_timeout_seconds, connect=settings.bridge.connect_timeout_seconds)
    async with httpx.AsyncClient(timeout=timeout, verify=get_httpx_verify(), cert=get_httpx_client_cert()) as client:
        return await client.post(
            settings.bridge.credentials_url, json=body, headers=internal_service_headers(user_id=user_id)
        )


async def fetch_background_mcp_access(
    *, user_id: str, task_id: str | None = None, workflow_run_id: str | None = None
) -> McpAccessBundle | None:
    """The owner's bundle for a live background task or workflow run, from the bridge.

    ``None`` when MCP is off here (no call is made), and when the bridge has
    none or refuses (the run then has no MCP tools, logged as
    ``mcp_credentials_unavailable``). Exactly one of ``task_id`` /
    ``workflow_run_id`` names the run.
    """
    if not settings.mcp.enabled:
        return None
    body = _run_body(user_id, task_id, workflow_run_id)
    try:
        response = await _ask_bridge(body, user_id)
        if response.status_code == httpx.codes.NOT_FOUND:
            logger.info("mcp_credentials_unavailable", "The bridge has no MCP access for this run",
                        reason="not_found", task_id=task_id, workflow_run_id=workflow_run_id)
            return None
        response.raise_for_status()
        parsed = CredentialsResponse.model_validate(response.json())
    except (httpx.HTTPError, ValueError) as exc:
        # ValueError covers bad JSON and a ValidationError (whose text is not logged).
        logger.warning("mcp_credentials_unavailable", "Could not fetch the run's MCP access; running without MCP tools",
                       reason="fetch_failed", exception_type=type(exc).__name__,
                       task_id=task_id, workflow_run_id=workflow_run_id)
        return None
    return parsed.mcp_access


async def fetch_background_provider_credentials(
    *, user_id: str, task_id: str | None = None, workflow_run_id: str | None = None
) -> ProviderCredentials:
    """The owner's provider keys for a live background task or workflow run, from the bridge.

    The bridge answers only for a live run of that user, and only with the
    keys of their ``active`` providers the run's tree needs, plus the custom
    servers among them (``endpoints``: base URL and model facts). Empty when it
    refuses or cannot be reached: the run's models then fail with
    ``provider_key_missing`` — never another key (logged as
    ``provider_credentials_unavailable``, without content).
    """
    body = _run_body(user_id, task_id, workflow_run_id)
    try:
        response = await _ask_bridge(body, user_id)
        if response.status_code == httpx.codes.NOT_FOUND:
            logger.info("provider_credentials_unavailable", "The bridge has no provider keys for this run",
                        reason="not_found", task_id=task_id, workflow_run_id=workflow_run_id)
            return ProviderCredentials()
        response.raise_for_status()
        payload = response.json()
        providers = payload.get("providers") if isinstance(payload, dict) else None
        # The owner's custom servers the run needs (plan 47 §3.12), same shape as X-Provider-Endpoints.
        endpoints = payload.get("endpoints") if isinstance(payload, dict) else None
        # Per-provider options (Anthropic's workspace id), same shape as X-Provider-Options.
        options = payload.get("options") if isinstance(payload, dict) else None
        return ProviderCredentials.from_mapping(providers or {}, endpoints, options)
    except (httpx.HTTPError, ValueError) as exc:
        # InvalidProviderCredentials is a ValueError whose message never quotes a key.
        logger.warning("provider_credentials_unavailable", "Could not fetch the run's provider keys",
                       reason="invalid" if isinstance(exc, InvalidProviderCredentials) else "fetch_failed",
                       exception_type=type(exc).__name__, task_id=task_id, workflow_run_id=workflow_run_id)
        return ProviderCredentials()


__all__ = [
    "MCP_ACCESS_FIELD",
    "McpAccessInvalid",
    "fetch_background_mcp_access",
    "fetch_background_provider_credentials",
    "parse_mcp_access",
    "take_mcp_access",
]
