"""A user's MCP servers (plan 46 Part D, the Plugins page): list, add, edit, test, remove.

The bridge is the source of truth for everything per user: which servers
exist (``user_mcp_servers``), their settings, health and approved tool list,
and — in ``user_secrets`` — their credentials. The agents service only ever
sees one run's bundle (``engine.agents.mcp_access``).

* **There are no built-in servers.** Every server is a remote one the user
  added: a catalogue (vendor) pick or a custom URL. The platform runs none
  and holds no MCP key of its own.
* **The list** joins the user's rows with the catalogue
  (``mcp_catalogue_entries``). Each server's tools come from its stored
  snapshot. A secret's hint, dates and use count are added only inside the
  fresh-sign-in window.
* **Adding** a custom server takes the Claude API's MCP connector fields:
  ``name``, ``url``, an optional ``authorization_token`` and, under Advanced,
  one custom header. The URL passes the URL rules, the server is tested
  through the egress proxy, and its tools are snapshotted; a server that
  answers "sign-in required" with OAuth metadata is saved as "Connect
  needed". At most ``MCP_MAX_SERVERS_PER_USER`` servers, names unique.
* **A catalogue server's key** goes where its entry says (``key_header``, else
  ``Authorization: Bearer``); the UI always sends it as
  ``authorization_token``. An entry whose key is optional (Exa, Hugging Face,
  Context7) is added keyless and runs at the vendor's free limits; adding a
  key later lifts them, clearing it goes back to keyless.
* **Secrets are write-only** and change only inside the fresh-sign-in window
  (``403 step_up_required`` otherwise): adding, replacing or clearing a key,
  and removing a server that holds one. Switching a server on or off, the
  ``trusted`` flag and accepting a tool change never need it.
* **Trusted** is still stored and returned, but nothing reads it for
  approvals any more: the conversation's approval mode alone decides which
  tool calls ask (``agents`` ``harness.tools.approval_policy``).
* **Web search** ("Searches the web") is the user's choice for a remote
  server only: only web search servers' tool results get source citations.
  A catalogue server shows its entry's flag, read-only.
* **One server, one row** (``engine.agents.mcp_duplicates``): a server whose
  address (scheme, host, path) is already one of the user's is refused with
  ``409 mcp_server_duplicate``. A catalogue add with ``replace_server_id``
  replaces the user's custom server at that address in one transaction: its
  key (re-sealed for the catalogue server's slot), tool list, Trusted and
  per-agent tool choices move over, then the custom server is removed.
* **Removing** revokes OAuth tokens at the provider (best effort), deletes the
  server's secrets and its per-agent tool choices.
* **An agent's tool rows and a run's tool config** keep plan 39's rule: an
  undeclared tool of a server the user has not added (or switched off) is
  hidden, and its keys leave ``tool_config.enabled``; a tool the agent
  declares stays listed (Q6), marked with whether its server is added.
"""
from __future__ import annotations

from typing import Any

import httpx
from fastapi import HTTPException, status
from pydantic import SecretStr
from sqlalchemy import delete, func, literal, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext
from core.database import McpCatalogueEntryTable, UserAgentToolPrefTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from core.security.mcp_egress import McpEgressUnavailable
from core.settings import settings
from engine.account import user_secrets
from engine.account.step_up import STEP_UP_REQUIRED, has_secrets_window
from engine.agents import connector_profiles as profiles
from engine.agents import mcp_oauth
from engine.agents.mcp_duplicates import Duplicate, address_key, duplicate_error, find_duplicate
from engine.agents import mcp_registry as registry
from engine.agents.mcp_access import CredentialsMissing, server_headers, web_search_of
from engine.agents.mcp_probe import ProbeResult, probe_server
from engine.agents.mcp_url_guard import McpUrlError, check_url
from schema.agents.mcp_servers import (
    McpAddBody,
    McpCatalogueEntryOut,
    McpKeyOut,
    McpOAuthOut,
    McpPatchBody,
    McpPendingToolChange,
    McpReplacedOut,
    McpSecretOut,
    McpServerOut,
    McpServersResponse,
    McpTestResult,
    McpToolOut,
)

logger = get_logger(__name__)


# ---------------------------------------------------------------------------
# Plan 39's filters (undeclared tools of servers the user has not added)
# ---------------------------------------------------------------------------
def server_of(tool_key: str) -> str | None:
    """The MCP server a tool key belongs to: the part before ``/``, or None for a
    native built-in tool (a bare name)."""
    server, sep, _ = tool_key.partition("/")
    return server if sep and server else None


async def installed_server_ids(db: AsyncSession, user_id: str) -> set[str]:
    """The ids of the user's servers that are switched on."""
    return await registry.enabled_server_ids(db, user_id)


def filter_tool_rows(rows: list[dict[str, Any]], installed: set[str]) -> list[dict[str, Any]]:
    """An agent's tool rows as this user sees them, each with ``serverInstalled``.

    A native built-in row (no server) is kept with ``None``. An MCP row of an enabled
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


def _oauth_view(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None,
                metas: dict[str, user_secrets.UserSecretMeta]) -> McpOAuthOut | None:
    if row.auth_type != registry.AUTH_OAUTH:
        return None
    if registry.oauth_purpose(row.server_id, registry.OAUTH_ACCESS) not in metas:
        return McpOAuthOut(state="connect_needed")
    state = "reconnect_needed" if row.health == "auth_required" else "connected"
    return McpOAuthOut(state=state, account=profiles.account_of(row), access=profiles.access_of(row, entry))


def key_view(entry: McpCatalogueEntryTable | None) -> McpKeyOut | None:
    """How a catalogue entry takes the user's key, or None when it takes none."""
    if not registry.takes_key(entry):
        return None
    return McpKeyOut(header=entry.key_header, optional=bool(entry.key_optional), url=entry.key_url)


def server_view(
    row: UserMcpServerTable,
    entry: McpCatalogueEntryTable | None,
    metas: dict[str, user_secrets.UserSecretMeta],
    *,
    window: bool,
) -> McpServerOut:
    """One server as the Plugins page shows it (contract §4 ``McpServer``)."""
    approved = registry.approved_tools(row)
    withheld = profiles.withheld_tools(row, entry, approved)
    profile = profiles.profile_of(entry)
    # Of a reviewed connector the page keeps our own short lines; the server's are written for a model.
    ours = {tool.name: tool.description for tool in tools_preview_view(entry)} if profile is not None else {}
    tools = [
        McpToolOut(name=t["name"], description=ours.get(t["name"]) or t.get("description") or "",
                   read_only=bool(t.get("read_only")), destructive=bool(t.get("destructive", True)),
                   rule=profile.rule(t["name"]) if profile is not None else None)
        for t in approved if t["name"] not in withheld
    ]
    pending = registry.pending_change(row)
    name = row.display_name or (entry.display_name if entry is not None else row.server_id)
    return McpServerOut(
        id=row.server_id,
        kind=row.kind,
        catalogue_id=row.catalogue_id,
        name=name,
        url=registry.server_url(row, entry),
        transport=registry.snapshot_of(row)["transport"],
        auth_type=row.auth_type,
        auth_header=row.auth_header,
        enabled=bool(row.enabled),
        trusted=bool(row.trusted),
        web_search=web_search_of(row, entry),
        health=row.health,
        last_checked_at=registry.iso(row.last_checked_at),
        last_error_code=row.last_error_code,
        tools=tools,
        secret=_secret_view(row, metas, window),
        oauth=_oauth_view(row, entry, metas),
        pending_tool_change=McpPendingToolChange(**pending) if pending else None,
        key=key_view(entry) if row.kind == registry.KIND_CATALOGUE else None,
        logo_host=registry.logo_host(row, entry),
        disabled_tools=registry.disabled_tools(row),
        last_latency_ms=row.last_latency_ms,
    )


def tools_preview_view(entry: McpCatalogueEntryTable) -> list[McpToolOut]:
    """A catalogue entry's curated tool preview (plan 51); malformed items are skipped."""
    value = entry.tools_preview if isinstance(entry.tools_preview, list) else []
    profile = profiles.profile_of(entry)
    return [
        McpToolOut(name=str(item["name"]), description=str(item.get("description") or ""),
                   read_only=bool(item.get("read_only")), destructive=bool(item.get("destructive", True)),
                   rule=profile.rule(str(item["name"])) if profile is not None else None)
        for item in value
        if isinstance(item, dict) and item.get("name")
        and not (profile is not None and str(item["name"]) in profile.blocked_tools)
    ]


async def _metas(db: AsyncSession, user_id: str, server_id: str | None = None) -> dict[str, user_secrets.UserSecretMeta]:
    prefix = registry.secret_prefix(server_id) if server_id else f"{registry.SCOPE}:"
    return {meta.purpose: meta for meta in await user_secrets.list_meta(db, user_id=user_id, purpose_prefix=prefix)}


async def _view_one(db: AsyncSession, user_id: str, row: UserMcpServerTable, *, window: bool) -> McpServerOut:
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    return server_view(row, entry, await _metas(db, user_id, row.server_id), window=window)


async def list_mcp_servers(db: AsyncSession, user_id: str, session_id: str) -> McpServersResponse:
    """The user's servers, the catalogue (each entry with ``added``), and the window flag."""
    window = await has_secrets_window(session_id)
    entries = await registry.catalogue(db)
    rows = await registry.user_rows(db, user_id)
    metas = await _metas(db, user_id)
    added = {row.catalogue_id for row in rows if row.catalogue_id}
    # A custom server at an entry's address counts as that entry added ("Added by URL").
    by_address = {address_key(row.url): row.server_id for row in rows
                  if row.kind == registry.KIND_REMOTE and address_key(row.url)}
    catalogue: list[McpCatalogueEntryOut] = []
    for entry in entries.values():
        by_url = None if entry.id in added else by_address.get(address_key(entry.url))
        catalogue.append(McpCatalogueEntryOut(
            id=entry.id, kind=entry.kind, name=entry.display_name, description=entry.description or "",
            logo=entry.logo, url=entry.url, auth_type=entry.auth_type,
            tools_hint=[str(t) for t in (entry.tools_hint or [])][:20],
            tools_preview=tools_preview_view(entry),
            web_search=bool(entry.web_search), key=key_view(entry),
            logo_host=entry.site, category=entry.category or "dev",
            added=entry.id in added or by_url is not None,
            added_server_id=entry.id if entry.id in added else by_url, added_by_url=by_url is not None,
            access_levels=profiles.levels_of(entry),
            access_by_sign_in=profiles.access_needs_sign_in(entry),
            reviewed=profiles.profile_of(entry) is not None,
            repositories_url=profiles.repositories_url(entry),
            ends_at_provider=profiles.ends_at_provider(entry),
            available=profiles.is_available(entry),
        ))
    return McpServersResponse(
        servers=[server_view(r, entries.get(r.catalogue_id or ""), metas, window=window) for r in rows],
        catalogue=catalogue,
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
                          "Connectors are turned off on this deployment.")


async def check_server_url(url: str) -> str:
    """The URL rules (with DNS), as the API's 422; the normalised URL."""
    try:
        return (await check_url(url)).url
    except McpUrlError as exc:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, exc.code, exc.message) from exc


async def ensure_capacity(db: AsyncSession, user_id: str, adding: int = 1) -> None:
    if await registry.count_rows(db, user_id) + adding > settings.mcp.max_servers_per_user:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "too_many_servers",
                             f"You can add up to {settings.mcp.max_servers_per_user} connectors.")


async def ensure_name_free(db: AsyncSession, user_id: str, name: str, *, except_id: str | None = None) -> str:
    """The id a new name maps to; 409 ``name_taken`` when another server has the name or its id."""
    new_id = registry.remote_server_id(name)
    for row in await registry.user_rows(db, user_id):
        if row.server_id == except_id:
            continue
        if row.server_id == new_id or (row.display_name or row.server_id).strip().lower() == name.strip().lower():
            raise registry.error(status.HTTP_409_CONFLICT, "name_taken", "You already have a connector with that name.")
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


async def delete_server(db: AsyncSession, user_id: str, row: UserMcpServerTable) -> None:
    """Revoke, purge secrets and per-agent choices, delete the row (the caller commits)."""
    if row.auth_type == registry.AUTH_OAUTH:
        await mcp_oauth.revoke(db, user_id, row)
    await user_secrets.remove_prefix(db, user_id=user_id, purpose_prefix=registry.secret_prefix(row.server_id))
    prefix = f"{row.server_id}/"
    await db.execute(delete(UserAgentToolPrefTable).where(
        UserAgentToolPrefTable.user_id == user_id,
        func.substr(UserAgentToolPrefTable.tool_key, 1, len(prefix)) == prefix,
    ))
    await db.delete(row)


# ---------------------------------------------------------------------------
# Add
# ---------------------------------------------------------------------------
async def _add_catalogue(
    db: AsyncSession, user_id: str, catalogue_id: str, *, replacing: str | None = None
) -> UserMcpServerTable:
    """Add a catalogue entry (idempotent: an entry already added is returned as it is).

    A custom server at the entry's address is a duplicate (409), unless it is
    ``replacing`` (the caller then moves it over and removes it). A server
    that runs with nothing (keyless, or an optional key not given) is tested
    at once, like a custom server, so it joins runs without the user pressing
    Test. One that still needs a key or a sign-in is tested when that arrives
    (the key's PATCH, the OAuth callback).
    """
    entries = await registry.catalogue(db)
    entry = entries.get(catalogue_id)
    if entry is None:
        raise registry.error(status.HTTP_404_NOT_FOUND, "not_found", "That connector is not in the catalogue.")
    if not profiles.is_available(entry):
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_available",
                             f"{entry.display_name} can't be connected here yet.")
    existing = await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": entry.id})
    if existing is not None:
        if replacing is not None:
            # Both are already there: nothing to replace into; the user removes one.
            raise duplicate_error(user_id, _self_duplicate(existing, entry))
        return existing
    duplicate = await find_duplicate(db, user_id, entry.url, except_id=entry.id, entries=entries)
    if duplicate is not None and duplicate.row.server_id != replacing:
        raise duplicate_error(user_id, duplicate)
    await ensure_capacity(db, user_id, adding=0 if replacing else 1)
    now = registry.utcnow()
    # An optional key starts absent: the server runs keyless until the user adds one.
    auth_type, auth_header = registry.catalogue_auth(entry, keyed=False)
    row = UserMcpServerTable(
        user_id=user_id, server_id=entry.id, kind=registry.KIND_CATALOGUE, catalogue_id=entry.id,
        display_name=entry.display_name, url=None, auth_type=auth_type, auth_header=auth_header,
        enabled=True, trusted=False, web_search=False,   # the entry's flag is authoritative
        health="unknown", installed_at=now, created_at=now, updated_at=now,
    )
    if auth_type == registry.AUTH_NONE and entry.url:
        try:
            result = await probe_if_enabled(entry.url, {})
        except McpEgressUnavailable:
            result = None   # saved unchecked (health "unknown"); Test connection retries it
        if result is not None:
            registry.record_probe(row, result, fresh=True)
    db.add(row)
    return row


def _self_duplicate(row: UserMcpServerTable, entry: McpCatalogueEntryTable) -> Duplicate:
    """The catalogue server itself, as the duplicate a replace runs into."""
    return Duplicate(row=row, name=row.display_name or entry.display_name, catalogue_id=entry.id)


def _carry_slot(old: UserMcpServerTable, entry: McpCatalogueEntryTable) -> str | None:
    """The custom server's variable whose value the catalogue server can take as its key, if any.

    Carried only when it reaches the server the same way: a bearer token for
    an entry that takes ``Authorization: Bearer``, or a custom header of the
    very name the entry wants. An OAuth sign-in is never carried: its tokens
    were issued to the custom server's registration.
    """
    if not registry.takes_key(entry):
        return None
    if entry.key_header is None and old.auth_type == registry.AUTH_TOKEN:
        return registry.token_variable(old.server_id)
    if entry.key_header and old.auth_header and old.auth_header.lower() == entry.key_header.lower():
        return registry.header_variable(old.server_id, old.auth_header)
    return None


async def _move_prefs(db: AsyncSession, user_id: str, old_id: str, new_id: str) -> int:
    """Rename the per-agent tool choices ``<old_id>/<tool>`` to ``<new_id>/<tool>``.

    Same address, same server: its tools keep their names, so each choice maps
    1:1. The catalogue server is new, so no ``<new_id>/…`` choice exists to clash.
    """
    old_prefix, new_prefix = f"{old_id}/", f"{new_id}/"
    result = await db.execute(
        update(UserAgentToolPrefTable)
        .where(UserAgentToolPrefTable.user_id == user_id,
               func.substr(UserAgentToolPrefTable.tool_key, 1, len(old_prefix)) == old_prefix)
        .values(tool_key=literal(new_prefix) + func.substr(UserAgentToolPrefTable.tool_key, len(old_prefix) + 1))
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount or 0)


async def _replace_remote(
    db: AsyncSession, user_id: str, ctx: AuthContext, catalogue_id: str, old_id: str
) -> tuple[UserMcpServerTable, McpReplacedOut]:
    """Add the catalogue entry in place of the user's custom server at its address (caller commits).

    Moves the key (opened and sealed again under the catalogue server's
    purpose: the store binds a value to its purpose), the approved tool list
    when the key came along or none is needed, Trusted, on/off and the
    per-agent tool choices; then removes the custom server like ``DELETE``.
    A key that cannot be carried is reported (``key_required``): the user
    enters it again.
    """
    old = await registry.get_row(db, user_id, old_id)
    entries = await registry.catalogue(db)
    entry = entries.get(catalogue_id)
    if entry is None:
        raise registry.error(status.HTTP_404_NOT_FOUND, "not_found", "That connector is not in the catalogue.")
    if old.kind != registry.KIND_REMOTE or address_key(old.url) != address_key(entry.url):
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "replace_mismatch",
                             "Only a connector added by URL at this catalogue connector's address can be replaced.")
    if await holds_secret(db, user_id, old_id):
        await require_window(ctx)
    row = await _add_catalogue(db, user_id, catalogue_id, replacing=old_id)

    slot = _carry_slot(old, entry)
    carried = False
    if slot is not None:
        value = await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.var_purpose(old_id, slot), reason="move")
        if value:
            await _write_catalogue_key(db, user_id, row, entry, SecretStr(value))
            carried = True
        del value
    runs_without_key = not registry.takes_key(entry) or bool(entry.key_optional)
    if (carried or (runs_without_key and old.auth_type == registry.AUTH_NONE)) and row.health == "unknown":
        # The same server with the same credentials: its approved list stays approved.
        row.tools_snapshot, row.tools_hash = old.tools_snapshot, old.tools_hash
        row.health, row.last_checked_at, row.last_error_code = old.health, old.last_checked_at, old.last_error_code
    row.trusted, row.enabled = bool(old.trusted), bool(old.enabled)
    db.add(row)
    await db.flush()
    moved = await _move_prefs(db, user_id, old_id, row.server_id)
    await delete_server(db, user_id, old)
    key_required = registry.takes_key(entry) and not entry.key_optional and not carried
    return row, McpReplacedOut(server_id=old_id, key_carried=carried, key_required=key_required,
                               prefs_moved=moved)


async def add_server(db: AsyncSession, user_id: str, ctx: AuthContext, body: McpAddBody) -> McpServerOut:
    """``POST /mcp-servers``: a catalogue pick, or a custom server (tested and snapshotted).

    With ``replace_server_id``, the catalogue pick replaces the user's custom
    server at the same address (``_replace_remote``).
    """
    if body.catalogue_id is not None and body.replace_server_id is not None:
        try:
            row, replaced = await _replace_remote(db, user_id, ctx, body.catalogue_id, body.replace_server_id)
        except user_secrets.UserSecretsError as exc:
            await db.rollback()
            raise secrets_error(exc) from exc
        except HTTPException:
            await db.rollback()
            raise
        await db.commit()
        logger.info("mcp_user_server_replaced", "Replaced a server added by URL with its catalogue version",
                    key_carried=replaced.key_carried, prefs_moved=replaced.prefs_moved,
                    server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
        view = await _view_one(db, user_id, row, window=await has_secrets_window(ctx.id))
        return view.model_copy(update={"replaced": replaced})
    if body.catalogue_id is not None:
        row = await _add_catalogue(db, user_id, body.catalogue_id)
        await db.commit()
        logger.info("mcp_user_server_added", "Added an MCP server", kind=row.kind,
                    server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
        return await _view_one(db, user_id, row, window=await has_secrets_window(ctx.id))

    name = (body.name or "").strip()
    duplicate = await find_duplicate(db, user_id, body.url)
    if duplicate is not None:
        raise duplicate_error(user_id, duplicate)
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
        enabled=True, trusted=False, web_search=body.web_search,
        health="unknown", installed_at=now, created_at=now, updated_at=now,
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
                             "A catalogue connector's name and URL are fixed.")
    if "web_search" in fields and not remote:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A catalogue connector's web search setting is fixed.")
    if "custom_header" in fields and not remote:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "A catalogue connector takes its key as authorization_token.")
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    if "authorization_token" in fields and not remote and not registry.takes_key(entry):
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "This connector takes no key.")

    if body.access is not None:
        if not registry.has_access_levels(row) or profiles.access_needs_sign_in(entry):
            raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                                 "This connector's access changes with a new sign-in.")
        row.oauth = {**(row.oauth if isinstance(row.oauth, dict) else {}), "access": body.access}
        logger.info("connector_access_changed", "Changed what a connector may be used for", access=body.access,
                    server_ref=hash_identifier(f"{user_id}:{row.server_id}"))

    url_changed = False
    if body.name is not None and body.name.strip() != (row.display_name or ""):
        await ensure_name_free(db, user_id, body.name.strip(), except_id=row.server_id)
        row.display_name = body.name.strip()
    if body.url is not None:
        new_url = await check_server_url(body.url)
        duplicate = await find_duplicate(db, user_id, new_url, except_id=row.server_id, entries=entries)
        if duplicate is not None:
            raise duplicate_error(user_id, duplicate)
        url_changed = new_url != row.url
        row.url = new_url

    try:
        if "authorization_token" in fields and not remote:
            await _write_catalogue_key(db, user_id, row, entry, body.authorization_token)
        elif "authorization_token" in fields:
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
        if secret_change and remote:
            row.auth_type = await _auth_type_after_change(db, user_id, row)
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
    if body.web_search is not None and body.web_search != row.web_search:
        row.web_search = body.web_search
        logger.info("mcp_user_server_web_search", "Changed whether an MCP server is a web search server",
                    web_search=body.web_search, server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
    if body.accept_tool_change:
        registry.accept_pending(row)
    if body.disabled_tools is not None:
        _set_disabled_tools(row, body.disabled_tools)
        logger.info("mcp_user_server_tools_switched", "Changed which of an MCP server's tools are off",
                    disabled=len(body.disabled_tools), server_ref=hash_identifier(f"{user_id}:{row.server_id}"))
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
    if (url_changed or secret_change) and row.auth_type != registry.AUTH_OAUTH:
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


def _set_disabled_tools(row: UserMcpServerTable, names: list[str]) -> None:
    """Switch off exactly ``names`` for every agent (plan 51); each must be an approved tool.

    A name the server does not serve (or serves only in an unreviewed change)
    is a 422 that names nothing back, so the list can never hold a stale name.
    """
    approved = {str(tool.get("name")) for tool in registry.approved_tools(row)}
    if any(name not in approved for name in names):
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "Only this server's approved tools can be switched off.")
    row.disabled_tools = list(names) or None


async def _write_catalogue_key(
    db: AsyncSession, user_id: str, row: UserMcpServerTable, entry: McpCatalogueEntryTable,
    key: SecretStr | None,
) -> None:
    """Save (or, with ``None``, clear) a catalogue server's key in the slot its entry names.

    The row's auth follows the entry (``registry.catalogue_auth``): keyless
    again for a cleared optional key, still expecting one for a required key.
    A value in any other slot the row held is removed, so a key never lingers
    where the server no longer reads it.
    """
    auth_type, auth_header = registry.catalogue_auth(entry, keyed=key is not None)
    target = None
    if key is not None:
        target = (registry.header_variable(row.server_id, auth_header) if auth_header
                  else registry.token_variable(row.server_id))
    held = {registry.token_variable(row.server_id)}
    if row.auth_header:
        held.add(registry.header_variable(row.server_id, row.auth_header))
    for variable in sorted(held - {target}):
        await remove_variable(db, user_id, row.server_id, variable)
    row.auth_type, row.auth_header = auth_type, auth_header
    if key is not None and target is not None:
        await put_variable(db, user_id, row.server_id, target, key.get_secret_value())


async def _auth_type_after_change(db: AsyncSession, user_id: str, row: UserMcpServerTable) -> str:
    """A custom server's auth type once its keys changed: what it now holds."""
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
    try:
        await delete_server(db, user_id, row)
    except user_secrets.UserSecretsError as exc:
        await db.rollback()
        raise secrets_error(exc) from exc
    await db.commit()
    logger.info("mcp_user_server_removed", "Removed an MCP server",
                server_ref=hash_identifier(f"{user_id}:{server_id}"))


# ---------------------------------------------------------------------------
# Test
# ---------------------------------------------------------------------------
#: What a credential-less probe's outcome says about the server's sign-in (plan 51).
_AUTH_HINTS = {"oauth_required": "oauth", "sign_in_failed": "key"}


def auth_hint(result: ProbeResult) -> str | None:
    """``none`` (it ran with nothing), ``oauth`` (an OAuth challenge), ``key`` (refused without
    OAuth metadata), else ``None``. Meaningful only for a probe sent with no credential."""
    if result.ok:
        return "none"
    return _AUTH_HINTS.get(result.error_code or "")


def test_result(result: ProbeResult, *, hint: str | None = None) -> McpTestResult:
    """A probe's outcome as the API answers it (tools, time, and the sign-in hint when asked)."""
    return McpTestResult(
        ok=result.ok, error_code=None if result.ok else result.error_code, transport=result.transport,
        tools=[McpToolOut(name=t["name"], description=t["description"], read_only=t["read_only"],
                          destructive=t["destructive"]) for t in result.tools],
        latency_ms=result.latency_ms, auth_hint=hint,
    )


async def test_new_server(body: McpAddBody) -> McpTestResult:
    """``POST /mcp-servers/test``: an unsaved custom server. Nothing is stored."""
    if body.catalogue_id is not None or not body.url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "Only a connector added by its URL can be tested before it is added.")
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
    headers = credential_headers(token, header)
    try:
        result = await probe_server(url, headers)
    except McpEgressUnavailable as exc:
        raise mcp_unavailable() from exc
    # Only a probe with nothing to offer tells how the server wants to be signed in to.
    return test_result(result, hint=None if headers else auth_hint(result))


async def test_saved_server(db: AsyncSession, user_id: str, server_id: str) -> McpTestResult:
    """``POST /mcp-servers/{server_id}/test``: test a saved server with its saved credentials;
    the outcome (health, snapshot, rug-pull check) is recorded."""
    row = await registry.get_row(db, user_id, server_id)
    entries = await registry.catalogue(db)
    entry = entries.get(row.catalogue_id or "")
    url = registry.server_url(row, entry)
    if not url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "This connector has no address to test.")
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
    db: AsyncSession, user_id: str, ctx: AuthContext, server_id: str, *, popup: bool,
    access: profiles.Access | None = None, switch_account: bool = False,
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
    if not url:
        raise registry.error(status.HTTP_422_UNPROCESSABLE_CONTENT, "invalid_request",
                             "This connector does not sign in with OAuth.")
    if not settings.mcp.enabled:
        raise mcp_unavailable()
    try:
        authorize_url = await mcp_oauth.start(
            db, user_id=user_id, session_id=ctx.id, row=row, entry=entry, server_url=url, popup=popup, access=access,
            switch_account=switch_account)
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
    "delete_server",
    "filter_tool_config",
    "filter_tool_rows",
    "install_catalogue_server",
    "installed_server_ids",
    "key_view",
    "list_mcp_servers",
    "remove_server",
    "require_window",
    "server_of",
    "server_view",
    "test_new_server",
    "test_saved_server",
    "update_server",
]
