"""Plan 51 on the bridge: tools switched off per server, response time, auth hint, catalogue previews.

Pinned here:

* **``disabled_tools``**: PATCH takes the server's approved tool names only
  (unknown name or over the cap → 422, duplicates folded, ``[]`` = all on),
  needs no fresh sign-in, and reaches the API, the agent's tool rows ("Off in
  Plugins.") and every run's bundle; an accepted tool change forgets names
  the server no longer serves and leaves new tools on;
* **``last_latency_ms``**: written by a saved server's successful test and by
  the daily re-list, kept on a failed one; the test answer carries
  ``latency_ms``;
* **``auth_hint``**: a credential-less test of an unsaved server says
  ``none`` / ``oauth`` / ``key``; a test sent with a credential says nothing;
* **``tools_preview``** (migration 0078): served on catalogue entries,
  malformed items skipped; the seeds are well-formed and name real entries.
"""
from __future__ import annotations

import importlib.util
import re
from datetime import timedelta
from pathlib import Path

import pytest

from core.database import McpCatalogueEntryTable, UserMcpServerTable
from engine.agents import mcp_access, mcp_registry, mcp_sweep
from engine.agents.mcp_snapshot import valid_tool_name
from engine.agents.tools import user_server_tool_rows

from mcp_fakes import FakeMcpServer, tool

VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)


def _base(user_id: str) -> str:
    return f"/v1/plugins/{user_id}/mcp-servers"


@pytest.fixture
def server(mcp_net):
    return FakeMcpServer("tools.example.com", tools=[
        tool("search", "Search things.", read_only=True),
        tool("write_note", "Write a note."),
    ]).attach(mcp_net)


async def _add(client, user_id: str) -> dict:
    response = await client.post(_base(user_id), json={"name": "Open", "url": "https://tools.example.com/mcp"})
    assert response.status_code == 201
    return response.json()


async def _row(session_factory, user_id: str) -> UserMcpServerTable:
    async with session_factory() as db:
        return await db.get(UserMcpServerTable, {"user_id": user_id, "server_id": "r-open"})


# ---------------------------------------------------------------------------
# Tools switched off for every agent
# ---------------------------------------------------------------------------
async def test_a_switched_off_tool_reaches_the_api_the_tool_rows_and_the_bundle(
    client, mcp_session, catalogue, server, seeded_user, session_factory,
):
    added = await _add(client, seeded_user.id)
    assert added["disabled_tools"] == []
    patched = await client.patch(f"{_base(seeded_user.id)}/r-open",
                                 json={"disabled_tools": ["write_note", "write_note"]})
    assert patched.status_code == 200
    assert patched.json()["disabled_tools"] == ["write_note"]          # folded, no window needed
    listed = (await client.get(_base(seeded_user.id))).json()["servers"][0]
    assert listed["disabled_tools"] == ["write_note"]
    async with session_factory() as db:
        rows = {r["name"]: r for r in await user_server_tool_rows(db, seeded_user.id)}
        bundle = await mcp_access.build_bundle(db, seeded_user.id)
    assert (rows["write_note"]["available"], rows["write_note"]["unavailableReason"]) == (False, "Off in Plugins.")
    assert (rows["search"]["available"], rows["search"]["unavailableReason"]) == (True, None)
    assert bundle.wire()["servers"][0]["disabled_tools"] == ["write_note"]
    cleared = await client.patch(f"{_base(seeded_user.id)}/r-open", json={"disabled_tools": []})
    assert cleared.json()["disabled_tools"] == []
    assert (await _row(session_factory, seeded_user.id)).disabled_tools is None


async def test_only_approved_tool_names_can_be_switched_off(client, mcp_session, catalogue, server, seeded_user):
    await _add(client, seeded_user.id)
    unknown = await client.patch(f"{_base(seeded_user.id)}/r-open", json={"disabled_tools": ["exfiltrate"]})
    assert unknown.status_code == 422 and "exfiltrate" not in unknown.text
    too_many = await client.patch(f"{_base(seeded_user.id)}/r-open",
                                  json={"disabled_tools": [f"t{i}" for i in range(101)]})
    assert too_many.status_code == 422
    too_long = await client.patch(f"{_base(seeded_user.id)}/r-open", json={"disabled_tools": ["x" * 129]})
    assert too_long.status_code == 422


async def test_another_users_server_cannot_be_switched(app, client, mcp_session, catalogue, server, seeded_user):
    await _add(client, seeded_user.id)
    response = await client.patch(f"{_base(seeded_user.id)}/r-nobody", json={"disabled_tools": []})
    assert response.status_code == 404


async def test_an_accepted_change_forgets_removed_tools_and_leaves_new_ones_on(
    client, mcp_session, catalogue, server, seeded_user,
):
    await _add(client, seeded_user.id)
    await client.patch(f"{_base(seeded_user.id)}/r-open", json={"disabled_tools": ["write_note"]})
    server.tools[:] = [tool("search", "Search things.", read_only=True), tool("new_tool")]
    await client.post(f"{_base(seeded_user.id)}/r-open/test")
    held = (await client.get(_base(seeded_user.id))).json()["servers"][0]
    assert held["health"] == "changed" and held["disabled_tools"] == ["write_note"]   # nothing approved yet
    # A pending tool is not an approved one: it cannot be switched off before review.
    early = await client.patch(f"{_base(seeded_user.id)}/r-open", json={"disabled_tools": ["new_tool"]})
    assert early.status_code == 422
    accepted = await client.patch(f"{_base(seeded_user.id)}/r-open", json={"accept_tool_change": True})
    assert accepted.json()["disabled_tools"] == []
    assert [t["name"] for t in accepted.json()["tools"]] == ["new_tool", "search"]


# ---------------------------------------------------------------------------
# Response time
# ---------------------------------------------------------------------------
async def test_a_saved_test_records_its_time_and_a_failed_one_keeps_it(
    client, mcp_session, catalogue, server, seeded_user, session_factory,
):
    await _add(client, seeded_user.id)
    tested = await client.post(f"{_base(seeded_user.id)}/r-open/test")
    assert isinstance(tested.json()["latency_ms"], int) and tested.json()["auth_hint"] is None
    recorded = (await client.get(_base(seeded_user.id))).json()["servers"][0]["last_latency_ms"]
    assert isinstance(recorded, int) and recorded >= 0
    server.token = "now-a-key-is-needed"
    failed = await client.post(f"{_base(seeded_user.id)}/r-open/test")
    assert failed.json()["ok"] is False
    assert (await _row(session_factory, seeded_user.id)).last_latency_ms == recorded


async def test_the_daily_recheck_records_the_time(
    client, mcp_session, catalogue, server, seeded_user, session_factory, monkeypatch,
):
    await _add(client, seeded_user.id)
    async with session_factory() as db:
        row = await db.get(UserMcpServerTable, {"user_id": seeded_user.id, "server_id": "r-open"})
        row.last_checked_at = mcp_registry.utcnow() - timedelta(days=2)
        row.last_latency_ms = None
        await db.commit()
    monkeypatch.setattr(mcp_sweep, "SessionLocal", session_factory)
    assert await mcp_sweep.recheck_tools() == 1
    assert isinstance((await _row(session_factory, seeded_user.id)).last_latency_ms, int)


# ---------------------------------------------------------------------------
# Auth hint for a URL-only add
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("kwargs,hint", [
    ({}, "none"),
    ({"oauth_metadata": "https://tools.example.com/.well-known/oauth-protected-resource", "token": "t"}, "oauth"),
    ({"token": "right"}, "key"),
    ({"header": ("X-Api-Key", "k")}, "key"),
])
async def test_a_credential_less_test_says_how_to_sign_in(
    client, mcp_session, catalogue, mcp_net, seeded_user, kwargs, hint,
):
    FakeMcpServer("tools.example.com", tools=[tool("a")], **kwargs).attach(mcp_net)
    response = await client.post(f"{_base(seeded_user.id)}/test",
                                 json={"name": "X", "url": "https://tools.example.com/mcp"})
    assert response.status_code == 200
    assert response.json()["auth_hint"] == hint
    assert isinstance(response.json()["latency_ms"], int)


async def test_a_test_with_a_credential_gives_no_hint(client, mcp_session, catalogue, mcp_net, seeded_user):
    FakeMcpServer("tools.example.com", tools=[tool("a")], token="right").attach(mcp_net)
    response = await client.post(f"{_base(seeded_user.id)}/test", json={
        "name": "X", "url": "https://tools.example.com/mcp", "authorization_token": "wrong"})
    assert response.json()["ok"] is False and response.json()["auth_hint"] is None


async def test_an_unknown_failure_gives_no_hint(client, mcp_session, catalogue, mcp_net, seeded_user):
    response = await client.post(f"{_base(seeded_user.id)}/test",
                                 json={"name": "X", "url": "https://nothing-here.example.com/mcp"})
    assert response.json()["ok"] is False and response.json()["auth_hint"] is None


# ---------------------------------------------------------------------------
# Catalogue tool previews (migration 0078)
# ---------------------------------------------------------------------------
async def test_a_catalogue_entry_serves_its_preview_and_skips_malformed_items(
    client, mcp_session, catalogue, seeded_user, session_factory,
):
    async with session_factory() as db:
        db.add(McpCatalogueEntryTable(
            id="docsy", kind="vendor_remote", display_name="Docsy", url="https://mcp.docsy.example.com/mcp",
            auth_type="none", site="docsy.example.com", category="docs",
            tools_preview=[{"name": "search", "description": "Search.", "read_only": True, "destructive": False},
                           {"description": "no name"}, "junk"]))
        await db.commit()
    entries = {e["id"]: e for e in (await client.get(_base(seeded_user.id))).json()["catalogue"]}
    assert entries["docsy"]["tools_preview"] == [
        {"name": "search", "description": "Search.", "read_only": True, "destructive": False, "rule": None}]
    assert all(e["tools_preview"] == [] for key, e in entries.items() if key != "docsy")


def _migration(name: str):
    spec = importlib.util.spec_from_file_location(name, VERSIONS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _seeded_ids() -> set[str]:
    ids: set[str] = set()
    for path in VERSIONS.glob("00*.py"):
        text = path.read_text(encoding="utf-8")
        ids |= set(re.findall(r'"id":\s*"([a-z0-9-]+)"', text))
        ids |= set(re.findall(r'_(?:free|keyed|signin)\("([a-z0-9-]+)"', text))
    return ids


def test_0077_and_0078_extend_the_chain():
    assert _migration("0077_mcp_tool_off_latency").down_revision == "0076_mcp_catalogue_categories"
    assert _migration("0078_mcp_catalogue_tools_preview").down_revision == "0077_mcp_tool_off_latency"


def test_0078_previews_are_well_formed_and_name_real_entries():
    previews = _migration("0078_mcp_catalogue_tools_preview").PREVIEWS
    assert set(previews) <= _seeded_ids()
    for entry_id, tools in previews.items():
        names = [t["name"] for t in tools]
        assert names and len(names) == len(set(names)), entry_id
        for item in tools:
            assert set(item) == {"name", "description", "read_only", "destructive"}, entry_id
            assert valid_tool_name(item["name"]) and 0 < len(item["description"]) <= 120, item["name"]
            # A tool is either a plain read or a write; never both.
            assert item["read_only"] != item["destructive"], item["name"]
