"""The built-in MCP servers: platform-run and platform-paid (plan 46 §4.3).

Only Tavily today, through its official remote server
(``https://mcp.tavily.com/mcp/``, streamable HTTP) with the platform key. A
built-in server appears in a run's bundle by id only (``{"id": "tavily",
"kind": "builtin"}``); its URL and credentials come from this service's own
settings, so the bridge never holds the platform key.

**Tool names stay stable.** Citation extractors (plan 42), ``user_agent_tool_prefs``
rows, agent definitions and workflow specs are keyed on the names the old
Docker MCP Gateway served (``tavily-search``, …). The remote server spells
them with underscores (``tavily_search``), so :attr:`BuiltinServer.tool_names`
maps each served name to today's: the model, the keys and the extractors keep
seeing ``tavily-search``, while the session still calls the server by the name
it serves. A served tool missing from the table keeps its own name.

The platform key goes in an ``Authorization: Bearer`` header, which Tavily's
remote server accepts — never in the URL (no ``?tavilyApiKey=``), so no URL
this service builds or logs carries it.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from types import MappingProxyType

from core.settings import settings


@dataclass(frozen=True)
class BuiltinServer:
    """One built-in MCP server: identity, display text, and how to reach it."""

    id: str
    name: str
    description: str
    #: The server's URL, from settings ("" when not configured).
    url: Callable[[], str]
    #: The session's headers, from settings (holds the platform key).
    headers: Callable[[], dict[str, str]]
    #: Whether URL and key are both configured.
    configured: Callable[[], bool]
    #: served tool name -> the stable name the platform uses.
    tool_names: Mapping[str, str] = field(default_factory=lambda: MappingProxyType({}))

    def stable_name(self, served: str) -> str:
        """The platform's name for a tool this server serves as ``served``."""
        return self.tool_names.get(served, served)


def _tavily_headers() -> dict[str, str]:
    """The Tavily session's one header: the platform key as a bearer token."""
    return {"Authorization": f"Bearer {settings.mcp.tavily_api_key.get_secret_value()}"}


TAVILY = BuiltinServer(
    id="tavily",
    name="Tavily",
    description="Tavily web search: search, extract, crawl and map web pages.",
    url=lambda: settings.mcp.tavily_mcp_url.strip(),
    headers=_tavily_headers,
    configured=lambda: settings.mcp.tavily_configured,
    tool_names=MappingProxyType({
        "tavily_search": "tavily-search",
        "tavily_extract": "tavily-extract",
        "tavily_crawl": "tavily-crawl",
        "tavily_map": "tavily-map",
        "tavily_research": "tavily-research",
    }),
)

#: Every built-in server, by id.
BUILTIN_SERVERS: Mapping[str, BuiltinServer] = MappingProxyType({TAVILY.id: TAVILY})

#: stable tool name -> built-in server id, for a key from a bare name.
BUILTIN_TOOL_SERVER: Mapping[str, str] = MappingProxyType({
    stable: server.id for server in BUILTIN_SERVERS.values() for stable in server.tool_names.values()
})


def builtin_servers_configured() -> bool:
    """Whether any built-in server can be opened on this deployment."""
    return any(server.configured() for server in BUILTIN_SERVERS.values())


__all__ = ["BUILTIN_SERVERS", "BUILTIN_TOOL_SERVER", "TAVILY", "BuiltinServer", "builtin_servers_configured"]
