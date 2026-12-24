"""The MCP registry's shared ground: names, secret purposes, row reads and health (plan 46 Part D).

Everything the registry's other modules (CRUD, the JSON view, OAuth, the run
bundle, the background sweep) agree on lives here, so none of them has to
import another sideways:

* **Ids and names.** A catalogue server keeps its catalogue id (``github``,
  ``notion``); a user's own server is ``r-<slug>``, fixed at creation. Its
  model-facing tool prefix is the slug with ``_`` for ``-``. Its secrets are
  named by the variables the JSON view shows: ``<SLUG>_TOKEN`` for the
  authorization token, ``<SLUG>_<HEADER>`` for a custom header, both upper
  snake case.
* **Secret purposes** (``engine.account.user_secrets``):
  ``mcp_server:<server_id>:var:<VARIABLE>``, ``…:oauth_access_token``,
  ``…:oauth_refresh_token``, ``…:oauth_client_id``, ``…:oauth_client_secret``.
* **Row reads**, always scoped by the user: another user's server id is
  simply not found (404), never a 403 that confirms it exists.
* **Recording a test** on a row: health, the last check, the tool snapshot,
  and the rug-pull rule — a changed list is held as *pending* and the server
  leaves runs (health ``changed``) until the user accepts it.
"""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from engine.agents.mcp_probe import ProbeResult
from engine.agents.mcp_snapshot import diff_tools

logger = get_logger(__name__)

KIND_CATALOGUE = "catalogue"
KIND_REMOTE = "remote"
ENTRY_VENDOR = "vendor_remote"
REMOTE_PREFIX = "r-"

AUTH_NONE = "none"
AUTH_TOKEN = "token"
AUTH_HEADER = "header"
AUTH_OAUTH = "oauth"

SCOPE = "mcp_server"
OAUTH_ACCESS = "oauth_access_token"
OAUTH_REFRESH = "oauth_refresh_token"
OAUTH_CLIENT_ID = "oauth_client_id"
OAUTH_CLIENT_SECRET = "oauth_client_secret"

#: Path words of the routes under ``/mcp-servers/`` — never a server id.
RESERVED_IDS = frozenset({"test", "config", "oauth"})
#: Health a test failure leaves behind, by its code.
_FAILURE_HEALTH = {
    "address_not_allowed": "blocked",
    "sign_in_failed": "auth_required",
    "oauth_required": "auth_required",
}
_SLUG_MAX = 40


def utcnow() -> datetime:
    """Naive UTC, matching the ``timestamp without time zone`` columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso(value: datetime | None) -> str | None:
    """A naive-UTC column value as an ISO-8601 string with its offset, or None."""
    return value.replace(tzinfo=timezone.utc).isoformat() if value else None


# ---------------------------------------------------------------------------
# Names
# ---------------------------------------------------------------------------
def slugify(name: str) -> str:
    """``My Tools!`` → ``my-tools``: ASCII, lower case, dashes, at most 40 characters."""
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_name).strip("-")[:_SLUG_MAX].strip("-")
    return slug or "server"


def remote_server_id(name: str) -> str:
    """The id of a user's own server named ``name``: ``r-<slug>``."""
    return f"{REMOTE_PREFIX}{slugify(name)}"


def server_slug(server_id: str) -> str:
    """The slug part of a server id (``r-my-tools`` → ``my-tools``, ``github`` → ``github``)."""
    return server_id[len(REMOTE_PREFIX):] if server_id.startswith(REMOTE_PREFIX) else server_id


def tool_prefix(server_id: str) -> str:
    """The model-facing prefix of a server's tools (``my_tools`` → ``my_tools__search``)."""
    return re.sub(r"[^A-Za-z0-9_]", "_", server_slug(server_id))[:_SLUG_MAX] or "server"


def _upper_snake(text: str) -> str:
    return re.sub(r"[^A-Z0-9]+", "_", text.upper()).strip("_")


def token_variable(server_id: str) -> str:
    """The variable of a server's authorization token: ``MY_TOOLS_TOKEN``."""
    return f"{_upper_snake(server_slug(server_id))}_TOKEN"


def header_variable(server_id: str, header: str) -> str:
    """The variable of a server's custom header value: ``MY_TOOLS_X_API_KEY``."""
    return f"{_upper_snake(server_slug(server_id))}_{_upper_snake(header)}"


def secret_prefix(server_id: str) -> str:
    """Every secret purpose of one server starts with this (ends in ``:``)."""
    return f"{SCOPE}:{server_id}:"


def var_purpose(server_id: str, variable: str) -> str:
    return f"{SCOPE}:{server_id}:var:{variable}"


def oauth_purpose(server_id: str, name: str) -> str:
    return f"{SCOPE}:{server_id}:{name}"


def owner_of_purpose(purpose: str) -> str | None:
    """The server id a ``mcp_server:`` purpose belongs to."""
    parts = purpose.split(":", 2)
    return parts[1] if len(parts) == 3 and parts[0] == SCOPE else None


# ---------------------------------------------------------------------------
# Reads
# ---------------------------------------------------------------------------
def not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND,
                         detail={"code": "not_found", "message": "That server was not found."})


def error(status_code: int, code: str, message: str) -> HTTPException:
    """The API's error shape: ``{"detail": {"code", "message"}}`` with a fixed, safe message."""
    return HTTPException(status_code=status_code, detail={"code": code, "message": message})


async def catalogue(db: AsyncSession) -> dict[str, McpCatalogueEntryTable]:
    """Every enabled catalogue entry, by id."""
    rows = (await db.execute(
        select(McpCatalogueEntryTable).where(McpCatalogueEntryTable.enabled.is_(True))
        .order_by(McpCatalogueEntryTable.kind, McpCatalogueEntryTable.display_name)
    )).scalars().all()
    return {row.id: row for row in rows}


async def user_rows(db: AsyncSession, user_id: str) -> list[UserMcpServerTable]:
    """The user's servers, oldest first."""
    rows = (await db.execute(
        select(UserMcpServerTable).where(UserMcpServerTable.user_id == user_id)
        .order_by(UserMcpServerTable.created_at, UserMcpServerTable.server_id)
    )).scalars().all()
    return list(rows)


async def get_row(db: AsyncSession, user_id: str, server_id: str) -> UserMcpServerTable:
    """One of the user's servers, or 404 (also for another user's id)."""
    row = await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": server_id})
    if row is None:
        raise not_found()
    return row


async def count_rows(db: AsyncSession, user_id: str) -> int:
    return int(await db.scalar(
        select(func.count()).select_from(UserMcpServerTable).where(UserMcpServerTable.user_id == user_id)
    ) or 0)


async def enabled_server_ids(db: AsyncSession, user_id: str) -> set[str]:
    """The ids of the user's enabled servers (the ``(user_id, enabled)`` index)."""
    rows = await db.execute(
        select(UserMcpServerTable.server_id).where(
            UserMcpServerTable.user_id == user_id, UserMcpServerTable.enabled.is_(True)
        )
    )
    return set(rows.scalars().all())


def server_url(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None) -> str | None:
    """Where a server lives: its own URL (remote), else its catalogue entry's."""
    if row.kind == KIND_REMOTE:
        return row.url
    return entry.url if entry is not None else None


#: Second-level labels under which a country code's registrable domain takes
#: three labels (``bbc.co.uk``) — enough for a logo guess, not a public-suffix list.
_SECOND_LEVEL = frozenset({"co", "com", "net", "org", "gov", "edu", "ac"})


def brand_host(url: str | None) -> str | None:
    """The vendor's site for a server URL: its registrable domain (``mcp.figma.com`` → ``figma.com``).

    The logo of a user's own server is that site's icon: the server's host is
    usually a subdomain (``mcp.``, ``api.``) with no icon of its own. A guess,
    never a security decision: the result only names an icon the bridge's icon
    proxy looks up (and validates again).
    """
    host = (urlsplit(url).hostname or "") if url else ""
    labels = [label for label in host.lower().split(".") if label]
    if len(labels) < 2 or labels[-1].isdigit():
        return None
    take = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in _SECOND_LEVEL else 2
    return ".".join(labels[-take:])


def logo_host(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None) -> str | None:
    """The site whose icon is a server's logo: its catalogue entry's vendor site, else its URL's."""
    if entry is not None and entry.site:
        return entry.site
    return brand_host(server_url(row, entry))


# ---------------------------------------------------------------------------
# The snapshot
# ---------------------------------------------------------------------------
def takes_key(entry: McpCatalogueEntryTable | None) -> bool:
    """Whether a catalogue entry takes the user's own key (required or optional)."""
    return entry is not None and entry.auth_type == AUTH_TOKEN


def catalogue_auth(entry: McpCatalogueEntryTable, *, keyed: bool) -> tuple[str, str | None]:
    """``(auth_type, auth_header)`` of a user's server added from ``entry``, with or without its key.

    The row's auth says how the key reaches the server, so the run bundle and
    the JSON view read a catalogue row exactly like a custom one: ``token`` for
    ``Authorization: Bearer``, ``header`` + the entry's ``key_header`` for a
    vendor that wants its own header (Exa's ``x-api-key``). An entry whose key
    is optional runs with nothing (``none``) until the user gives one; a
    required key stays expected (the server is left out of runs until saved).
    """
    if not takes_key(entry):
        return entry.auth_type, None
    if not keyed and entry.key_optional:
        return AUTH_NONE, None
    if entry.key_header:
        return AUTH_HEADER, entry.key_header
    return AUTH_TOKEN, None


def snapshot_of(row: UserMcpServerTable) -> dict[str, Any]:
    """The row's snapshot document: ``{"transport", "tools", "pending"}``."""
    value = row.tools_snapshot if isinstance(row.tools_snapshot, dict) else {}
    return {
        "transport": value.get("transport"),
        "tools": list(value.get("tools") or []),
        "pending": value.get("pending") if isinstance(value.get("pending"), dict) else None,
    }


def approved_tools(row: UserMcpServerTable) -> list[dict[str, Any]]:
    return snapshot_of(row)["tools"]


def disabled_tools(row: UserMcpServerTable) -> list[str]:
    """The server's own tool names the user switched off for every agent (plan 51)."""
    value = row.disabled_tools if isinstance(row.disabled_tools, list) else []
    return [str(name) for name in value]


def prune_disabled(row: UserMcpServerTable) -> None:
    """Forget switched-off names the approved list no longer has (a removed tool, after a change).

    Tools that are new in the approved list are not added: they start on at
    the server, and stay off on every agent until chosen (plan 46).
    """
    names = {str(tool.get("name")) for tool in approved_tools(row)}
    kept = [name for name in disabled_tools(row) if name in names]
    row.disabled_tools = kept or None


def pending_change(row: UserMcpServerTable) -> dict[str, list[str]] | None:
    pending = snapshot_of(row)["pending"]
    if not pending:
        return None
    return {key: list(pending.get(key) or []) for key in ("added", "removed", "changed")}


def record_probe(row: UserMcpServerTable, result: ProbeResult, *, fresh: bool = False) -> None:
    """Write a test's outcome onto the row (the caller commits).

    ``fresh`` (a new server, a new URL, or a first successful connect) takes
    the list as approved. Otherwise a list whose fingerprint differs from the
    approved one is held as pending and the server's health becomes
    ``changed``: its tools leave every run until the user accepts the change.
    A failed test changes health and the error code only, never the snapshot.
    A successful one also records its time (``last_latency_ms``) and forgets
    switched-off tool names the approved list no longer has.
    """
    row.last_checked_at = utcnow()
    row.last_error_code = result.error_code
    row.updated_at = row.last_checked_at
    document = snapshot_of(row)
    if not result.ok or result.snapshot is None:
        if document["pending"] is None:
            row.health = _FAILURE_HEALTH.get(result.error_code or "", "unreachable")
        return
    row.last_latency_ms = result.latency_ms
    snapshot = result.snapshot
    document["transport"] = result.transport
    if fresh or row.tools_hash is None or snapshot.tools_hash == row.tools_hash:
        document["tools"] = snapshot.tools
        document["pending"] = None
        row.tools_hash = snapshot.tools_hash
        row.health = "ok"
        row.tools_snapshot = document
        prune_disabled(row)
    else:
        diff = diff_tools(document["tools"], snapshot.tools)
        document["pending"] = {"tools": snapshot.tools, "tools_hash": snapshot.tools_hash, **diff}
        row.health = "changed"
        logger.warning("mcp_tools_changed", "An MCP server's tools changed since they were approved",
                       server_ref=hash_identifier(f"{row.user_id}:{row.server_id}"),
                       added=len(diff["added"]), removed=len(diff["removed"]), changed=len(diff["changed"]))
    row.tools_snapshot = document


def accept_pending(row: UserMcpServerTable) -> bool:
    """Approve the pending tool list (Details → Accept). False when nothing is pending."""
    document = snapshot_of(row)
    pending = document["pending"]
    if not pending:
        return False
    document["tools"] = list(pending.get("tools") or [])
    row.tools_hash = pending.get("tools_hash")
    document["pending"] = None
    row.tools_snapshot = document
    prune_disabled(row)
    row.health = "ok"
    row.updated_at = utcnow()
    return True


def is_connector(row: UserMcpServerTable) -> bool:
    """Whether a server is a connector: a catalogue service the user signs in to with their account (plan 53).

    A server added by its URL is an MCP server however it signs in: nobody
    reviewed it, so its tools stay off until the user switches them on.
    """
    return row.kind == KIND_CATALOGUE and row.auth_type == AUTH_OAUTH


def runnable(row: UserMcpServerTable) -> bool:
    """Whether a server may join a run: enabled, checked, not refused, no pending change.

    Unknown health is not runnable (fail closed): the server was never
    tested, so there is no approved tool list to hold it to.
    """
    return (
        bool(row.enabled)
        and row.health in ("ok", "unreachable")
        and row.tools_hash is not None
        and snapshot_of(row)["pending"] is None
    )


__all__ = [
    "AUTH_HEADER",
    "AUTH_NONE",
    "AUTH_OAUTH",
    "AUTH_TOKEN",
    "ENTRY_VENDOR",
    "KIND_CATALOGUE",
    "KIND_REMOTE",
    "OAUTH_ACCESS",
    "OAUTH_CLIENT_ID",
    "OAUTH_CLIENT_SECRET",
    "OAUTH_REFRESH",
    "REMOTE_PREFIX",
    "RESERVED_IDS",
    "accept_pending",
    "approved_tools",
    "catalogue",
    "catalogue_auth",
    "count_rows",
    "disabled_tools",
    "enabled_server_ids",
    "error",
    "get_row",
    "header_variable",
    "is_connector",
    "iso",
    "not_found",
    "oauth_purpose",
    "owner_of_purpose",
    "pending_change",
    "prune_disabled",
    "record_probe",
    "remote_server_id",
    "runnable",
    "secret_prefix",
    "server_slug",
    "server_url",
    "slugify",
    "snapshot_of",
    "takes_key",
    "token_variable",
    "tool_prefix",
    "user_rows",
    "utcnow",
    "var_purpose",
]
