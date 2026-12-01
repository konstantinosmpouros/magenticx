"""MCP tool keys, and the process-wide catalogue of the BUILT-IN servers' tools.

Two things live here:

* **Tool keys.** Every MCP tool is known by ``server_id/tool_name`` — the key
  tool prefs, ``tool_config``, agent ``tools:`` and approval gates use. A run's
  tools carry their key in ``tool.metadata`` (``utils.mcp_sessions``), which
  :func:`get_tool_cache_key` reads; a bare name falls back to the built-in
  servers' table (``utils.mcp_builtins``).
* **The catalogue cache.** The Agents page (GET /tools, GET /mcp/servers),
  agent-spec validation and the workflow catalogue need the tools that exist
  before any run. That listing is the **built-in** servers' only (Tavily),
  opened through the same per-run code (``open_mcp_sessions`` with no bundle).
  A user's own servers never enter it: a process-wide cache would show one
  user's tool names to another. Which of a run's tools are MCP tools is
  therefore asked of the run (``BaseAgent.is_mcp_tool``), never of this cache.

A failed catalogue fetch is remembered for 30 s so a cold cache with Tavily
down does not make every Agents-page call wait out the connect timeout.
"""
import time
from collections.abc import Mapping
from typing import Any

from mcp import types

from core.logging import get_logger
from core.settings import settings
from schema import ToolManifest
from utils.mcp_builtins import BUILTIN_TOOL_SERVER, builtin_servers_configured
from utils.mcp_sessions import META_KEY, McpBoundTool, open_mcp_sessions

logger = get_logger(__name__)


class MCPToolsClientError(RuntimeError):
    """Raised when the built-in MCP servers' catalogue cannot be read."""


_MCP_TOOL_MANIFEST_CACHE: dict[str, ToolManifest] = {}
#: The definitions of the last successful fetch (the workflow builder reads
#: each tool's input schema from them), named as the model sees them.
_MCP_TOOL_DEFINITIONS: list[types.Tool] = []
#: After a failed catalogue fetch, fetches fail fast for this long (seconds).
#: Runs never consult it: each run opens its own sessions.
_FETCH_RETRY_AFTER_SECONDS = 30.0
#: ``time.monotonic()`` until which a fetch is not retried (0 = no failure).
_FETCH_FAILED_UNTIL: dict[str, float] = {}
#: The one key of ``_FETCH_FAILED_UNTIL``: the built-in catalogue.
_CATALOGUE = "builtin"


def build_tool_cache_key(server_id: str, tool_name: str) -> str:
    """The canonical ``server_id/tool_name`` key (just the name without a server)."""
    server = (server_id or "").strip()
    name = (tool_name or "").strip()
    return f"{server}/{name}" if server else name


def build_cache_key_from_tool_name(tool_name: str) -> str:
    """The key of a built-in server's tool from its bare name (else the name)."""
    name = (tool_name or "").strip()
    return build_tool_cache_key(BUILTIN_TOOL_SERVER.get(name, ""), name)


def get_tool_cache_key(tool: Any) -> str:
    """The key of a tool object: the one a run's MCP session stamped on it, else
    the built-in table's for its name (a prebuilt tool's key is its name)."""
    metadata = getattr(tool, "metadata", None)
    if isinstance(metadata, Mapping):
        key = metadata.get(META_KEY)
        if isinstance(key, str) and key:
            return key
    name = getattr(tool, "name", "")
    return build_cache_key_from_tool_name(name if isinstance(name, str) else str(name or ""))


def _manifest(entry: McpBoundTool) -> ToolManifest:
    """The UI manifest of one built-in tool."""
    definition = entry.definition
    schema = definition.inputSchema if isinstance(definition.inputSchema, dict) else {}
    properties = schema.get("properties")
    metadata = entry.tool.metadata or {}
    read_only = metadata.get("readOnlyHint")
    destructive = metadata.get("destructiveHint")
    return ToolManifest(
        server_id=entry.server_id,
        tool_name=entry.key.split("/", 1)[1],
        description=(definition.description or "").strip(),
        parameter_count=len(properties) if isinstance(properties, dict) else 0,
        read_only_hint=read_only if isinstance(read_only, bool) else None,
        destructive_hint=destructive if isinstance(destructive, bool) else None,
    )


def get_cached_tool_manifests_map() -> dict[str, ToolManifest]:
    """The cached manifests keyed by ``server_id/tool_name``."""
    return dict(_MCP_TOOL_MANIFEST_CACHE)


def get_cached_tool_manifests() -> list[ToolManifest]:
    """The cached manifests in deterministic order."""
    return list(_MCP_TOOL_MANIFEST_CACHE.values())


async def _fetch_builtin_tools() -> list[McpBoundTool]:
    """List the built-in servers' tools through a short-lived set of sessions.

    Fails (``MCPToolsClientError``) when no built-in server answered, and then
    fails fast for ``_FETCH_RETRY_AFTER_SECONDS``.
    """
    if time.monotonic() < _FETCH_FAILED_UNTIL.get(_CATALOGUE, 0.0):
        logger.info("mcp_tools_fetch_skipped", "MCP catalogue failed recently; not retrying yet")
        raise MCPToolsClientError("MCP catalogue failed recently; not retrying yet.")
    logger.info("mcp_tools_fetch_started", "MCP catalogue fetch started")
    async with open_mcp_sessions(None) as run_tools:
        entries = list(run_tools.entries)
        available = run_tools.available
    if not available:
        _FETCH_FAILED_UNTIL[_CATALOGUE] = time.monotonic() + _FETCH_RETRY_AFTER_SECONDS
        logger.warning("mcp_tools_fetch_failed", "No built-in MCP server could be read",
                       failure_reason="servers_unavailable", retry_after_seconds=_FETCH_RETRY_AFTER_SECONDS)
        raise MCPToolsClientError("Failed to list tools from the MCP servers.")
    _FETCH_FAILED_UNTIL.pop(_CATALOGUE, None)
    logger.info("mcp_tools_fetch_completed", "MCP catalogue fetch completed", tool_count=len(entries))
    return entries


async def list_mcp_tools(*, force_refresh: bool = False) -> list[types.Tool]:
    """Refresh the catalogue cache from the built-in servers; return their definitions.

    MCP off, or no built-in server configured, is an empty catalogue, not an
    error. With the cache warm (and no ``force_refresh``) nothing is fetched
    and ``[]`` comes back — callers read the cache.
    """
    if not settings.mcp.enabled:
        return []
    if settings.mcp.manifest_cache_enabled and _MCP_TOOL_MANIFEST_CACHE and not force_refresh:
        logger.info("mcp_tools_cache_hit", "Using cached MCP tool manifests", tool_count=len(_MCP_TOOL_MANIFEST_CACHE))
        return []
    if not builtin_servers_configured():
        return []
    entries = await _fetch_builtin_tools()
    definitions = [entry.definition for entry in entries]
    _MCP_TOOL_DEFINITIONS[:] = definitions
    if settings.mcp.manifest_cache_enabled:
        manifests = sorted(((entry.key, _manifest(entry)) for entry in entries), key=lambda item: item[0].lower())
        _MCP_TOOL_MANIFEST_CACHE.clear()
        _MCP_TOOL_MANIFEST_CACHE.update(manifests)
        logger.info("mcp_tools_cache_refreshed", "MCP tool manifest cache refreshed", tool_count=len(_MCP_TOOL_MANIFEST_CACHE))
    return definitions


async def mcp_tool_definitions() -> list[types.Tool] | None:
    """The built-in servers' tool definitions (name, description, input schema).

    Served from the last fetch when there is one, else fetched now. Empty when
    MCP is off on this deployment; ``None`` when the servers cannot be read.
    """
    if not settings.mcp.enabled:
        return []
    if not _MCP_TOOL_DEFINITIONS:
        try:
            await list_mcp_tools(force_refresh=True)
        except MCPToolsClientError:
            return None
    return list(_MCP_TOOL_DEFINITIONS)


async def known_mcp_tool_keys() -> frozenset[str] | None:
    """The built-in servers' tools as ``server/tool`` keys, for checking an agent spec.

    Empty when MCP is off (or no built-in server is configured); ``None`` when
    the catalogue could not be read, which the caller reports as "could not
    check" rather than as unknown tools.
    """
    if not settings.mcp.enabled or not builtin_servers_configured():
        return frozenset()
    if not _MCP_TOOL_MANIFEST_CACHE:
        try:
            await list_mcp_tools()
        except MCPToolsClientError:
            logger.warning(
                "mcp_tool_keys_unavailable",
                "Could not read the MCP catalogue to check an agent's tools",
                failure_reason="servers_unavailable",
            )
            return None
    if not _MCP_TOOL_MANIFEST_CACHE:
        return None
    return frozenset(f"{m.server_id}/{m.tool_name}" for m in _MCP_TOOL_MANIFEST_CACHE.values())
