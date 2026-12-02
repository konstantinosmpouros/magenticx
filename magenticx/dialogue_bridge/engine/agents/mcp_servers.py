"""A user's MCP servers (plan 46 Part D, the Plugins page): list, add, edit, test, remove.

The bridge is the source of truth for everything per user: which servers
exist (``user_mcp_servers``), their settings, health and approved tool list,
and — in ``user_secrets`` — their credentials. The agents service only ever
sees one run's bundle (``engine.agents.mcp_access``).

* **The list** joins the user's rows with the catalogue
  (``mcp_catalogue_entries``). A built-in server's tools come from the agents
  service (``GET /mcp/servers``, which alone holds its key); every other
  server's tools come from its stored snapshot. A secret's hint, dates and use
  count are added only inside the fresh-sign-in window.
* **Adding** a custom server takes the Claude API's MCP connector fields:
  ``name``, ``url``, an optional ``authorization_token`` and, under Advanced,
  one custom header. The URL passes the URL rules, the server is tested
  through the egress proxy, and its tools are snapshotted; a server that
  answers "sign-in required" with OAuth metadata is saved as "Connect
  needed". At most ``MCP_MAX_SERVERS_PER_USER`` servers, names unique.
* **Secrets are write-only** and change only inside the fresh-sign-in window
  (``403 step_up_required`` otherwise): adding, replacing or clearing a key,
  and removing a server that holds one. Switching a server on or off, Trusted
  and accepting a tool change never need it.
* **Removing** revokes OAuth tokens at the provider (best effort), deletes the
  server's secrets and its per-agent tool choices (kept only for the built-in
  server, so they return when it is added back).
* **An agent's tool rows and a run's tool config** keep plan 39's rule for the
  built-in server: an undeclared tool of a server the user has not added (or
  switched off) is hidden, and its keys leave ``tool_config.enabled``; an
  agent-declared server always loads (Q6).
"""
from __future__ import annotations

from typing import Any

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import delete, func
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext
from core.database import McpCatalogueEntryTable, UserAgentToolPrefTable, UserMcpServerTable
from core.error_handling import upstream_error_handler
from core.logging import get_context, get_logger, hash_identifier
from core.security.internal_trust import internal_service_headers
from core.security.mcp_egress import McpEgressUnavailable
from core.security.tls import get_httpx_client_cert, get_httpx_verify
from core.settings import settings
from engine.account import user_secrets
from engine.account.step_up import STEP_UP_REQUIRED, has_secrets_window
from engine.agents import mcp_oauth
from engine.agents import mcp_registry as registry
from engine.agents.mcp_access import CredentialsMissing, server_headers
from engine.agents.mcp_probe import ProbeResult, probe_server
from engine.agents.mcp_url_guard import McpUrlError, check_url
from engine.agents.service_urls import AGENTS_SERVICE_URL
from schema.agents.mcp_servers import (
    McpAddBody,
    McpCatalog,
    McpCatalogueEntryOut,
    McpOAuthOut,
    McpPatchBody,
    McpPendingToolChange,
    McpSecretOut,
    McpServerOut,
    McpServersResponse,
    McpTestResult,
    McpToolOut,
)

logger = get_logger(__name__)

_OPERATION = "mcp_servers_fetch"


# ---------------------------------------------------------------------------
# Plan 39's filters (the built-in server's undeclared tools)
# ---------------------------------------------------------------------------
def server_of(tool_key: str) -> str | None:
    """The MCP server a tool key belongs to: the part before ``/``, or None for a
    builtin (a bare name)."""
    server, sep, _ = tool_key.partition("/")
    return server if sep and server else None


async def installed_server_ids(db: AsyncSession, user_id: str) -> set[str]:
    """The ids of the user's servers that are switched on."""
    return await registry.enabled_server_ids(db, user_id)


def filter_tool_rows(rows: list[dict[str, Any]], installed: set[str]) -> list[dict[str, Any]]:
    """An agent's tool rows as this user sees them, each with ``serverInstalled``.

    A builtin row (no server) is kept with ``None``. An MCP row of an enabled
    server is kept with ``True``. An MCP row of a server the user has not
    added (or switched off) is dropped unless the agent declares it (Q6), in
    which case it is kept with ``False``.
    """
    out: list[dict[str, Any]] = []
    for row in rows:
        server = server_of(str(row.get("key") or "")) if row.get("kind") != "builtin" else None
        if server is None:
            out.append({**row, "serverInstalled": None})
            continue
        is_installed = server in installed
        if not is_installed and not row.get("declared", True):
            continue
        out.append({**row, "serverInstalled": is_installed})
    return out


def filter_tool_config(tool_config: dict[str, Any], installed: set[str]) -> dict[str, Any]:
    """The run's tool config without the ``enabled`` keys of servers not added or switched off.

    ``disabled`` and ``approvals`` only ever narrow what runs, so they pass through.
    """
    enabled = [
        key for key in (tool_config.get("enabled") or [])
        if (server := server_of(str(key))) is None or server in installed
    ]
    return {**tool_config, "enabled": enabled}


# ---------------------------------------------------------------------------
# The built-in servers' live tools (agents service)
# ---------------------------------------------------------------------------
async def fetch_catalog() -> McpCatalog:
    """The built-in servers with their live tools, from the agents service, validated.

    Unreachable is a 503, an upstream HTTP error or a malformed body a 502.
    """
    upstream_headers = internal_service_headers(get_context().get("request_id"))
    url = f"{AGENTS_SERVICE_URL.rstrip('/')}/mcp/servers"
    try:
        async with httpx.AsyncClient(
            timeout=settings.http.agents_timeout, verify=get_httpx_verify(), cert=get_httpx_client_cert()
        ) as client:
            resp = await upstream_error_handler.run_with_retries(
                logger, lambda: client.get(url, headers=upstream_headers),
                upstream_service="agents", operation=_OPERATION,
            )
            resp.raise_for_status()
    except httpx.HTTPStatusError as exc:
        upstream_error_handler.raise_http_error(
            logger, exc, event="mcp_servers_fetch_failed",
            message="Agents service returned an HTTP error while listing MCP servers",
            public_detail="MCP servers could not be loaded. Please try again.",
            upstream_service="agents", operation=_OPERATION,
        )
    except httpx.RequestError as exc:
        upstream_error_handler.raise_request_error(
            logger, exc, event="mcp_servers_unreachable",
            message="Failed to reach agents service while listing MCP servers",
            public_detail="MCP servers are temporarily unavailable. Please try again shortly.",
            upstream_service="agents", operation=_OPERATION,
        )
    try:
        return McpCatalog.model_validate(resp.json())
    except (ValueError, ValidationError) as exc:
        upstream_error_handler.raise_invalid_response(
            logger, exc, event="mcp_servers_invalid_payload",
            message="Agents service returned an unexpected payload for MCP servers",
            public_detail="MCP servers returned an unexpected response.",
            upstream_service="agents", operation=_OPERATION,
        )


async def builtin_tools() -> dict[str, list[McpToolOut]]:
    """``server_id → tools`` of the built-in servers; empty when the agents service cannot say."""
    try:
        catalog = await fetch_catalog()
    except HTTPException as exc:
        if exc.status_code not in (status.HTTP_502_BAD_GATEWAY, status.HTTP_503_SERVICE_UNAVAILABLE):
            raise
        return {}
    return {
        server.id: [
            McpToolOut(name=tool.name, description=tool.description,
                       read_only=tool.category == "read", destructive=tool.category == "destructive")
            for tool in server.tools
        ]
        for server in catalog.servers
    }


# ---------------------------------------------------------------------------
# Views
# ---------------------------------------------------------------------------
def _secret_view(row: UserMcpServerTable, metas: dict[str, user_secrets.UserSecretMeta],
                 window: bool) -> McpSecretOut | None:
    """A key-holding server's secret state; hint, dates and uses only inside the window."""
    purposes: list[str] = []
    if row.auth_type == registry.AUTH_TOKEN:
        purposes.append(registry.var_purpose(row.server_id, registry.token_variable(row.server_id)))
    if row.auth_header:
        purposes.append(registry.var_purpose(row.server_id, registry.header_variable(row.server_id, row.auth_header)))
    if not purposes:
        return None
    found = [metas[p] for p in purposes if p in metas]
    if len(found) < len(purposes):
        return McpSecretOut(state="missing")
    if not window:
        return McpSecretOut(state="saved")
    first = found[0]
    last_used = max((m.last_used_at for m in found if m.last_used_at), default=None)
    return McpSecretOut(state="saved", hint=first.hint, created_at=registry.iso(first.created_at),
                        last_used_at=registry.iso(last_used), uses_today=sum(m.uses_today for m in found))


def _oauth_view(row: UserMcpServerTable, metas: dict[str, user_secrets.UserSecretMeta]) -> McpOAuthOut | None:
    if row.auth_type != registry.AUTH_OAUTH:
        return None
    if registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS) not in metas:
        return McpOAuthOut(state="connect_needed")
    if row.health == "auth_required":
        return McpOAuthOut(state="reconnect_needed")
    return McpOAuthOut(state="connected")


def server_view(
    row: UserMcpServerTable,
    entry: McpCatalogueEntryTable | None,
    metas: dict[str, user_secrets.UserSecretMeta],
    *,
    window: bool,
    builtin: dict[str, list[McpToolOut]],
) -> McpServerOut:
    """One server as the Plugins page shows it (contract §4 ``McpServer``)."""
    builtin_server = registry.is_builtin(row, entry)
    if builtin_server:
        tools = builtin.get(row.server_id, [])
    else:
        tools = [
            McpToolOut(name=t["name"], description=t.get("description") or "",
                       read_only=bool(t.get("read_only")), destructive=bool(t.get("destructive", True)))
            for t in registry.approved_tools(row)
        ]
    pending = registry.pending_change(row)
    name = row.display_name or (entry.display_name if entry is not None else row.server_id)
    return McpServerOut(
        id=row.server_id,
        kind="builtin" if builtin_server else row.kind,
        catalogue_id=row.catalogue_id,
        name=name,
        url=None if builtin_server else registry.server_url(row, entry),
        transport=None if builtin_server else registry.snapshot_of(row)["transport"],
        auth_type=row.auth_type,
        auth_header=row.auth_header,
        enabled=bool(row.enabled),
        trusted=True if builtin_server else bool(row.trusted),
        health="ok" if builtin_server else row.health,
        last_checked_at=registry.iso(row.last_checked_at),
        last_error_code=row.last_error_code,
        tools=tools,
        secret=_secret_view(row, metas, window),
        oauth=_oauth_view(row, metas),
        pending_tool_change=McpPendingToolChange(**pending) if pending else None,
    )


async def _metas(db: AsyncSession, user_id: str, server_id: str | None = None) -> dict[str, user_secrets.UserSecretMeta]:
    prefix = registry.secret_prefix(server_id) if server_id else f"{registry.SCOPE}:"
    return {meta.purpose: meta for meta in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=prefix)}


async def _view_one(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, window: bool) -> McpServerOut:
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    builtin = await builtin_tools() if registry.is_builtin(row, entry) else {}
    return server_view(row, entry, await _metas(db, user_id, row.server_id), window=window, builtin=builtin)


async def list_mcp_servers(db: AsyncSession, user_id: str, session_id: str) -> McpServersResponse:
    """The user's servers, the catalogue (each entry with ``added``), and the window flag."""
    window = await has_secrets_window(session_id)
    entries = await registry.catalogue(db)
    rows = await registry.user_rows(db, user_id)
    metas = await _metas(db, user_id)
    needs_builtin = any(registry.is_builtin(r, entries.get(r.catalogue_id or "")) for r in rows)
    builtin = await builtin_tools() if needs_builtin else {}
    added = {row.catalogue_id for row in rows if row.catalogue_id}
    return McpServersResponse(
        servers=[server_view(r, entries.get(r.catalogue_id or ""), metas, window=window, builtin=builtin)
                 for r in rows],
        catalogue=[
            McpCatalogueEntryOut(
                id=entry.id, kind=entry.kind, name=entry.display_name, description=entry.description or "",
                logo=entry.logo, url=entry.url, auth_type=entry.auth_type,
                tools_hint=[str(t) for t in (entry.tools_hint or [])][:20], added=entry.id in added,
            )
            for entry in entries.values()
        ],
        secrets_window=window,
    )


# ---------------------------------------------------------------------------
# Shared write steps
# ---------------------------------------------------------------------------
async def require_window(ctx: AuthContext) -> None:
    """403 ``step_up_required`` unless this session signed in again in the last 10 minutes."""
    if not await has_secrets_window(ctx.id):
        logger.info("step_up_required", "A secret action needs a fresh sign-in",
                    user_ref=hash_identifier(ctx.user_id))
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=dict(STEP_UP_REQUIRED))


def secrets_error(exc: user_secrets.UserSecretsError) -> HTTPException:
    return exc.to_http()


def mcp_unavailable() -> HTTPException:
    return registry.error(status.HTTP_503_SERVICE_UNAVAILABLE, "mcp_unavailable",
                          "MCP servers are turned off on this deployment.")


async def check_server_url(url: str) -> str:
    """The URL rules (with DNS), as the API's 422; the normalised URL."""
    try:
        return (await check_url(url)).url
    except McpUrlError as exc:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.code, exc.message) from exc


async def ensure_capacity(db: AsyncSession, user_id: str, adding: int = 1) -> None:
    if await registry.count_rows(db, user_id) + adding > settings.mcp.max_servers_per_user:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "too_many_servers",
                             f"You can add up to {settings.mcp.max_servers_per_user} MCP servers.")


async def ensure_name_free(db: AsyncSession, user_id: str, name: str, *, except_id: str | None = None) -> str:
    """The id a new name maps to; 409 ``name_taken`` when another server has the name or its id."""
    new_id = registry.remote_server_id(name)
    for row in await registry.user_rows(db, user_id):
        if row.server_id == except_id:
            continue
        if row.server_id == new_id or (row.display_name or row.server_id).strip().lower() == name.strip().lower():
            raise registry.error(status.HTTP_409_CONFLICT, "name_taken", "You already have a server with that name.")
    return new_id


async def put_variable(db: AsyncSession, user_id: str, server_id: str, variable: str, value: str) -> None:
    await user_secrets.put(db, user_id=user_id, purpose=registry.var_purpose(server_id, variable), value=value)


async def remove_variable(db: AsyncSession, user_id: str, server_id: str, variable: str) -> None:
    await user_secrets.remove(db, user_id=user_id, purpose=registry.var_purpose(server_id, variable))


def credential_headers(token: str | None, header: tuple[str, str] | None) -> dict[str, str]:
    """The headers a token and/or a custom header become on the wire."""
    headers: dict[str, str] = {}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if header:
        headers[header[0]] = header[1]
    return headers


async def probe_if_enabled(url: str, headers: dict[str, str]) -> ProbeResult | None:
    """A test when MCP is on here; None when it is off (the server is saved unchecked)."""
    if not settings.mcp.enabled:
        return None
    return await probe_server(url, headers)


async def holds_secret(db: AsyncSession, user_id: str, server_id: str) -> bool:
    return bool(await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=registry.secret_prefix(server_id)))


async def delete_server(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, builtin: bool) -> None:
    """Revoke, purge secrets and per-agent choices, delete the row (the caller commits)."""
    if row.auth_type == registry.AUTH_OAUTH:
        await mcp_oauth.revoke(db, user_id, row)
    await user_secrets.remove_prefix(db, user_id=user_id, purpose_prefix=registry.secret_prefix(row.server_id))
    if not builtin:
        prefix = f"{row.server_id}/"
        await db.execute(delete(UserAgentToolPrefTable).where(
            UserAgentToolPrefTable.user_id == user_id,
            func.substr(UserAgentToolPrefTable.tool_key, 1, len(prefix)) == prefix,
        ))
    await db.delete(row)


# ---------------------------------------------------------------------------
# Add
# ---------------------------------------------------------------------------
async def _add_catalogue(db: AsyncSession, user_id: str, catalogue_id: str) -> UserMcpServerTable:
    """Add a catalogue entry (idempotent: an entry already added is returned as it is)."""
    entries = await registry.catalogue(db)
    entry = entries.get(catalogue_id)
    if entry is None:
        raise registry.error(status.HTTP_404_NOT_FOUND, "not_found", "That server is not in the catalogue.")
    existing = await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": entry.id})
    if existing is not None:
        return existing
    await ensure_capacity(db, user_id)
    now = registry.utcnow()
    row = UserMcpServerTable(
        user_id=user_id, server_id=entry.id, kind=registry.KIND_CATALOGUE, catalogue_id=entry.id,
        display_name=entry.display_name, url=None, auth_type=entry.auth_type, auth_header=None,
        enabled=True, trusted=False, health="ok" if entry.kind == registry.ENTRY_BUILTIN else "unknown",
        installed_at=now, created_at=now, updated_at=now,
    )
    db.add(row)
    return row


async def add_server(db: AsyncSession, user_id: str, ctx: AuthContext, body: McpAddBody) -> McpServerOut:
    """``POST /mcp-servers``: a catalogue pick, or a custom server (tested and snapshotted)."""
    if body.catalogue_id is not None:
        row = await _add_catalogue(db, user_id, body.catalogue_id)
        await db.commit()
        logger.info("mcp_user_server_added", "Added an MCP server", kind=row.kind,
                    server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
        return await _view_one(db, user_id, row, window=await has_secrets_window(ctx.id))

    name = (body.name or "").strip()
    token = body.authorization_token.get_secret_value() if body.authorization_token else None
    header = (body.custom_header.name, body.custom_header.value.get_secret_value()) if body.custom_header else None
    if token or header:
        await require_window(ctx)
    await ensure_capacity(db, user_id)
    server_id = await ensure_name_free(db, user_id, name)
    if server_id[len(registry.REMOTE_PREFIX):] in registry.RESERVED_IDS:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_name", "Choose another name.")
    url = await check_server_url(body.url or "")
    result = await probe_if_enabled(url, credential_headers(token, header))

    now = registry.utcnow()
    oauth_needed = result is not None and result.error_code == "oauth_required" and not (token or header)
    row = UserMcpServerTable(
        user_id=user_id, server_id=server_id, kind=registry.KIND_REMOTE, catalogue_id=None,
        display_name=name, url=url,
        auth_type=(registry.AUTH_TOKEN if token else registry.AUTH_HEADER if header
                   else registry.AUTH_OAUTH if oauth_needed else registry.AUTH_NONE),
        auth_header=header[0] if header else None,
        enabled=True, trusted=False, health="unknown", installed_at=now, created_at=now, updated_at=now,
    )
    if result is not None:
        registry.record_probe(row, result, fresh=True)
    db.add(row)
    try:
        if token:
            await put_variable(db, user_id, server_id, registry.token_variable(server_id), token)
        if header:
            await put_variable(db, user_id, server_id, registry.header_variable(server_id, header[0]), header[1])
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise secrets_error(exc) from exc
    await db.commit()
    logger.info("mcp_user_server_added", "Added an MCP server", kind=row.kind, auth_type=row.auth_type,
                health=row.health, server_ref=hash_identifier(f"{user_id}:{server_id}"))
    return await _view_one(db, user_id, row, window=True if (token or header) else await has_secrets_window(ctx.id))


async def install_catalogue_server(db: AsyncSession, user_id: str, server_id: str, session_id: str) -> McpServersResponse:
    """Plan 39's ``PUT /mcp-servers/{server_id}`` shortcut: add a secret-free catalogue entry."""
    await _add_catalogue(db, user_id, server_id)
    await db.commit()
    return await list_mcp_servers(db, user_id, session_id)


# ---------------------------------------------------------------------------
# Edit
# ---------------------------------------------------------------------------
async def update_server(
    db: AsyncSession, user_id: str, ctx: AuthContext, server_id: str, body: McpPatchBody
) -> McpServerOut:
    """``PATCH /mcp-servers/{server_id}`` (see the module doc for which changes need the window)."""
    row = await registry.get_row(db, user_id, server_id)
    fields = body.model_fields_set
    secret_change = bool({"authorization_token", "custom_header"} & fields)
    if secret_change:
        await require_window(ctx)
    remote = row.kind == registry.KIND_REMOTE
    if ({"name", "url"} & fields) and not remote:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A catalogue server's name and URL are fixed.")
    if "custom_header" in fields and not remote:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A catalogue server takes an authorization token only.")
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    if registry.is_builtin(row, entry) and (secret_change or "trusted" in fields or body.accept_tool_change):
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A built-in server can only be switched on or off.")

    url_changed = False
    if body.name is not None and body.name.strip() != (row.display_name or ""):
        await ensure_name_free(db, user_id, body.name.strip(), except_id=row.server_id)
        row.display_name = body.name.strip()
    if body.url is not None:
        new_url = await check_server_url(body.url)
        url_changed = new_url != row.url
        row.url = new_url

    try:
        if "authorization_token" in fields:
            variable = registry.token_variable(row.server_id)
            if body.authorization_token is None:
                await remove_variable(db, user_id, row.server_id, variable)
            else:
                await put_variable(db, user_id, row.server_id, variable, body.authorization_token.get_secret_value())
        if "custom_header" in fields:
            if row.auth_header and (body.custom_header is None or body.custom_header.name != row.auth_header):
                await remove_variable(db, user_id, row.server_id,
                                      registry.header_variable(row.server_id, row.auth_header))
            if body.custom_header is None:
                row.auth_header = None
            else:
                row.auth_header = body.custom_header.name
                await put_variable(db, user_id, row.server_id,
                                   registry.header_variable(row.server_id, body.custom_header.name),
                                   body.custom_header.value.get_secret_value())
        if secret_change:
            row.auth_type = await _auth_type_after_change(db, user_id, row, entry)
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise secrets_error(exc) from exc

    if body.enabled is not None and body.enabled != row.enabled:
        row.enabled = body.enabled
        logger.info("mcp_user_server_enabled" if body.enabled else "mcp_user_server_disabled",
                    "Switched an MCP server on" if body.enabled else "Switched an MCP server off",
                    server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
    if body.trusted is not None and body.trusted != row.trusted:
        row.trusted = body.trusted
        logger.info("mcp_user_server_trusted", "Changed whether an MCP server is trusted",
                    trusted=body.trusted, server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
    if body.accept_tool_change:
        registry.accept_pending(row)
    row.updated_at = registry.utcnow()

    if url_changed and row.auth_type == registry.AUTH_OAUTH:
        # Tokens are bound to the old server (RFC 8707 audience): revoke and
        # forget them; the server asks to be connected again.
        try:
            await mcp_oauth.revoke(db, user_id, row)
            await user_secrets.remove_prefix(db, user_id=user_id, purpose_prefix=registry.secret_prefix(row.server_id))
        except user_secrets.UserSecretsError as exc:
            await db.rollback()
            raise secrets_error(exc) from exc
        row.oauth, row.tools_snapshot, row.tools_hash, row.health = None, None, None, "auth_required"

    # A new URL (or new credentials) is tested again here, server-side.
    if (url_changed or secret_change) and not registry.is_builtin(row, entry) and row.auth_type != registry.AUTH_OAUTH:
        url = registry.server_url(row, entry)
        if url:
            await db.flush()
            try:
                headers = await server_headers(db, user_id, row, reason="test")
            except CredentialsMissing:
                headers = None
            except user_secrets.UserSecretsError as exc:
                await db.rollback()
                raise secrets_error(exc) from exc
            if headers is not None:
                result = await probe_if_enabled(url, headers)
                if result is not None:
                    registry.record_probe(row, result, fresh=url_changed)
            if url_changed and headers is None:
                row.tools_snapshot, row.tools_hash, row.health = None, None, "unknown"
    await db.commit()
    logger.info("mcp_user_server_updated", "Changed an MCP server",
                fields=sorted(fields), server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
    return await _view_one(db, user_id, row, window=True if secret_change else await has_secrets_window(ctx.id))


async def _auth_type_after_change(
    db: AsyncSession, user_id: str, row: UserMcpServerTable, entry: McpCatalogueEntryTable | None
) -> str:
    """The server's auth type once its keys changed: what it now holds (a catalogue entry keeps its own)."""
    if entry is not None:
        return entry.auth_type
    has_token = await user_secrets.list_meta(
        db, user_id=user_id, purpose_prefix=f"{registry.secret_prefix(row.server_id)}var:")
    token_purpose = registry.var_purpose(row.server_id, registry.token_variable(row.server_id))
    if any(meta.purpose == token_purpose for meta in has_token):
        return registry.AUTH_TOKEN
    if row.auth_header:
        return registry.AUTH_HEADER
    if row.auth_type == registry.AUTH_OAUTH:
        return registry.AUTH_OAUTH
    return registry.AUTH_NONE


# ---------------------------------------------------------------------------
# Remove
# ---------------------------------------------------------------------------
async def remove_server(db: AsyncSession, user_id: str, ctx: AuthContext | None, server_id: str) -> None:
    """``DELETE /mcp-servers/{server_id}``: the window when it holds a secret. Idempotent for a
    server that is already gone (204)."""
    row = await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": server_id})
    if row is None:
        return
    if ctx is not None and await holds_secret(db, user_id, server_id):
        await require_window(ctx)
    entries = await registry.catalogue(db)
    builtin = registry.is_builtin(row, entries.get(row.catalogue_id or ""))
    try:
        await delete_server(db, user_id, row, builtin=builtin)
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise secrets_error(exc) from exc
    await db.commit()
    logger.info("mcp_user_server_removed", "Removed an MCP server",
                server_ref=hash_identifier(f"{user_id}:{server_id}"))


# ---------------------------------------------------------------------------
# Test
# ---------------------------------------------------------------------------
def test_result(result: ProbeResult) -> McpTestResult:
    return McpTestResult(
        ok=result.ok, error_code=None if result.ok else result.error_code, transport=result.transport,
        tools=[McpToolOut(name=t["name"], description=t["description"], read_only=t["read_only"],
                          destructive=t["destructive"]) for t in result.tools],
    )


async def test_new_server(body: McpAddBody) -> McpTestResult:
    """``POST /mcp-servers/test``: an unsaved custom server. Nothing is stored."""
    if body.catalogue_id is not None or not body.url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "Only a custom server can be tested before it is added.")
    if not settings.mcp.enabled:
        raise mcp_unavailable()
    token = body.authorization_token.get_secret_value() if body.authorization_token else None
    header = (body.custom_header.name, body.custom_header.value.get_secret_value()) if body.custom_header else None
    try:
        url = (await check_url(body.url)).url
    except McpUrlError as exc:
        if exc.code == "address_not_allowed":
            return McpTestResult(ok=False, error_code="address_not_allowed")
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.code, exc.message) from exc
    try:
        return test_result(await probe_server(url, credential_headers(token, header)))
    except McpEgressUnavailable as exc:
        raise mcp_unavailable() from exc


async def test_saved_server(db: AsyncSession, user_id: str, server_id: str) -> McpTestResult:
    """``POST /mcp-servers/{server_id}/test``: test a saved server with its saved credentials;
    the outcome (health, snapshot, rug-pull check) is recorded."""
    row = await registry.get_row(db, user_id, server_id)
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    url = registry.server_url(row, entry)
    if registry.is_builtin(row, entry) or not url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A built-in server is checked by the app itself.")
    if not settings.mcp.enabled:
        raise mcp_unavailable()
    try:
        headers = await server_headers(db, user_id, row, reason="test")
    except CredentialsMissing:
        result = ProbeResult(
            ok=False, error_code="oauth_required" if row.auth_type == registry.AUTH_OAUTH else "sign_in_failed")
        return test_result(result)
    except user_secrets.UserSecretsError as exc:
        raise secrets_error(exc) from exc
    result = await probe_server(url, headers)
    registry.record_probe(row, result)
    await db.commit()
    return test_result(result)


# ---------------------------------------------------------------------------
# OAuth
# ---------------------------------------------------------------------------
_OAUTH_ERROR_MESSAGES = {
    "oauth_unsupported": "This server's sign-in can't be used by this app yet.",
    "address_not_allowed": "The server's sign-in points at an address that isn't allowed.",
}


async def start_server_oauth(
    db: AsyncSession, user_id: str, ctx: AuthContext, server_id: str, *, popup: bool
) -> str:
    """``POST /mcp-servers/{server_id}/oauth/start``: the provider's authorize URL.

    The server becomes an OAuth server (a custom one that asked for sign-in,
    or a catalogue entry that signs in with OAuth). A discovery or
    registration failure is a 422 with its code; nothing is stored then.
    """
    row = await registry.get_row(db, user_id, server_id)
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    url = registry.server_url(row, entry)
    if registry.is_builtin(row, entry) or not url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "This server does not sign in with OAuth.")
    if not settings.mcp.enabled:
        raise mcp_unavailable()
    try:
        authorize_url = await mcp_oauth.start(
            db, user_id=user_id, session_id=ctx.id, row=row, entry=entry, server_url=url, popup=popup)
    except mcp_oauth.McpOAuthError as exc:
        await db.rollback()
        logger.warning("mcp_oauth_failed", "Could not start an MCP OAuth connection", reason=exc.code,
                       server_ref=hash_identifier(f"{user_id}:{server_id}"))
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.code,
                             _OAUTH_ERROR_MESSAGES.get(exc.code, "The server's sign-in could not be started.")) from exc
    except (McpUrlError, httpx.HTTPError) as exc:
        await db.rollback()
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "discovery_failed",
                             "The server's sign-in could not be reached.") from exc
    except McpEgressUnavailable as exc:
        raise mcp_unavailable() from exc
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise secrets_error(exc) from exc
    if row.kind == registry.KIND_REMOTE and row.auth_type != registry.AUTH_OAUTH:
        row.auth_type = registry.AUTH_OAUTH
    await db.commit()
    return authorize_url


__all__ = [
    "add_server",
    "start_server_oauth",
    "builtin_tools",
    "delete_server",
    "fetch_catalog",
    "filter_tool_config",
    "filter_tool_rows",
    "install_catalogue_server",
    "installed_server_ids",
    "list_mcp_servers",
    "remove_server",
    "require_window",
    "server_of",
    "server_view",
    "test_new_server",
    "test_saved_server",
    "update_server",
]
