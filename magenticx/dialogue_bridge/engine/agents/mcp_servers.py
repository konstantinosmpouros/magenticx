"""The MCP servers a user installed into their library (plan 39 B3, the Plugins page).

The platform's gateway runs one fixed set of MCP servers for everyone; each user
chooses which of them they want, and the bridge enforces that choice — the
agents service never sees it:

* **the catalog** (which servers exist, their tools and each tool's category)
  comes from the agents service's ``GET /mcp/servers``, because only it sees the
  live gateway; the ``installed`` flag is merged here from ``user_mcp_servers``;
* **an agent's tool rows** drop the MCP tools of a server the user has not
  installed — unless the agent declares the tool itself, which always loads
  (Q6) and is shown with ``serverInstalled: false``;
* **a run's** ``tool_config.enabled`` never carries a key of an uninstalled
  server. Declared tools are not in ``enabled`` (they come from the agent's
  spec), so they stay.

Uninstalling deletes the install only: the per-tool choices in
``user_agent_tool_prefs`` stay, so they come back on reinstall.
"""
from __future__ import annotations

from typing import Any

import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import UserMcpServerTable
from core.error_handling import upstream_error_handler
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.security.tls import get_httpx_client_cert, get_httpx_verify
from core.settings import settings
from engine.agents.service_urls import AGENTS_SERVICE_URL
from schema.agents.mcp_servers import McpCatalog, McpServerOut, McpServersResponse

logger = get_logger(__name__)

_OPERATION = "mcp_servers_fetch"


def server_of(tool_key: str) -> str | None:
    """The MCP server a tool key belongs to: the part before ``/``, or None for a
    builtin (a bare name)."""
    server, sep, _ = tool_key.partition("/")
    return server if sep and server else None


async def installed_server_ids(db: AsyncSession, user_id: str) -> set[str]:
    """The server ids this user installed. Walks the primary key (user_id first)."""
    rows = await db.execute(
        select(UserMcpServerTable.server_id).where(UserMcpServerTable.user_id == user_id)
    )
    return set(rows.scalars().all())


def filter_tool_rows(rows: list[dict[str, Any]], installed: set[str]) -> list[dict[str, Any]]:
    """An agent's tool rows as this user sees them, each with ``serverInstalled``.

    A builtin row (no server) is kept with ``None``. An MCP row of an installed
    server is kept with ``True``. An MCP row of a server the user has not
    installed is dropped unless the agent declares it (Q6: an agent-declared
    server always loads), in which case it is kept with ``False`` so the Tools
    tab can say it is not in the user's Plugins.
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
    """The run's tool config without the ``enabled`` keys of uninstalled servers.

    ``enabled`` holds only undeclared gateway tools the user switched on, so
    every key whose server is not installed goes; a bare (builtin) key is never
    in ``enabled`` but is kept if it ever were. ``disabled`` and ``approvals``
    only ever narrow what runs, so they pass through untouched.
    """
    enabled = [
        key for key in (tool_config.get("enabled") or [])
        if (server := server_of(str(key))) is None or server in installed
    ]
    return {**tool_config, "enabled": enabled}


def _mcp_servers_url() -> str:
    return f"{AGENTS_SERVICE_URL.rstrip('/')}/mcp/servers"


async def fetch_catalog() -> McpCatalog:
    """The platform's MCP servers, from the agents service, validated.

    Unreachable is a 503, an upstream HTTP error or a malformed body a 502 —
    the same mapping every other agents-service read in the bridge uses.
    """
    upstream_headers = internal_service_headers(get_context().get("request_id"))
    url = _mcp_servers_url()
    try:
        async with httpx.AsyncClient(
            timeout=settings.http.agents_timeout, verify=get_httpx_verify(), cert=get_httpx_client_cert()
        ) as client:
            resp = await upstream_error_handler.run_with_retries(
                logger,
                lambda: client.get(url, headers=upstream_headers),
                upstream_service="agents",
                operation=_OPERATION,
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
        # ValidationError is a ValueError too; both named for the reader.
        upstream_error_handler.raise_invalid_response(
            logger, exc, event="mcp_servers_invalid_payload",
            message="Agents service returned an unexpected payload for MCP servers",
            public_detail="MCP servers returned an unexpected response.",
            upstream_service="agents", operation=_OPERATION,
        )


def _merge(catalog: McpCatalog, installed: set[str]) -> McpServersResponse:
    return McpServersResponse(
        available=catalog.available,
        servers=[
            McpServerOut(**server.model_dump(), installed=server.id in installed)
            for server in catalog.servers
        ],
    )


async def list_mcp_servers(db: AsyncSession, user_id: str) -> McpServersResponse:
    """The platform's MCP servers, each with whether this user installed it.

    A read that degrades instead of failing: when the agents service cannot
    produce the catalog, the Plugins page gets ``available: false`` and shows a
    calm notice rather than an error. Installs still fail closed (503).
    """
    try:
        catalog = await fetch_catalog()
    except HTTPException as exc:
        if exc.status_code not in (status.HTTP_502_BAD_GATEWAY, status.HTTP_503_SERVICE_UNAVAILABLE):
            raise
        return McpServersResponse(available=False, servers=[])
    return _merge(catalog, await installed_server_ids(db, user_id))


async def install_mcp_server(db: AsyncSession, user_id: str, server_id: str) -> McpServersResponse:
    """Install one server into this user's library; idempotent.

    Fails closed: the server must be in the catalog *now*, so a catalog the
    agents service cannot produce (unreachable, or the gateway down) is a 503
    rather than an install of something nobody can vouch for, and an id the
    catalog does not list is a 404.
    """
    catalog = await fetch_catalog()
    if not catalog.available:
        logger.warning("mcp_server_install_unavailable", "Refused an MCP install: the catalog is unavailable",
                       server_id=server_id)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="MCP servers are temporarily unavailable. Please try again shortly.",
        )
    if not any(server.id == server_id for server in catalog.servers):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That server is not available.")

    # The dialect's own ON CONFLICT DO NOTHING (Postgres in production, SQLite
    # under the tests): installing twice keeps the first install's time.
    insert = postgres_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    await db.execute(
        insert(UserMcpServerTable)
        .values(user_id=user_id, server_id=server_id)
        .on_conflict_do_nothing(index_elements=["user_id", "server_id"])
    )
    await db.commit()
    logger.info("mcp_server_installed", "Installed an MCP server into the user's library", server_id=server_id)
    return _merge(catalog, await installed_server_ids(db, user_id))


async def remove_mcp_server(db: AsyncSession, user_id: str, server_id: str) -> McpServersResponse:
    """Remove one server from this user's library; idempotent.

    No catalog check: a server the platform no longer runs must still be
    removable. The delete commits before the refreshed list is fetched, so an
    agents service that is down at that moment fails the response, not the
    removal — and a retried DELETE is harmless. The user's per-tool choices for
    the server's tools are kept for a reinstall.
    """
    await db.execute(
        delete(UserMcpServerTable).where(
            UserMcpServerTable.user_id == user_id, UserMcpServerTable.server_id == server_id
        )
    )
    await db.commit()
    logger.info("mcp_server_removed", "Removed an MCP server from the user's library", server_id=server_id)
    return await list_mcp_servers(db, user_id)


__all__ = [
    "fetch_catalog",
    "filter_tool_config",
    "filter_tool_rows",
    "install_mcp_server",
    "installed_server_ids",
    "list_mcp_servers",
    "remove_mcp_server",
    "server_of",
]
