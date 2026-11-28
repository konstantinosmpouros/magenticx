"""The Plugins page's MCP servers (plan 39 B2/B3): the platform's catalog with your installed flag.

The catalog comes from the agents service (``GET /mcp/servers``), which alone
sees the live gateway tools; the ``installed`` flag comes from
``chat_db.user_mcp_servers``. Both directions are validated here: the upstream
body before it is merged (a malformed catalog is a 502, never a 500 or a leak),
and the response on the way out.
"""
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

#: A server id as the agents service derives it (the part of a tool key before
#: ``/``). Also the route's path pattern, so an id the catalog could never hold
#: is refused before any lookup.
MCP_SERVER_ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,63}$"


class McpServerToolOut(BaseModel):
    """One tool of an MCP server, with the category its hints put it in."""
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    key: str = Field(..., max_length=256)
    name: str = Field(..., max_length=256)
    description: str = ""
    category: Literal["read", "change", "destructive"] = "destructive"


class McpCatalogServer(BaseModel):
    """One server as the agents service lists it (no installed flag yet)."""
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    id: str = Field(..., pattern=MCP_SERVER_ID_PATTERN)
    name: str = Field(..., max_length=256)
    description: str = ""
    tools: list[McpServerToolOut] = Field(default_factory=list)


class McpCatalog(BaseModel):
    """``GET {agents}/mcp/servers``. ``available`` is false when the gateway
    could not be reached; ``servers`` is then whatever the agents service knew."""
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    available: bool = False
    servers: list[McpCatalogServer] = Field(default_factory=list)


class McpServerOut(McpCatalogServer):
    """One server on the Plugins page: the catalog entry plus whether you installed it."""

    installed: bool


class McpServersResponse(BaseModel):
    """``GET``/``PUT``/``DELETE /v1/plugins/{user_id}/mcp-servers[/{server_id}]``."""
    model_config = ConfigDict(populate_by_name=True)

    available: bool
    servers: list[McpServerOut] = Field(default_factory=list)
