"""GET /mcp/servers: the MCP servers the gateway offers, for the Plugins page (plan 39 B).

Pinned:

* tools are grouped by server id, keyed ``server/tool`` like everywhere else,
  and carry the approval-mode category of their server's hints;
* servers are sorted by display name, tools by name; a server missing from
  ``MCP_SERVER_INFO`` falls back to its id and an empty description;
* a tool with no server id is left out (it cannot be installed per server);
* a warm cache is served without asking the gateway;
* MCP off and a gateway that cannot be read both answer 200 with
  ``available: false`` and no servers — never an error;
* the route is internal only.
"""
from __future__ import annotations

import importlib
import logging

import pytest
from mcp import types


def _tool(name: str, *, read_only: bool | None = None, destructive: bool | None = None) -> types.Tool:
    """A raw gateway tool with the given hints (None = the server says nothing)."""
    annotations = None
    if read_only is not None or destructive is not None:
        annotations = types.ToolAnnotations(readOnlyHint=read_only, destructiveHint=destructive)
    return types.Tool(
        name=name,
        description=f"{name} description",
        inputSchema={"type": "object", "properties": {"q": {"type": "string"}}},
        annotations=annotations,
    )


#: What the fake gateway serves: two mapped servers, out of order, plus one
#: tool no server owns.
_GATEWAY_TOOLS = [
    _tool("tavily-search", read_only=True),
    _tool("search_papers", destructive=True),
    _tool("tavily-extract"),  # no hints → destructive
    _tool("download_paper", read_only=False, destructive=False),  # both false → change
    _tool("mystery_tool", read_only=True),  # unmapped → skipped
]


@pytest.fixture
def mcp_servers(agents_service):
    """The util module, resolved from the loaded service (not a stale copy)."""
    return importlib.import_module("utils.mcp_servers")


@pytest.fixture
def gateway(agents_service, mcp_servers, monkeypatch):
    """A fake gateway behind ``list_mcp_tools``: primes the real manifest cache.

    Counts calls so a test can tell a cache hit from a fetch.
    """
    state = {"calls": 0, "tools": list(_GATEWAY_TOOLS)}

    async def fake_list_mcp_tools(*, force_refresh: bool = False):
        assert force_refresh is False
        state["calls"] += 1
        agents_service.mcp_tools._prime_manifest_cache(state["tools"])
        return list(state["tools"])

    monkeypatch.setattr(mcp_servers, "list_mcp_tools", fake_list_mcp_tools)
    return state


async def test_servers_are_grouped_keyed_and_categorised(client, internal_headers, gateway):
    response = await client.get("/mcp/servers", headers=internal_headers)

    assert response.status_code == 200
    assert gateway["calls"] == 1
    assert response.json() == {
        "available": True,
        "servers": [
            {
                "id": "arxiv",
                "name": "arXiv",
                "description": "arXiv: search, download and read research papers.",
                "tools": [
                    {
                        "key": "arxiv/download_paper",
                        "name": "download_paper",
                        "description": "download_paper description",
                        "category": "change",
                    },
                    {
                        "key": "arxiv/search_papers",
                        "name": "search_papers",
                        "description": "search_papers description",
                        "category": "destructive",
                    },
                ],
            },
            {
                "id": "tavily",
                "name": "Tavily",
                "description": "Tavily web search: search, extract, crawl and map web pages.",
                "tools": [
                    {
                        "key": "tavily/tavily-extract",
                        "name": "tavily-extract",
                        "description": "tavily-extract description",
                        "category": "destructive",
                    },
                    {
                        "key": "tavily/tavily-search",
                        "name": "tavily-search",
                        "description": "tavily-search description",
                        "category": "read",
                    },
                ],
            },
        ],
    }


async def test_unmapped_tool_is_left_out(client, internal_headers, gateway):
    response = await client.get("/mcp/servers", headers=internal_headers)

    keys = [tool["key"] for server in response.json()["servers"] for tool in server["tools"]]
    assert "mystery_tool" not in keys
    assert all("/" in key for key in keys)


async def test_warm_cache_does_not_ask_the_gateway(client, internal_headers, gateway):
    first = await client.get("/mcp/servers", headers=internal_headers)
    second = await client.get("/mcp/servers", headers=internal_headers)

    assert gateway["calls"] == 1
    assert second.json() == first.json()


def test_unknown_server_falls_back_to_its_id(agents_service, mcp_servers):
    manifest = agents_service.schemas.ToolManifest
    servers = mcp_servers.group_mcp_servers([
        manifest(server_id="zeta", tool_name="b_tool", read_only_hint=True),
        manifest(server_id="tavily", tool_name="tavily-map", read_only_hint=True),
        manifest(server_id="zeta", tool_name="a_tool"),
        manifest(server_id="", tool_name="orphan", read_only_hint=True),
    ])

    assert [server.id for server in servers] == ["tavily", "zeta"]
    zeta = servers[1]
    assert (zeta.name, zeta.description) == ("zeta", "")
    assert [(tool.key, tool.category) for tool in zeta.tools] == [
        ("zeta/a_tool", "destructive"),
        ("zeta/b_tool", "read"),
    ]


async def test_gateway_failure_is_unavailable_not_an_error(
    client, agents_service, internal_headers, mcp_servers, monkeypatch, caplog
):
    async def failing_list_mcp_tools(*, force_refresh: bool = False):
        raise agents_service.mcp_tools.MCPToolsClientError("gateway unavailable")

    monkeypatch.setattr(mcp_servers, "list_mcp_tools", failing_list_mcp_tools)

    with caplog.at_level(logging.WARNING, logger="utils.mcp_servers"):
        response = await client.get("/mcp/servers", headers=internal_headers)

    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}
    events = [getattr(record, "event", None) for record in caplog.records]
    assert "mcp_servers_unavailable" in events


async def test_mcp_off_is_unavailable_without_a_gateway_call(
    client, agents_service, internal_headers, mcp_servers, monkeypatch
):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")

    async def must_not_fetch(*, force_refresh: bool = False):
        raise AssertionError("no gateway call when MCP is off")

    monkeypatch.setattr(mcp_servers, "list_mcp_tools", must_not_fetch)

    response = await client.get("/mcp/servers", headers=internal_headers)

    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}


async def test_route_is_internal_only(client, gateway):
    response = await client.get("/mcp/servers")

    assert response.status_code == 403
    assert gateway["calls"] == 0
