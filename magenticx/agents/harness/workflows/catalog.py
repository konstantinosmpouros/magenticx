"""What the builder reads: the node catalogue and the tools a Tool step may call.

``GET /workflows/catalog``: one entry per kind — label, group, description,
branches and the JSON Schema of its config (the builder renders its form from
it) — derived from the classes, so the catalogue can never disagree with what
the validator accepts.

``POST /workflows/tools`` (plan 50 R9): the tools a ``tool`` step may call,
each with its input JSON Schema, so the builder can offer a picker and the
tool's own arguments (required ones shown, optional ones added on demand) —
the native allowlist **and the tools of the owner's own MCP servers** (plan
46). The bridge sends the owner's MCP access bundle with the request, exactly
as for a chat run; the servers are opened from the owner's warm pool through
the ``mcp_gateway`` egress proxy, listed, and handed back. An MCP tool is listed
by its full name (``<server prefix>__<tool>``, ``utils.mcp_tool_names``), which
is what a step keeps, and its ``shortName`` when a chat calls it something
shorter (steps saved before may hold that one), with its server id and its
category from the server's hints (``read`` / ``change`` / ``destructive``; no
hints = destructive). Its description and schema are the
**server's** — untrusted data: shown to the owner, bounded in size, never
followed. ``mcpAvailable`` is true when at least one of the owner's servers
answered; ``servers`` says how each one went (``ok`` / ``failed`` /
``timeout`` …), so the picker can tell "no servers" from "a server is down".
``GET /workflows/tools`` stays for older callers: the native tools only.
"""
from __future__ import annotations

import json
from typing import Any

from harness.tools.approval_policy import category_of
from harness.tools.registry import NATIVE_TOOLS, NativeToolContext
from harness.workflows.nodes import NODE_KINDS
from harness.workflows.nodes.tool import WORKFLOW_NATIVE_TOOLS
from schema.mcp_access import McpAccessBundle
from utils.mcp_sessions import McpBoundTool, open_mcp_sessions
from utils.mcp_tool_names import full_name

#: Most MCP tools one catalogue lists (the bundle's servers together).
MAX_MCP_TOOLS = 500
#: A server's tool description is cut here (it is the server's text, not ours).
MAX_DESCRIPTION_CHARS = 1000
#: A server's input schema larger than this is replaced by a bare object schema.
MAX_SCHEMA_BYTES = 32 * 1024

#: A context only for reading a native tool's schema; the tool is never called.
_SCHEMA_CONTEXT = NativeToolContext(
    user_id="",
    agent_slug="workflow:catalog",
    conversation_id=None,
    use_memory=False,
    search_past_convs=True,
    interactive=False,
)


def node_catalog() -> list[dict[str, Any]]:
    """Every node kind, in catalogue order."""
    return [cls.catalog_entry() for cls in NODE_KINDS.values()]


def _native_tools() -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for name in sorted(WORKFLOW_NATIVE_TOOLS):
        defn = NATIVE_TOOLS.get(name)
        tool = defn.builder(_SCHEMA_CONTEXT) if defn is not None else None
        if tool is None:
            continue
        entries.append({
            "source": "native",
            "name": name,
            "server": None,
            "description": defn.description or getattr(tool, "description", "") or "",
            "inputSchema": tool.tool_call_schema.model_json_schema(),
            "category": category_of(name).value,
        })
    return entries


def _bounded_schema(schema: Any) -> dict[str, Any]:
    """A server's input schema as the builder gets it: an object, size-capped."""
    if not isinstance(schema, dict):
        return {"type": "object"}
    if len(json.dumps(schema, ensure_ascii=False, default=str).encode("utf-8")) > MAX_SCHEMA_BYTES:
        return {"type": "object"}
    return schema


def mcp_listing_entry(tool: Any, *, server_id: str | None, description: Any, schema: Any) -> dict[str, Any]:
    """One MCP tool as the picker (and ``workflow_options``) lists it:
    the server's description and schema bounded, never trusted."""
    return {
        "source": "mcp",
        "name": full_name(tool),
        "shortName": tool.name if tool.name != full_name(tool) else None,
        "server": server_id,
        "description": " ".join(str(description or "").split())[:MAX_DESCRIPTION_CHARS],
        "inputSchema": _bounded_schema(schema),
        "category": category_of(tool.name, tool).value,
    }


def _mcp_entry(entry: McpBoundTool) -> dict[str, Any]:
    """One of the owner's MCP tools as the picker lists it (server text bounded, never trusted)."""
    description = entry.definition.description or getattr(entry.tool, "description", "") or ""
    return mcp_listing_entry(entry.tool, server_id=entry.server_id, description=description,
                             schema=entry.definition.inputSchema)


def tool_catalog() -> dict[str, Any]:
    """The allowed native tools only (``GET /workflows/tools``, and the strict
    validator's native argument check): no MCP server is opened."""
    return {"mcpAvailable": False, "tools": _native_tools(), "servers": []}


async def owner_tool_catalog(owner_user_id: str, bundle: McpAccessBundle | None) -> dict[str, Any]:
    """The tools a ``tool`` step of this owner may call: the native allowlist
    plus every tool of the owner's MCP servers (``bundle``, from the bridge).
    Those that always ask in a chat too: a Tool step never asks.

    Opening a server that is down costs only that server's tools (its status
    says so); MCP off on this deployment, or no bundle, lists the native tools
    with ``mcpAvailable: false``.
    """
    native = _native_tools()
    if bundle is None or not bundle.servers:
        return {"mcpAvailable": False, "tools": native, "servers": []}
    async with open_mcp_sessions(bundle, owner=owner_user_id) as mcp_tools:
        listed = [_mcp_entry(entry) for entry in mcp_tools.entries][:MAX_MCP_TOOLS]
        servers = [{"id": server_id, "status": outcome} for server_id, outcome in mcp_tools.outcomes.items()]
        available = mcp_tools.available
    return {"mcpAvailable": available, "tools": native + listed, "servers": servers}


__all__ = ["mcp_listing_entry", "node_catalog", "owner_tool_catalog", "tool_catalog"]
