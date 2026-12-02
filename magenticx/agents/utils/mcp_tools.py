"""MCP tool keys: how a tool is named in prefs, gates and agent definitions.

Every MCP tool is known by ``server_id/tool_name`` — the key tool prefs,
``tool_config``, agent ``tools:`` and approval gates use. A run's tools carry
their key in ``tool.metadata`` (stamped by ``utils.mcp_sessions`` when the
run's sessions open), which :func:`get_tool_cache_key` reads.

There is no process-wide MCP catalogue: every MCP server is one a user added
to their own registry in the bridge, so its tools exist only inside the run
whose access bundle names it. Anything about a run's MCP tools — which exist,
which come from a web search server and so cite
(``BaseAgent.is_web_search_tool``) — is asked of that run.
"""
from collections.abc import Mapping
from typing import Any

from utils.mcp_sessions import META_KEY


def build_tool_cache_key(server_id: str, tool_name: str) -> str:
    """The canonical ``server_id/tool_name`` key (just the name without a server)."""
    server = (server_id or "").strip()
    name = (tool_name or "").strip()
    return f"{server}/{name}" if server else name


def get_tool_cache_key(tool: Any) -> str:
    """The key of a tool object: the one a run's MCP session stamped on it, else
    its own name (a prebuilt tool's key is its name)."""
    metadata = getattr(tool, "metadata", None)
    if isinstance(metadata, Mapping):
        key = metadata.get(META_KEY)
        if isinstance(key, str) and key:
            return key
    name = getattr(tool, "name", "")
    return build_tool_cache_key("", name if isinstance(name, str) else str(name or ""))
