"""One server, one row: the duplicate check on a user's MCP servers.

A user could add the same remote MCP server twice — once by its URL (a custom
``r-…`` server) and once from the catalogue, or by URL twice under two names —
and every agent then got each of its tools twice. Before a server is created
(or a custom server's URL changes), its **address** is compared with the
user's other servers; a match is refused with ``409 mcp_server_duplicate``.

* **The address** is the URL reduced to what names the server: the scheme,
  the lower-case host, and the path without its trailing slash. The query and
  fragment are dropped (the URL rules refuse them anyway), as is the port
  (only 443 is allowed). ``https://MCP.tavily.com/mcp/`` and
  ``https://mcp.tavily.com/mcp`` are one server; ``/mcp`` and ``/sse`` on the
  same host are two.
* **A catalogue server's address** is its entry's URL; a custom server's is
  its own.
* **Only the user's own servers** are compared: every read is scoped by the
  user, so another user's servers never match.
* The refusal names the server already there (id, kind, display name) and,
  when the address is a catalogue entry's, that entry's id (``catalogueId``),
  so the UI can offer the catalogue version. It never echoes a URL.
"""
from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from engine.agents import mcp_registry as registry

logger = get_logger(__name__)

DUPLICATE_CODE = "mcp_server_duplicate"


@dataclass(frozen=True)
class Duplicate:
    """The user's server that already lives at an address, and the catalogue entry there (if any)."""

    row: UserMcpServerTable
    name: str
    catalogue_id: str | None


def address_key(url: str | None) -> str | None:
    """The comparable address of a server URL, or None when it has no usable host.

    ``scheme://host/path``: scheme and host lower case (IDNA-encoded hosts
    compare as written by ``urlsplit``), the path without trailing slashes, no
    query or fragment. A port is kept unless it is 443: the platform's own
    servers share a host. Path case is kept: servers may route by it.
    """
    if not url:
        return None
    try:
        parts = urlsplit(url.strip())
        host, port = parts.hostname, parts.port
    except ValueError:
        return None
    if not host:
        return None
    place = "" if port in (None, 443) else f":{port}"
    return f"{parts.scheme.lower()}://{host.lower().rstrip('.')}{place}{parts.path.rstrip('/')}"


def catalogue_at(entries: dict[str, McpCatalogueEntryTable], key: str | None) -> str | None:
    """The id of the catalogue entry whose URL is this address, if one is."""
    if key is None:
        return None
    for entry in entries.values():
        if address_key(entry.url) == key:
            return entry.id
    return None


async def find_duplicate(
    db: AsyncSession,
    user_id: str,
    url: str | None,
    *,
    except_id: str | None = None,
    entries: dict[str, McpCatalogueEntryTable] | None = None,
) -> Duplicate | None:
    """The user's server (other than ``except_id``) at the same address as ``url``, or None."""
    key = address_key(url)
    if key is None:
        return None
    entries = entries if entries is not None else await registry.catalogue(db)
    for row in await registry.user_rows(db, user_id):
        if row.server_id == except_id:
            continue
        entry = entries.get(row.catalogue_id or "")
        if address_key(registry.server_url(row, entry)) == key:
            name = row.display_name or (entry.display_name if entry is not None else row.server_id)
            return Duplicate(row=row, name=name, catalogue_id=catalogue_at(entries, key))
    return None


def duplicate_error(user_id: str, duplicate: Duplicate) -> HTTPException:
    """``409 mcp_server_duplicate`` naming the server already there (never its URL)."""
    by_url = duplicate.row.kind == registry.KIND_REMOTE
    message = (f"You already have {duplicate.name}"
               f"{' (added by URL)' if by_url else ''}: it is the same server.")
    detail: dict[str, str] = {
        "code": DUPLICATE_CODE,
        "message": message,
        "existingServerId": duplicate.row.server_id,
        "existingKind": duplicate.row.kind,
        "name": duplicate.name,
    }
    if duplicate.catalogue_id is not None:
        detail["catalogueId"] = duplicate.catalogue_id
    logger.info("mcp_server_duplicate_refused", "Refused an MCP server already added",
                existing_kind=duplicate.row.kind,
                server_ref=hash_identifier(f"{user_id}:{duplicate.row.server_id}"))
    return HTTPException(status_code=status.HTTP_409_CONFLICT, detail=detail)
