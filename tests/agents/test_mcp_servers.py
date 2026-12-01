"""GET /mcp/servers: the built-in MCP servers, for the Plugins page (plan 39 B, plan 46).

Pinned:

* tools are grouped by server id, keyed ``server/tool`` like everywhere else,
  and carry the approval-mode category of their server's hints;
* servers are sorted by display name, tools by name; a server that is not a
  built-in one falls back to its id and an empty description;
* a tool with no server id is left out (it cannot be installed per server);
* a warm cache is served without opening a session;
* MCP off and built-in servers that cannot be read both answer 200 with
  ``available: false`` and no servers — never an error;
* the route is internal only.
"""
from __future__ import annotations

import importlib
import logging

import pytest


def _manifests(agents_service):
    """What the built-in catalogue holds after a fetch, out of order, plus one
    tool no server owns."""
    manifest = agents_service.schemas.ToolManifest

    def tool(name, server="tavily", **hints):
        return manifest(server_id=server, tool_name=name, description=f"{name} description", **hints)

    return [
        tool("tavily-search", read_only_hint=True),
        tool("tavily-crawl", destructive_hint=True),
        tool("tavily-extract"),  # no hints → destructive
        tool("tavily-map", read_only_hint=False, destructive_hint=False),  # both false → change
        tool("mystery_tool", server="", read_only_hint=True),  # no server → skipped
    ]


@pytest.fixture
def mcp_servers(agents_service):
    """The util module, resolved from the loaded service (not a stale copy)."""
    return importlib.import_module("utils.mcp_servers")


@pytest.fixture
def gateway(agents_service, mcp_servers, monkeypatch):
    """A fake catalogue fetch behind ``list_mcp_tools``: primes the real manifest cache.

    Counts calls so a test can tell a cache hit from a fetch.
    """
    state = {"calls": 0}
    cache = agents_service.mcp_tools._MCP_TOOL_MANIFEST_CACHE

    async def fake_list_mcp_tools(*, force_refresh: bool = False):
        assert force_refresh is False
        state["calls"] += 1
        for item in _manifests(agents_service):
            cache[f"{item.server_id}/{item.tool_name}" if item.server_id else item.tool_name] = item
        return []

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
                "id": "tavily",
                "name": "Tavily",
                "description": "Tavily web search: search, extract, crawl and map web pages.",
                "tools": [
                    {
                        "key": "tavily/tavily-crawl",
                        "name": "tavily-crawl",
                        "description": "tavily-crawl description",
                        "category": "destructive",
                    },
                    {
                        "key": "tavily/tavily-extract",
                        "name": "tavily-extract",
                        "description": "tavily-extract description",
                        "category": "destructive",
                    },
                    {
                        "key": "tavily/tavily-map",
                        "name": "tavily-map",
                        "description": "tavily-map description",
                        "category": "change",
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


async def test_warm_cache_opens_no_session(client, internal_headers, gateway):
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


async def test_unreadable_servers_are_unavailable_not_an_error(
    client, agents_service, internal_headers, mcp_servers, monkeypatch, caplog
):
    async def failing_list_mcp_tools(*, force_refresh: bool = False):
        raise agents_service.mcp_tools.MCPToolsClientError("servers unavailable")

    monkeypatch.setattr(mcp_servers, "list_mcp_tools", failing_list_mcp_tools)

    with caplog.at_level(logging.WARNING, logger="utils.mcp_servers"):
        response = await client.get("/mcp/servers", headers=internal_headers)

    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}
    events = [getattr(record, "event", None) for record in caplog.records]
    assert "mcp_servers_unavailable" in events


async def test_mcp_off_is_unavailable_without_an_mcp_call(
    client, agents_service, internal_headers, mcp_servers, monkeypatch
):
    monkeypatch.setattr(agents_service.settings_module.settings.mcp, "mcp_gateway_url", "")

    async def must_not_fetch(*, force_refresh: bool = False):
        raise AssertionError("no MCP call when MCP is off")

    monkeypatch.setattr(mcp_servers, "list_mcp_tools", must_not_fetch)

    response = await client.get("/mcp/servers", headers=internal_headers)

    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}


async def test_route_is_internal_only(client, gateway):
    response = await client.get("/mcp/servers")

    assert response.status_code == 403
    assert gateway["calls"] == 0
