"""The MCP access bundle: which MCP servers one run may open, with their credentials (plan 46 §2, §4.4).

Built per run from the **run owner's** registry rows and secrets — never from
client input — and sent to the agents service as the top-level ``mcp_access``
field of the ``/stream`` and ``/resume`` bodies, or as the answer of
``POST /v1/internal/credentials`` for background work. It holds live
credentials, so it is built in memory for one request body and nothing else:
never in the run config (``configurable`` / ``context`` are checkpointed),
Redis, the event log, a trial draft, a task row, a log line or a trace.

Which servers (contract §2): only the remote servers the user added to their
registry — a catalogue (vendor) pick or a custom server; the platform runs
none of its own. Every enabled one that is runnable
(``mcp_registry.runnable``: tested, not refused, no unreviewed tool change)
joins, with its URL, transport, tool prefix, ``web_search`` and
the approved ``tools_hash``, and its headers: ``Authorization: Bearer`` for a
token or an OAuth access token (refreshed first when it is about to expire),
the custom header for a header key.

``web_search`` marks a server that searches the web: the agents read only
such servers' tool results for citable sources (``[src:ID]``). A catalogue
server's flag is its entry's (set by migrations); a remote server's is the
user's choice on its row.

``disabled_tools`` (plan 51) names the server's own tools the user switched
off in Plugins for every agent: the agents service never binds them, in a
chat run, an async task or a workflow Tool step alike.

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
from engine.agents import connector_profiles as profiles
from engine.agents import mcp_oauth
from engine.agents import mcp_registry as registry

logger = get_logger(__name__)


@dataclass
class ServerAccess:
    """One server of a bundle. ``headers`` hold plaintext credentials: in memory only."""

    id: str
    kind: str
    url: str
    transport: str
    prefix: str
    headers: dict[str, str] = field(default_factory=dict, repr=False)
    tools_hash: str | None = None
    web_search: bool = False
    disabled_tools: list[str] = field(default_factory=list)
    #: A reviewed connector's tools that run without asking, and those that always ask (plan 53).
    read_tools: list[str] = field(default_factory=list)
    guarded_tools: list[str] = field(default_factory=list)

    def __repr__(self) -> str:
        return f"ServerAccess(id={self.id!r}, kind={self.kind!r}, headers=<{len(self.headers)} hidden>)"

    def wire(self) -> dict[str, Any]:
        """The agents' ``McpServerAccess`` shape."""
        return {
            "id": self.id, "kind": self.kind, "url": self.url,
            "transport": self.transport, "prefix": self.prefix,
            "headers": dict(self.headers), "tools_hash": self.tools_hash,
            "web_search": self.web_search, "disabled_tools": list(self.disabled_tools),
            # Only when there are any: an agents service from before them refuses an unknown field.
            **({"read_tools": list(self.read_tools)} if self.read_tools else {}),
            **({"guarded_tools": list(self.guarded_tools)} if self.guarded_tools else {}),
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


def web_search_of(row: UserMcpServerTable, entry: McpCatalogueEntryTable | None) -> bool:
    """Whether a server searches the web: a catalogue entry's own flag, else the user's choice on a remote row.

    A catalogue row's own column is ignored, so a user can never mark a vendor
    server (GitHub, Notion, …) as a source of citations.
    """
    if row.kind == registry.KIND_CATALOGUE:
        return bool(entry is not None and entry.web_search)
    return bool(row.web_search)


async def build_bundle(
    db: AsyncSession, user_id: str, *, run_id: str | None = None,
) -> AccessBundle | None:
    """The run owner's MCP access bundle (see the module doc).

    ``None`` when MCP is off on this bridge (no egress proxy): the run then
    carries no bundle and opens no MCP server. A refreshed OAuth token is
    saved, so the session is committed here.
    """
    if not settings.mcp.enabled:
        return None
    bundle = AccessBundle()
    entries = await registry.catalogue(db)
    rows = await registry.user_rows(db, user_id)
    for row in rows:
        entry = entries.get(row.catalogue_id or "") if row.kind == registry.KIND_CATALOGUE else None
        if not registry.runnable(row):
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
        names = [str(tool["name"]) for tool in registry.approved_tools(row)]
        withheld = profiles.withheld_tools(row, entry, registry.approved_tools(row))
        profile = profiles.profile_of(entry)
        bundle.servers.append(ServerAccess(
            id=row.server_id,
            kind=row.kind,
            url=url,
            transport=registry.snapshot_of(row)["transport"] or "streamable_http",
            prefix=registry.tool_prefix(row.server_id),
            headers=headers,
            tools_hash=row.tools_hash,
            web_search=web_search_of(row, entry),
            disabled_tools=sorted(withheld.union(registry.disabled_tools(row))),
            read_tools=[name for name in names if profile and profile.rule(name) == profiles.RULE_READ],
            guarded_tools=[name for name in names if profile and profile.rule(name) == profiles.RULE_GUARDED],
        ))
    # A refresh at run start saved new tokens (or marked a server to reconnect).
    await db.commit()
    return bundle


async def has_web_search_server(db: AsyncSession, user_id: str) -> bool:
    """Whether the user has a web search server a run could open (plan 06: ``/research``).

    The same rows :func:`build_bundle` would take — MCP on, runnable, with a
    URL, flagged web search — without opening a single secret. A server whose
    credential then fails to open is left out of that run, which the agents
    service checks again against the bundle it receives.
    """
    if not settings.mcp.enabled:
        return False
    entries = await registry.catalogue(db)
    for row in await registry.user_rows(db, user_id):
        entry = entries.get(row.catalogue_id or "") if row.kind == registry.KIND_CATALOGUE else None
        if registry.runnable(row) and registry.server_url(row, entry) and web_search_of(row, entry):
            return True
    return False


async def user_server_tool_keys(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """``server_id → tool keys`` of the user's servers' approved tools."""
    out: dict[str, list[str]] = {}
    for row in await registry.user_rows(db, user_id):
        out[row.server_id] = [f"{row.server_id}/{tool['name']}" for tool in registry.approved_tools(row)]
    return out


async def ask_first_tool_keys(db: AsyncSession, user_id: str) -> dict[str, list[str]]:
    """:func:`user_server_tool_keys` without the reads of a reviewed connector: "Ask first" is off for those."""
    entries = await registry.catalogue(db)
    out: dict[str, list[str]] = {}
    for row in await registry.user_rows(db, user_id):
        profile = profiles.profile_of(entries.get(row.catalogue_id or "")) if row.catalogue_id else None
        out[row.server_id] = [
            f"{row.server_id}/{tool['name']}" for tool in registry.approved_tools(row)
            if profile is None or profile.rule(str(tool["name"])) != profiles.RULE_READ
        ]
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
    "AccessBundle",
    "CredentialsMissing",
    "ServerAccess",
    "ask_first_tool_keys",
    "build_bundle",
    "default_ask_first",
    "has_web_search_server",
    "server_headers",
    "user_server_tool_keys",
    "web_search_of",
]
