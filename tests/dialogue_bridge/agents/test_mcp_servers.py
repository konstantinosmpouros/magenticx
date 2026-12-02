"""The built-in MCP server and plan 39's filters on the plan 46 registry.

Pinned here:

* **the list** shows the built-in Tavily server with its live tools from the
  agents service (``GET /mcp/servers``, with the internal-service headers),
  degrading to no tools when that service cannot say, and the catalogue with
  each entry's ``added`` flag;
* plan 39's **``PUT /mcp-servers/{id}``** shortcut still adds a secret-free
  catalogue server (idempotent; an id the catalogue does not list is a 404);
* a server id outside the pattern is refused before any lookup;
* **removing** the built-in server keeps its per-agent choices (they come
  back with it), and the built-in can only be switched on or off;
* **an agent's tool rows** hide an undeclared tool of a server not added and
  keep a declared one with ``serverInstalled: false`` (Q6);
* **a run's** ``tool_config.enabled`` drops the keys of servers not added;
* migration 0055 still sits in the single-head chain.
"""
from __future__ import annotations

import asyncio
import re
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import select

import engine.inference.runs.finish as run_finish
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start_module
from core.database import UserAgentToolPrefTable, UserMcpServerTable
from engine.agents.mcp_servers import filter_tool_config, filter_tool_rows
from engine.agents.tool_prefs import STATE_ENABLED
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn

VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)

CATALOG = {
    "available": True,
    "servers": [
        {"id": "tavily", "name": "Tavily", "description": "Web search.",
         "tools": [{"key": "tavily/tavily-search", "name": "tavily-search", "description": "Search the web.",
                    "category": "read"}]},
    ],
}

TOOL_ROWS = [
    {"key": "write_file", "name": "write_file", "kind": "builtin", "group": "Filesystem",
     "declared": True, "enabled": True, "approval": True, "approvalLocked": False},
    {"key": "tavily/tavily-search", "name": "tavily-search", "kind": "mcp", "group": "tavily",
     "declared": True, "enabled": True, "approval": False, "approvalLocked": False},
    {"key": "tavily/tavily-extract", "name": "tavily-extract", "kind": "mcp", "group": "tavily",
     "declared": False, "enabled": False, "approval": False, "approvalLocked": False},
]


def _route(user_id: str, server_id: str | None = None) -> str:
    base = f"/v1/plugins/{user_id}/mcp-servers"
    return base if server_id is None else f"{base}/{server_id}"


@pytest.fixture
def catalog(agents_service):
    agents_service.on("GET", "/mcp/servers", httpx.Response(200, json=CATALOG))
    return agents_service


async def _install(session_factory, user_id: str, *server_ids: str) -> None:
    async with session_factory() as s:
        s.add_all([UserMcpServerTable(user_id=user_id, server_id=sid, kind="catalogue", catalogue_id=sid,
                                      display_name=sid.title(), health="ok") for sid in server_ids])
        await s.commit()


async def _installed(session_factory, user_id: str) -> list[str]:
    async with session_factory() as s:
        rows = await s.execute(select(UserMcpServerTable.server_id).where(UserMcpServerTable.user_id == user_id))
        return sorted(rows.scalars().all())


# ---------------------------------------------------------------------------
# The list and the built-in server
# ---------------------------------------------------------------------------
async def test_the_list_shows_the_builtin_with_its_live_tools_and_the_catalogue(
    client, catalog, catalogue, mcp_session, session_factory, seeded_user
):
    await _install(session_factory, seeded_user.id, "tavily")

    response = await client.get(_route(seeded_user.id))

    assert response.status_code == 200
    body = response.json()
    [tavily] = body["servers"]
    assert (tavily["id"], tavily["kind"], tavily["catalogue_id"], tavily["url"]) == ("tavily", "builtin", "tavily", None)
    assert tavily["tools"] == [{"name": "tavily-search", "description": "Search the web.",
                                "read_only": True, "destructive": False}]
    assert {entry["id"]: entry["added"] for entry in body["catalogue"]} == {
        "tavily": True, "github": False, "notion": False}
    [call] = catalog.called("GET", "/mcp/servers")
    assert call.headers.get("X-Internal-Proxy-Secret")


async def test_the_builtin_tools_degrade_to_none_when_the_agents_service_cannot_say(
    client, agents_service, catalogue, mcp_session, session_factory, seeded_user
):
    def down(request):
        raise httpx.ConnectError("refused", request=request)

    agents_service.on("GET", "/mcp/servers", down)
    await _install(session_factory, seeded_user.id, "tavily")
    response = await client.get(_route(seeded_user.id))
    assert response.status_code == 200
    assert response.json()["servers"][0]["tools"] == []


async def test_put_adds_a_secret_free_catalogue_server_idempotently(
    client, catalog, catalogue, mcp_session, session_factory, seeded_user
):
    first = await client.put(_route(seeded_user.id, "tavily"))
    again = await client.put(_route(seeded_user.id, "tavily"))

    assert first.status_code == 200 and again.status_code == 200
    assert [s["id"] for s in again.json()["servers"]] == ["tavily"]
    assert await _installed(session_factory, seeded_user.id) == ["tavily"]


async def test_a_server_the_catalogue_does_not_list_is_a_404(client, catalogue, mcp_session, session_factory, seeded_user):
    response = await client.put(_route(seeded_user.id, "arxiv"))

    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "not_found"
    assert await _installed(session_factory, seeded_user.id) == []


@pytest.mark.parametrize("bad", ["Tavily", "-leading-dash", "a" * 65, "has.dot"])
async def test_a_server_id_outside_the_pattern_is_refused_before_any_lookup(
    client, agents_service, mcp_session, seeded_user, bad
):
    assert (await client.put(_route(seeded_user.id, bad))).status_code == 422
    assert (await client.delete(_route(seeded_user.id, bad))).status_code == 422
    assert (await client.patch(_route(seeded_user.id, bad), json={"enabled": False})).status_code == 422
    assert agents_service.calls == []


async def test_removing_the_builtin_keeps_your_tool_choices_for_when_it_is_added_back(
    client, catalog, catalogue, mcp_session, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "tavily")
    async with session_factory() as s:
        s.add(UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                     tool_key="tavily/tavily-extract", state=STATE_ENABLED))
        await s.commit()

    assert (await client.delete(_route(seeded_user.id, "tavily"))).status_code == 204
    assert (await client.delete(_route(seeded_user.id, "tavily"))).status_code == 204

    async with session_factory() as s:
        kept = (await s.execute(select(UserAgentToolPrefTable.tool_key, UserAgentToolPrefTable.state))).all()
    assert [tuple(row) for row in kept] == [("tavily/tavily-extract", STATE_ENABLED)]
    assert await _installed(session_factory, seeded_user.id) == []


async def test_the_builtin_can_only_be_switched_on_or_off(
    client, catalog, catalogue, mcp_session, session_factory, seeded_user
):
    await _install(session_factory, seeded_user.id, "tavily")
    off = await client.patch(_route(seeded_user.id, "tavily"), json={"enabled": False})
    trust = await client.patch(_route(seeded_user.id, "tavily"), json={"trusted": True})
    assert off.status_code == 200 and off.json()["enabled"] is False
    assert trust.status_code == 422


# ---------------------------------------------------------------------------
# An agent's tool rows
# ---------------------------------------------------------------------------
@pytest.fixture
def tools_upstream(agents_service, seeded_user, seeded_agent):
    agents_service.on(
        "GET", f"/agents/{seeded_user.id}/{seeded_agent.slug}/tools",
        httpx.Response(200, json={"agentSlug": seeded_agent.slug, "tools": TOOL_ROWS}),
    )
    return agents_service


def _flags(response) -> dict[str, Any]:
    return {row["key"]: row["serverInstalled"] for row in response.json()["tools"]}


async def test_an_absent_servers_undeclared_tools_are_hidden_and_declared_ones_kept(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    response = await client.get(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools")

    assert response.status_code == 200
    # Not added: the builtin stays, the declared Tavily tool stays (Q6) and
    # says its server is not added; the undeclared one is gone.
    assert _flags(response) == {"write_file": None, "tavily/tavily-search": False}

    await _install(session_factory, seeded_user.id, "tavily")
    response = await client.get(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools")

    assert _flags(response) == {"write_file": None, "tavily/tavily-search": True, "tavily/tavily-extract": True}


async def test_switching_on_a_hidden_tool_is_a_404_like_an_unknown_one(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    base = f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools"

    single = await client.post(f"{base}/enabled", json={"toolKey": "tavily/tavily-extract", "enabled": True})
    batch = await client.put(f"{base}/enabled", json={"toolKeys": ["tavily/tavily-extract"], "enabled": True})
    gate = await client.put(f"{base}/approvals", json={"approvals": {"tavily/tavily-extract": True}})

    assert [single.status_code, batch.status_code, gate.status_code] == [404, 404, 404]
    async with session_factory() as s:
        assert (await s.execute(select(UserAgentToolPrefTable))).scalars().all() == []


async def test_once_added_the_tool_can_be_switched_on(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "tavily")

    response = await client.post(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools/enabled",
                                 json={"toolKey": "tavily/tavily-extract", "enabled": True})

    assert response.status_code == 200
    row = next(r for r in response.json()["tools"] if r["key"] == "tavily/tavily-extract")
    assert row["enabled"] is True and row["serverInstalled"] is True


def test_the_row_filter_reads_the_server_from_the_key():
    rows = [{"key": "tavily/x", "kind": "mcp", "declared": False},
            {"key": "plain", "kind": "mcp", "declared": False},
            {"key": "read_file", "kind": "builtin"}]
    # A key without a server cannot belong to an absent one: kept, no flag.
    assert filter_tool_rows(rows, set()) == [
        {"key": "plain", "kind": "mcp", "declared": False, "serverInstalled": None},
        {"key": "read_file", "kind": "builtin", "serverInstalled": None},
    ]


def test_the_config_filter_drops_only_enabled_keys_of_absent_servers():
    config = {"enabled": ["r-mine/search", "tavily/tavily-extract"],
              "disabled": ["r-mine/write"], "approvals": {"r-mine/read": True}}

    assert filter_tool_config(config, {"tavily"}) == {
        "enabled": ["tavily/tavily-extract"],
        "disabled": ["r-mine/write"],
        "approvals": {"r-mine/read": True},
    }


# ---------------------------------------------------------------------------
# The run's tool_config
# ---------------------------------------------------------------------------
class _Upstream:
    def __init__(self) -> None:
        self.payloads: list[dict[str, Any]] = []

    async def stream(self, manager, run_id, run_meta, runtime, agent_url, request_payload) -> str:
        self.payloads.append(request_payload)
        return "completed"


@pytest.fixture
def run_upstream(monkeypatch, session_factory, seeded_agent):
    fake = _Upstream()

    async def _do_stream(self, *args):
        return await fake.stream(self, *args)

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(run_manager.InferenceRunManager, "_do_stream", _do_stream)
    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)
    for run_module in (run_finish, run_manager, run_records, run_stream):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)
    return fake


async def test_a_run_never_carries_an_absent_servers_tools(
    run_upstream, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "tavily")
    async with session_factory() as s:
        s.add_all([
            UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                   tool_key="tavily/tavily-extract", state=STATE_ENABLED),
            UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                   tool_key="r-gone/search", state=STATE_ENABLED),
        ])
        await s.commit()
    payload = InferenceStartPayload(mode="new", agentId=seeded_agent.id, title="t",
                                    message=MessageIn(sender="user", content="go"))
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=payload)
    inference_run_manager.launch(response.message.id)
    task = inference_run_manager._tasks.get(response.message.id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)

    tool_config = run_upstream.payloads[0]["config"]["context"]["tool_config"]
    assert tool_config["enabled"] == ["tavily/tavily-extract"]
    async with session_factory() as s:
        keys = (await s.execute(select(UserAgentToolPrefTable.tool_key))).scalars().all()
    assert sorted(keys) == ["r-gone/search", "tavily/tavily-extract"]


# ---------------------------------------------------------------------------
# The migration
# ---------------------------------------------------------------------------
def test_the_install_migration_sits_in_a_single_head_chain():
    revisions: dict[str, str | None] = {}
    for path in VERSIONS.glob("*.py"):
        text = path.read_text(encoding="utf-8")
        revision = re.search(r'^revision(?:\s*:\s*str)?\s*=\s*["\']([^"\']+)["\']', text, re.M).group(1)
        down = re.search(r'^down_revision[^=]*=\s*(?:["\']([^"\']+)["\']|None)', text, re.M)
        revisions[revision] = down.group(1) if down else None
    parents = {down for down in revisions.values() if down}
    heads = [rev for rev in revisions if rev not in parents]
    assert len(heads) == 1, f"the migration chain forks: {heads}"
    chain, current = [], heads[0]
    while current:
        chain.append(current)
        current = revisions[current]
    assert "0055_user_mcp_servers" in chain and "0058_user_mcp_registry" in chain
    assert revisions["0055_user_mcp_servers"] == "0054_approval_modes"
