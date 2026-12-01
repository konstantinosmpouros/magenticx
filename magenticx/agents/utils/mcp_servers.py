"""The built-in MCP servers, grouped for the Plugins page (plan 39 B, plan 46).

A person installs an MCP server as a whole, so the bridge needs the built-in
servers' tools grouped by server, each with a name and a sentence a person can
read, and each tool with the category the approval modes give it. This module
builds that view from the same manifest cache GET /tools serves — no second
MCP client, no second source of tool keys. A user's own servers are never
listed here: the bridge keeps them per user (plan 46 D).

Kept out of ``utils/mcp_tools.py`` because it needs the category mapping in
``harness.tools.approval_policy``, which itself imports from the ``utils``
package: importing it from ``mcp_tools`` (loaded by ``utils/__init__``) would
be an import cycle. Nothing in ``utils/__init__`` imports this module.
"""
from collections.abc import Iterable

from core.logging import get_logger
from core.settings import settings
from harness.tools.approval_policy import category_from_hints
from schema import McpServer, McpServersResponse, McpServerTool, ToolManifest
from utils.mcp_builtins import BUILTIN_SERVERS
from utils.mcp_tools import (
    MCPToolsClientError,
    build_tool_cache_key,
    get_cached_tool_manifests,
    list_mcp_tools,
)

logger = get_logger(__name__)

def group_mcp_servers(manifests: Iterable[ToolManifest]) -> list[McpServer]:
    """Group tool manifests into servers, sorted by name, each server's tools by name.

    A tool with no server id is left out: it cannot be installed per server. A
    server that is not a built-in one is shown by its id, with no description.
    """
    tools_by_server: dict[str, list[McpServerTool]] = {}
    for manifest in manifests:
        server_id = (manifest.server_id or "").strip()
        if not server_id:
            continue
        category = category_from_hints(manifest.read_only_hint, manifest.destructive_hint)
        tools_by_server.setdefault(server_id, []).append(McpServerTool(
            key=build_tool_cache_key(server_id, manifest.tool_name),
            name=manifest.tool_name,
            description=manifest.description,
            category=category.value,
        ))

    servers: list[McpServer] = []
    for server_id, tools in tools_by_server.items():
        builtin = BUILTIN_SERVERS.get(server_id)
        name, description = (builtin.name, builtin.description) if builtin else (server_id, "")
        tools.sort(key=lambda tool: tool.name.casefold())
        servers.append(McpServer(id=server_id, name=name, description=description, tools=tools))
    # Tie-break on the id so two servers sharing a display name keep a stable order.
    servers.sort(key=lambda server: (server.name.casefold(), server.id))
    return servers


async def list_mcp_servers() -> McpServersResponse:
    """The built-in MCP servers, or ``available=False`` when they cannot be read.

    Served from the manifest cache, filled once from the servers when it is
    cold (``force_refresh=False``, like GET /tools). MCP off on this deployment
    and servers that cannot be reached both answer ``available=False`` with no
    servers — the Plugins page shows that state, so it is never an error.
    """
    if not settings.mcp.enabled:
        logger.info(
            "mcp_servers_unavailable",
            "MCP is not enabled; no MCP servers to list",
            failure_reason="mcp_disabled",
        )
        return McpServersResponse(available=False, servers=[])

    manifests = get_cached_tool_manifests()
    if not manifests:
        try:
            await list_mcp_tools(force_refresh=False)
        except MCPToolsClientError:
            logger.warning(
                "mcp_servers_unavailable",
                "Could not read the built-in MCP servers to list them",
                failure_reason="servers_unavailable",
            )
            return McpServersResponse(available=False, servers=[])
        manifests = get_cached_tool_manifests()

    servers = group_mcp_servers(manifests)
    logger.info(
        "mcp_servers_listed",
        "Served the MCP servers",
        server_count=len(servers),
        tool_count=sum(len(server.tools) for server in servers),
    )
    return McpServersResponse(available=True, servers=servers)
