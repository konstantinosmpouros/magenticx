"""What the builder reads: the node catalogue and the tools a Tool step may call.

``GET /workflows/catalog``: one entry per kind — label, group, description,
branches and the JSON Schema of its config (the builder renders its form from
it) — derived from the classes, so the catalogue can never disagree with what
the validator accepts.

``GET /workflows/tools``: the native tools a ``tool`` step may call, each with
its input JSON Schema, so the builder can offer a picker and the tool's own
arguments (required ones shown, optional ones added on demand). MCP tools are
not listed: every MCP server is one the owner added in the bridge, so its tools
are known only when a run opens it — a step naming one is resolved then.
``mcpAvailable`` is therefore always false ("MCP tools can't be listed here"),
which keeps a stored MCP step instead of flagging it as gone.
"""
from __future__ import annotations

from typing import Any

from harness.tools.registry import NATIVE_TOOLS, NativeToolContext
from harness.workflows.nodes import NODE_KINDS
from harness.workflows.nodes.tool import WORKFLOW_NATIVE_TOOLS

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
        })
    return entries


def tool_catalog() -> dict[str, Any]:
    """The tools a ``tool`` step may call: the allowed native ones. MCP tools
    are never listed here (see the module docstring), so ``mcpAvailable`` is
    false."""
    return {"mcpAvailable": False, "tools": _native_tools()}


__all__ = ["node_catalog", "tool_catalog"]
