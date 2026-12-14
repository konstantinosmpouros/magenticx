"""The owner's MCP tools as a listing for ``workflow_tools``, never as callables.

The builder may name an MCP tool in a Tool step, so it needs to see what the
owner has; it must never call one. The live tools handed to the agent are
turned into plain catalogue entries here and none of them is bound.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from harness.workflows.catalog import mcp_listing_entry
from utils.mcp_sessions import META_SERVER

#: Most MCP tools the builder lists for ``workflow_tools`` (R9's cap).
MAX_LISTED_MCP_TOOLS = 500


def _input_schema(tool: Any) -> dict[str, Any] | None:
    """The tool's JSON input schema, from ``args_schema`` or its call schema model."""
    schema = getattr(tool, "args_schema", None)
    if isinstance(schema, dict):
        return schema
    model = getattr(tool, "tool_call_schema", None)
    return model.model_json_schema() if hasattr(model, "model_json_schema") else None


def mcp_tool_listing(live_tools: Sequence[Any]) -> list[dict[str, Any]]:
    """Catalogue entries for at most :data:`MAX_LISTED_MCP_TOOLS` of the owner's MCP tools."""
    listing = []
    for tool in list(live_tools)[:MAX_LISTED_MCP_TOOLS]:
        metadata = getattr(tool, "metadata", None) or {}
        server_id = metadata.get(META_SERVER) if isinstance(metadata, Mapping) else None
        listing.append(mcp_listing_entry(
            tool, server_id=server_id, description=getattr(tool, "description", ""), schema=_input_schema(tool),
        ))
    return listing


__all__ = ["MAX_LISTED_MCP_TOOLS", "mcp_tool_listing"]
