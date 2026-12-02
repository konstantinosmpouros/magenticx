"""The MCP access bundle: which MCP servers one run may open, with their credentials (plan 46 §2, §4.4).

Built per run from the **run owner's** registry rows and secrets — never from
client input — and sent to the agents service as the top-level ``mcp_access``
field of the ``/stream`` and ``/resume`` bodies, or as the answer of
``POST /v1/internal/credentials`` for background work. It holds live
credentials, so it is built in memory for one request body and nothing else:
never in the run config (``configurable`` / ``context`` are checkpointed),
Redis, the event log, a trial draft, a task row, a log line or a trace.

Which servers (contract §2):

* the built-in ``tavily`` by id only (the agents fill its URL and key from
  their own settings) — unless the user switched it off; a user who never
  added it still gets it, so an agent that declares Tavily tools keeps them
  (plan 39 Q6), while ``tool_config`` keeps its undeclared tools out;
* every enabled catalogue (vendor) or remote server that is runnable
  (``mcp_registry.runnable``: tested, not refused, no unreviewed tool
  change), with its URL, transport, tool prefix, ``trusted`` and the approved
  ``tools_hash``, and its headers: ``Authorization: Bearer`` for a token or an
  OAuth access token (refreshed first when it is about to expire), the custom
  header for a header key.

A secret that cannot be opened (KMS down, rate-limited, missing) drops **that
server** from the bundle, with a log line — never the run.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.logging import get_logger, hash_identifier
from core.settings import settings
from engine.account import user_secrets
from engine.agents import mcp_oauth
from engine.agents import mcp_registry as registry

logger = get_logger(__name__)

#: The only built-in server today.
BUILTIN_TAVILY = "tavily"


@dataclass
class ServerAccess:
    """One server of a bundle. ``headers`` hold plaintext credentials: in memory only."""

    id: str
    kind: str
    url: str | None = None
    transport: str | None = None
    prefix: str | None = None
    headers: dict[str, str] = field(default_factory=dict, repr=False)
    trusted: bool = False
    tools_hash: str | None = None

    def __repr__(self) -> str:
        return f"ServerAccess(id={self.id!r}, kind={self.kind!r}, headers=<{len(self.headers)} hidden>)"

    def wire(self) -> dict[str, Any]:
        """The agents' ``McpServerAccess`` shape (a built-in carries its id and kind only)."""
        if self.kind == "builtin":
            return {"id": self.id, "kind": "builtin"}
        return {
            "id": self.id, "kind": self.kind, "url": self.url,
            "transport": self.transport or "streamable_http", "prefix": self.prefix,
            "headers": dict(self.headers), "trusted": self.trusted, "tools_hash": self.tools_hash,
        }


@dataclass
class AccessBundle:
    """The servers one run may open."""

    servers: list[ServerAccess] = field(default_factory=list)

    def wire(self) -> dict[str, Any]:
        """``{"servers": [...]}`` with plaintext header values, for one request body."""
        return {"servers": [server.wire() for server in self.servers]}


class CredentialsMissing(Exception):
    """A server needs a credential the user has not saved (or OAuth not connected)."""


async def server_headers(
    db: AsyncSession, user_id: str, row: UserMcpServerTable, *, reason: str
) -> dict[str, str]:
    """The headers a session to this server carries, opened from ``user_secrets`` for this call.

    Raises :class:`CredentialsMissing` when the server needs a key it does not
    have, and the store's own errors (``SecretsUnavailableError``, …) as they are.
    """
    headers: dict[str, str] = {}
    if row.auth_type == registry.AUTH_OAUTH:
        token = await mcp_oauth.access_token(db, user_id, row, reason=reason)
        if not token:
            raise CredentialsMissing(row.server_id)
        headers["Authorization"] = f"Bearer {token}"
        return headers
    if row.auth_type == registry.AUTH_TOKEN:
        token = await user_secrets.read_for_call(
            db, user_id=user_id, purpose=registry.var_purpose(row.server_id, registry.token_variable(row.server_id)),
            reason=reason)
        if not token:
            raise CredentialsMissing(row.server_id)
        headers["Authorization"] = f"Bearer {token}"
    if row.auth_header:
        value = await user_secrets.read_for_call(
            db, user_id=user_id,
            purpose=registry.var_purpose(row.server_id, registry.header_variable(row.server_id, row.auth_header)),
            reason=reason)
        if not value:
            raise CredentialsMissing(row.server_id)
        headers[row.auth_header] = value
    return headers


def _wants_tavily(rows: list[UserMcpServerTable], entries: dict[str, McpCatalogueEntryTable]) -> bool:
    """Tavily joins unless the user turned it off (a row that is disabled)."""
    if BUILTIN_TAVILY not in entries:
        return False
    row = next((r for r in rows if r.server_id == BUILTIN_TAVILY), None)
    return row is None or bool(row.enabled)


async def build_bundle(db: AsyncSession, user_id: str, *, run_id: str | None = None) -> AccessBundle | None:
    """The run owner's MCP access bundle (see the module doc).

    ``None`` when MCP is off on this bridge (no egress proxy): the run then
    carries no bundle and the agents load their built-in servers only, as
    before. A refreshed OAuth token is saved, so the session is committed here.
    """
    if not settings.mcp.enabled:
        return None
    bundle = AccessBundle()
    entries = await registry.catalogue(db)
    rows = await registry.user_rows(db, user_id)
    if _wants_tavily(rows, entries):
        bundle.servers.append(ServerAccess(id=BUILTIN_TAVILY, kind="builtin"))
    for row in rows:
        entry = entries.get(row.catalogue_id or "") if row.kind == registry.KIND_CATALOGUE else None
        if registry.is_builtin(row, entry) or not registry.runnable(row):
            continue
        url = registry.server_url(row, entry)
        if not url:
            continue
        server_ref = hash_identifier(f"{user_id}:{row.server_id}")
        try:
            headers = await server_headers(db, user_id, row, reason="mcp_session")
        except CredentialsMissing:
            logger.info("mcp_server_skipped", "Left an MCP server out of a run: no saved credential",
                        server_ref=server_ref, reason="credentials_missing")
            continue
        except user_secrets.UserSecretsError as exc:
            logger.warning("mcp_server_skipped", "Left an MCP server out of a run: its secret could not be opened",
                           server_ref=server_ref, reason=exc.code,
                           run_ref=hash_identifier(run_id) if run_id else None)
            continue
        bundle.servers.append(ServerAccess(
            id=row.server_id,
            kind=row.kind,
            url=url,
            transport=registry.snapshot_of(row)["transport"] or "streamable_http",
            prefix=registry.tool_prefix(row.server_id),
            headers=headers,
            trusted=bool(row.trusted),
            tools_hash=row.tools_hash,
        ))
    # A refresh at run start saved new tokens (or marked a server to reconnect).
    await db.commit()
    return bundle


async def user_server_tool_keys(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """``server_id → tool keys`` of the user's non-builtin servers' approved tools."""
    entries = await registry.catalogue(db)
    out: dict[str, list[str]] = {}
    for row in await registry.user_rows(db, user_id):
        entry = entries.get(row.catalogue_id or "") if row.kind == registry.KIND_CATALOGUE else None
        if registry.is_builtin(row, entry):
            continue
        out[row.server_id] = [f"{row.server_id}/{tool['name']}" for tool in registry.approved_tools(row)]
    return out


def default_ask_first(tool_config: dict[str, Any], user_tool_keys: dict[str, list[str]]) -> dict[str, Any]:
    """``tool_config`` with "Ask first" on for every user-server tool the user has not chosen for.

    Plan 46: Ask first is on by default for a user-added server's tools. The
    agents gate only what ``approvals`` names, so the default is written into
    the run's ``approvals`` here; an explicit choice (either way) wins.
    """
    approvals = dict(tool_config.get("approvals") or {})
    for keys in user_tool_keys.values():
        for key in keys:
            approvals.setdefault(key, True)
    return {**tool_config, "approvals": approvals}


__all__ = [
    "BUILTIN_TAVILY",
    "AccessBundle",
    "CredentialsMissing",
    "ServerAccess",
    "build_bundle",
    "default_ask_first",
    "server_headers",
    "user_server_tool_keys",
]
