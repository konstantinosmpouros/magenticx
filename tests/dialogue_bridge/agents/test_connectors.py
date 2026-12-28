"""Connectors (plans 53 and 58): every server the user added, whichever way it signs in.

Pinned here:

* a reviewed sign-in, a free service and a server added by its URL follow one
  rule: their tools are on for every agent — in the agent's tool rows and in
  the run config — except one switched off for the agent or in Plugins;
* only a **catalogue** service signed in to with an account has access levels;
* "Read only" keeps the tools the service itself marks as reading;
* there is one switch: off reaches no run of any agent, and its sign-in is not
  even read.
"""
from __future__ import annotations

from typing import Any

import pytest

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from core.settings import settings
from engine.account import user_secrets
from engine.agents import connectors, mcp_access, mcp_registry, tool_prefs
from engine.agents.tools import user_server_tool_rows

TOOLS = [
    {"name": "search", "description": "", "read_only": True, "destructive": False, "schema_hash": "a"},
    {"name": "write", "description": "", "read_only": False, "destructive": True, "schema_hash": "b"},
]
NOTION = ["notion/search", "notion/write"]
ALL = {server: [f"{server}/search", f"{server}/write"] for server in ("exa", "notion", "r-mine")}


async def _server(session_factory, user_id: str, server_id: str, **overrides: Any) -> None:
    values = dict(user_id=user_id, server_id=server_id, kind="catalogue", catalogue_id=server_id, auth_type="oauth",
                  enabled=True, health="ok", tools_hash="ab" * 32,
                  tools_snapshot={"transport": "streamable_http", "tools": TOOLS})
    values.update(overrides)
    async with session_factory() as db:
        if values["catalogue_id"] and await db.get(McpCatalogueEntryTable, values["catalogue_id"]) is None:
            db.add(McpCatalogueEntryTable(
                id=values["catalogue_id"], kind="vendor_remote", display_name=server_id.title(), description="",
                url=f"https://mcp.{server_id}.example.com/mcp", auth_type=values["auth_type"], enabled=True))
            await db.flush()
        db.add(UserMcpServerTable(**values))
        await db.commit()


@pytest.fixture
async def servers(session_factory, seeded_user, monkeypatch):
    """Notion (signed in to), Exa (needs nothing) and an OAuth server added by its URL."""
    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    await _server(session_factory, seeded_user.id, "notion")
    await _server(session_factory, seeded_user.id, "exa", auth_type="none")
    await _server(session_factory, seeded_user.id, "r-mine", kind="remote", catalogue_id=None,
                  url="https://mine.example.com/mcp")
    async with session_factory() as db:
        for server_id in ("notion", "r-mine"):
            await user_secrets.put(db, user_id=seeded_user.id, value="at-1", hint=False,
                                   purpose=mcp_registry.oauth_purpose(server_id, mcp_registry.OAUTH_ACCESS))
        await db.commit()
    return seeded_user.id


async def test_every_server_is_a_connector_and_only_a_reviewed_sign_in_has_levels(servers, session_factory):
    async with session_factory() as db:
        rows = await mcp_registry.user_rows(db, servers)
        assert [row.server_id for row in rows if mcp_registry.has_access_levels(row)] == ["notion"]
        assert await connectors.connector_tool_keys(db, servers) == ALL


async def test_their_tools_are_on_for_every_agent(servers, session_factory):
    async with session_factory() as db:
        rows = await user_server_tool_rows(db, servers)
        await tool_prefs.set_enabled(db, servers, "omni", "exa/write", enabled=False, default_on=True)
        await db.commit()
        disabled, enabled, approvals = await tool_prefs.read_prefs(db, servers, "omni")
    assert {row["key"]: row["enabled"] for row in tool_prefs.apply_to_rows(rows, set(), set(), {})} == {
        key: True for keys in ALL.values() for key in keys}
    # One tool switched off for one agent is a stored choice; back on, it is the absence of one.
    assert (disabled, enabled, approvals) == ({"exa/write"}, set(), {})
    assert all(row["approval"] for row in rows)                       # "Ask first" is unchanged


async def test_a_choice_stored_when_servers_started_off_is_cleaned_when_touched(servers, session_factory):
    """An old per-agent "on" (before plan 58) says what is now the default: it changes nothing and goes away."""
    async with session_factory() as db:
        await tool_prefs.set_enabled(db, servers, "omni", "exa/search", enabled=True, default_on=False)
        await db.commit()
        assert (await tool_prefs.read_prefs(db, servers, "omni"))[1] == {"exa/search"}
        await tool_prefs.set_enabled(db, servers, "omni", "exa/search", enabled=True, default_on=True)
        await db.commit()
        assert await tool_prefs.read_prefs(db, servers, "omni") == (set(), set(), {})


async def test_the_run_config_carries_them(servers, session_factory):
    config = {"enabled": ["notion/search"], "disabled": ["exa/write", "notion/write"], "approvals": {}}
    async with session_factory() as db:
        keys = await connectors.connector_tool_keys(db, servers)
    on = connectors.switch_on(config, keys)
    # What one agent has off stays with it: the agents service takes it away after `enabled`.
    assert on["enabled"] == [key for keys in ALL.values() for key in keys] and on["disabled"] == ["exa/write", "notion/write"]


async def test_a_paused_or_changed_connector_and_a_tool_off_in_plugins_are_not_switched_on(servers, session_factory):
    async with session_factory() as db:
        row = await db.get(UserMcpServerTable, {"user_id": servers, "server_id": "notion"})
        row.disabled_tools = ["write"]
        await db.commit()
        assert await connectors.connector_tool_keys(db, servers) == {**ALL, "notion": ["notion/search"]}
        row.health = "auth_required"
        await db.commit()
        assert "notion" not in await connectors.connector_tool_keys(db, servers)


async def test_off_is_off_for_every_agent_and_every_chat(client, servers, mcp_session, session_factory, monkeypatch):
    """One switch, whichever menu it was pressed in: no agent has it and its sign-in is not even read."""
    opened: list[str] = []
    real = mcp_access.server_headers

    async def spy(db, user_id, row, *, reason):
        opened.append(row.server_id)
        return await real(db, user_id, row, reason=reason)

    monkeypatch.setattr(mcp_access, "server_headers", spy)
    off = await client.patch(f"/v1/plugins/{servers}/mcp-servers/notion", json={"enabled": False})
    assert off.status_code == 200 and off.json()["enabled"] is False
    async with session_factory() as db:
        assert "notion" not in await connectors.connector_tool_keys(db, servers)
        assert [s.id for s in (await mcp_access.build_bundle(db, servers)).servers] == ["exa", "r-mine"]
        assert not [r for r in await user_server_tool_rows(db, servers) if r["serverId"] == "notion"]
    assert "notion" not in opened


def test_an_agent_can_give_up_a_connectors_tool():
    """On for every agent by default; one agent's choice takes it from that agent only."""
    row = {"key": "notion/write", "kind": "mcp", "declared": False, "onByDefault": True, "approval": True}
    assert tool_prefs.on_by_default(row)
    assert [r["enabled"] for off in (set(), {"notion/write"}) for r in tool_prefs.apply_to_rows([row], off, set(), {})] == [
        True, False]


async def test_read_only_keeps_what_the_service_marks_as_reading_for_every_agent(
    client, servers, mcp_session, session_factory,
):
    """Without a profile of ours the service's own word takes tools away; silence counts as a change."""
    path = f"/v1/plugins/{servers}/mcp-servers/notion"
    async with session_factory() as db:
        row = await db.get(UserMcpServerTable, {"user_id": servers, "server_id": "notion"})
        row.tools_snapshot = {**row.tools_snapshot, "tools": [
            {"name": "search", "description": "", "read_only": True, "destructive": False},
            {"name": "write", "description": "", "read_only": False, "destructive": True},
            {"name": "silent", "description": ""}]}
        await db.commit()
    changed = await client.patch(path, json={"access": "read"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["oauth"]["access"] == "read" and [t["name"] for t in changed.json()["tools"]] == ["search"]
    async with session_factory() as db:
        assert (await connectors.connector_tool_keys(db, servers))["notion"] == ["notion/search"]
        [notion] = [s for s in (await mcp_access.build_bundle(db, servers)).servers if s.id == "notion"]
        assert notion.disabled_tools == ["silent", "write"]
        # Its word never lets a tool run unasked: that takes a review.
        assert notion.read_tools == []
        assert [r["name"] for r in await user_server_tool_rows(db, servers) if r["serverId"] == "notion"] == ["search"]
    back = await client.patch(path, json={"access": "write"})
    assert len(back.json()["tools"]) == 3
    # Only a reviewed sign-in has an access to choose.
    assert (await client.patch(path.replace("notion", "exa"), json={"access": "read"})).status_code == 422
