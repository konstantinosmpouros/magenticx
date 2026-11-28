"""The Plugins page's MCP servers on the bridge (plan 39 B3).

Pinned here:

* **the list** is the agents service's catalog with the user's ``installed``
  flag merged in, fetched with the internal-service headers, and degrades to
  ``available: false`` when the catalog cannot be read;
* **install** is fail closed (a server the catalog does not list is a 404, a
  catalog the agents service cannot produce a 503) and idempotent;
* **remove** is idempotent, needs no catalog entry, and keeps the user's
  per-tool choices for a reinstall;
* both writes need the CSRF token and the path user must be the session's;
* **an agent's tool rows** hide an undeclared tool of an uninstalled server
  (writes to it 404 like an unknown tool) and keep a declared one with
  ``serverInstalled: false`` (Q6);
* **a run's** ``tool_config.enabled`` drops the keys of uninstalled servers;
* the migration sits in a single-head chain on top of 0054.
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
from core.auth.session import require_csrf_protection
from core.database import UserAgentToolPrefTable, UserMcpServerTable
from engine.agents.mcp_servers import filter_tool_config, filter_tool_rows
from engine.agents.tool_prefs import STATE_ENABLED
from engine.inference.runs.manager import inference_run_manager
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn
from utils.validators import validate_userId

VERSIONS = (
    Path(__file__).resolve().parents[3] / "magenticx" / "dialogue_bridge" / "core" / "database" / "migrations" / "versions"
)

CATALOG = {
    "available": True,
    "servers": [
        {"id": "tavily", "name": "Tavily", "description": "Web search.",
         "tools": [{"key": "tavily/tavily-search", "name": "tavily-search", "description": "Search the web.",
                    "category": "read"}]},
        {"id": "arxiv", "name": "arXiv", "description": "Research papers.",
         "tools": [{"key": "arxiv/search_papers", "name": "search_papers", "description": "", "category": "read"},
                   {"key": "arxiv/download_paper", "name": "download_paper", "description": "",
                    "category": "change"}]},
    ],
}

TOOL_ROWS = [
    {"key": "write_file", "name": "write_file", "kind": "builtin", "group": "Filesystem",
     "declared": True, "enabled": True, "approval": True, "approvalLocked": False},
    {"key": "tavily/tavily-search", "name": "tavily-search", "kind": "mcp", "group": "tavily",
     "declared": True, "enabled": True, "approval": False, "approvalLocked": False},
    {"key": "tavily/tavily-extract", "name": "tavily-extract", "kind": "mcp", "group": "tavily",
     "declared": False, "enabled": False, "approval": False, "approvalLocked": False},
    {"key": "arxiv/search_papers", "name": "search_papers", "kind": "mcp", "group": "arxiv",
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
        s.add_all([UserMcpServerTable(user_id=user_id, server_id=sid) for sid in server_ids])
        await s.commit()


async def _installed(session_factory, user_id: str) -> list[str]:
    async with session_factory() as s:
        rows = await s.execute(select(UserMcpServerTable.server_id).where(UserMcpServerTable.user_id == user_id))
        return sorted(rows.scalars().all())


def _flags(response) -> dict[str, bool]:
    return {server["id"]: server["installed"] for server in response.json()["servers"]}


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------
async def test_the_list_is_the_catalog_with_your_installed_flag(client, catalog, session_factory, seeded_user):
    await _install(session_factory, seeded_user.id, "tavily")

    response = await client.get(_route(seeded_user.id))

    assert response.status_code == 200
    body = response.json()
    assert body["available"] is True
    assert _flags(response) == {"tavily": True, "arxiv": False}
    arxiv = next(s for s in body["servers"] if s["id"] == "arxiv")
    assert arxiv["name"] == "arXiv" and arxiv["description"] == "Research papers."
    assert [(t["key"], t["category"]) for t in arxiv["tools"]] == [
        ("arxiv/search_papers", "read"), ("arxiv/download_paper", "change"),
    ]
    [call] = catalog.called("GET", "/mcp/servers")
    assert call.headers.get("X-Internal-Proxy-Secret")


async def test_the_list_degrades_to_unavailable_when_the_catalog_cannot_be_read(
    client, agents_service, seeded_user
):
    """An unreachable agents service or a malformed catalog is a calm
    ``available: false`` for the page, never an error."""
    def down(request):
        raise httpx.ConnectError("refused", request=request)

    agents_service.on("GET", "/mcp/servers", down)
    response = await client.get(_route(seeded_user.id))
    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}

    agents_service.on("GET", "/mcp/servers", httpx.Response(200, json={"servers": [{"id": "Not An Id!"}]}))
    response = await client.get(_route(seeded_user.id))
    assert response.status_code == 200
    assert response.json() == {"available": False, "servers": []}


# ---------------------------------------------------------------------------
# Install
# ---------------------------------------------------------------------------
async def test_install_adds_the_server_and_is_idempotent(client, catalog, session_factory, seeded_user):
    first = await client.put(_route(seeded_user.id, "arxiv"))
    again = await client.put(_route(seeded_user.id, "arxiv"))

    assert first.status_code == 200 and again.status_code == 200
    assert _flags(again) == {"tavily": False, "arxiv": True}
    assert await _installed(session_factory, seeded_user.id) == ["arxiv"]


async def test_installing_a_server_the_catalog_does_not_list_is_a_404(client, catalog, session_factory, seeded_user):
    response = await client.put(_route(seeded_user.id, "github"))

    assert response.status_code == 404
    assert response.json()["detail"] == "That server is not available."
    assert await _installed(session_factory, seeded_user.id) == []


async def test_install_fails_closed_when_the_catalog_is_unavailable(
    client, agents_service, session_factory, seeded_user
):
    # The gateway is down: the agents service answers, but vouches for nothing.
    agents_service.on("GET", "/mcp/servers", httpx.Response(200, json={**CATALOG, "available": False}))
    assert (await client.put(_route(seeded_user.id, "tavily"))).status_code == 503

    def down(request):
        raise httpx.ConnectError("refused", request=request)

    agents_service.on("GET", "/mcp/servers", down)
    assert (await client.put(_route(seeded_user.id, "tavily"))).status_code == 503
    assert await _installed(session_factory, seeded_user.id) == []


@pytest.mark.parametrize("bad", ["Tavily", "-leading-dash", "a" * 65, "has.dot"])
async def test_a_server_id_outside_the_pattern_is_refused_before_any_lookup(
    client, agents_service, seeded_user, bad
):
    assert (await client.put(_route(seeded_user.id, bad))).status_code == 422
    assert (await client.delete(_route(seeded_user.id, bad))).status_code == 422
    assert agents_service.calls == []


# ---------------------------------------------------------------------------
# Remove
# ---------------------------------------------------------------------------
async def test_remove_is_idempotent_and_needs_no_catalog_entry(client, catalog, session_factory, seeded_user):
    # "retired" is no longer in the catalog; it must still be removable.
    await _install(session_factory, seeded_user.id, "tavily", "retired")

    first = await client.delete(_route(seeded_user.id, "retired"))
    again = await client.delete(_route(seeded_user.id, "retired"))

    assert first.status_code == 200 and again.status_code == 200
    assert _flags(again) == {"tavily": True, "arxiv": False}
    assert await _installed(session_factory, seeded_user.id) == ["tavily"]


async def test_removing_a_server_keeps_your_tool_choices_for_a_reinstall(
    client, catalog, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "arxiv")
    async with session_factory() as s:
        s.add(UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                     tool_key="arxiv/search_papers", state=STATE_ENABLED))
        await s.commit()

    assert (await client.delete(_route(seeded_user.id, "arxiv"))).status_code == 200

    async with session_factory() as s:
        kept = (await s.execute(select(UserAgentToolPrefTable.tool_key, UserAgentToolPrefTable.state))).all()
    assert [tuple(row) for row in kept] == [("arxiv/search_papers", STATE_ENABLED)]


# ---------------------------------------------------------------------------
# CSRF and the path user
# ---------------------------------------------------------------------------
async def test_install_and_remove_need_the_csrf_token(app, client, agents_service, session_factory, seeded_user):
    app.dependency_overrides.pop(require_csrf_protection)

    responses = [await client.put(_route(seeded_user.id, "tavily")),
                 await client.delete(_route(seeded_user.id, "tavily"))]

    assert [r.status_code for r in responses] == [403, 403]
    assert agents_service.calls == []
    assert await _installed(session_factory, seeded_user.id) == []


async def test_nobody_can_read_or_change_someone_elses_library(app, client, agents_service, sso_login):
    app.dependency_overrides.pop(validate_userId, None)
    assert (await sso_login("alice")).status_code == 302
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    assert (await sso_login("bob")).status_code == 302

    responses = [await client.get(_route(alice)),
                 await client.put(_route(alice, "tavily")),
                 await client.delete(_route(alice, "tavily"))]

    assert [r.status_code for r in responses] == [403, 403, 403]
    assert agents_service.calls == []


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


def _rows(response) -> dict[str, Any]:
    return {row["key"]: row["serverInstalled"] for row in response.json()["tools"]}


async def test_an_uninstalled_servers_undeclared_tools_are_hidden_and_declared_ones_kept(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    response = await client.get(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools")

    assert response.status_code == 200
    # Nothing installed: the builtin stays, the declared Tavily tool stays (Q6)
    # and says its server is not installed; both undeclared tools are gone.
    assert _rows(response) == {"write_file": None, "tavily/tavily-search": False}

    await _install(session_factory, seeded_user.id, "tavily", "arxiv")
    response = await client.get(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools")

    assert _rows(response) == {
        "write_file": None, "tavily/tavily-search": True,
        "tavily/tavily-extract": True, "arxiv/search_papers": True,
    }


async def test_switching_on_a_hidden_tool_is_a_404_like_an_unknown_one(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    base = f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools"

    single = await client.post(f"{base}/enabled", json={"toolKey": "arxiv/search_papers", "enabled": True})
    batch = await client.put(f"{base}/enabled", json={"toolKeys": ["arxiv/search_papers"], "enabled": True})
    gate = await client.put(f"{base}/approvals", json={"approvals": {"arxiv/search_papers": True}})

    assert [single.status_code, batch.status_code, gate.status_code] == [404, 404, 404]
    async with session_factory() as s:
        assert (await s.execute(select(UserAgentToolPrefTable))).scalars().all() == []


async def test_once_installed_the_tool_can_be_switched_on(
    client, tools_upstream, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "arxiv")

    response = await client.post(f"/v1/agents/{seeded_user.id}/{seeded_agent.id}/tools/enabled",
                                 json={"toolKey": "arxiv/search_papers", "enabled": True})

    assert response.status_code == 200
    row = next(r for r in response.json()["tools"] if r["key"] == "arxiv/search_papers")
    assert row["enabled"] is True and row["serverInstalled"] is True


def test_the_row_filter_reads_the_server_from_the_key():
    rows = [{"key": "tavily/x", "kind": "mcp", "declared": False},
            {"key": "plain", "kind": "mcp", "declared": False},
            {"key": "read_file", "kind": "builtin"}]
    # A key without a server cannot belong to an uninstalled one: kept, no flag.
    assert filter_tool_rows(rows, set()) == [
        {"key": "plain", "kind": "mcp", "declared": False, "serverInstalled": None},
        {"key": "read_file", "kind": "builtin", "serverInstalled": None},
    ]


def test_the_config_filter_drops_only_enabled_keys_of_uninstalled_servers():
    config = {"enabled": ["arxiv/search_papers", "tavily/tavily-extract"],
              "disabled": ["arxiv/download_paper"], "approvals": {"arxiv/read_paper": True}}

    assert filter_tool_config(config, {"tavily"}) == {
        "enabled": ["tavily/tavily-extract"],
        "disabled": ["arxiv/download_paper"],
        "approvals": {"arxiv/read_paper": True},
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


async def test_a_run_never_carries_an_uninstalled_servers_tools(
    run_upstream, session_factory, seeded_user, seeded_agent
):
    await _install(session_factory, seeded_user.id, "tavily")
    async with session_factory() as s:
        s.add_all([
            UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                   tool_key="tavily/tavily-extract", state=STATE_ENABLED),
            UserAgentToolPrefTable(user_id=seeded_user.id, agent_slug=seeded_agent.slug,
                                   tool_key="arxiv/search_papers", state=STATE_ENABLED),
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
    # The choice itself is kept: it comes back once arXiv is installed.
    async with session_factory() as s:
        keys = (await s.execute(select(UserAgentToolPrefTable.tool_key))).scalars().all()
    assert sorted(keys) == ["arxiv/search_papers", "tavily/tavily-extract"]


# ---------------------------------------------------------------------------
# The migration
# ---------------------------------------------------------------------------
def test_the_install_migration_sits_in_a_single_head_chain_with_the_default_installs():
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
    assert "0055_user_mcp_servers" in chain
    assert revisions["0055_user_mcp_servers"] == "0054_approval_modes"
    text = (VERSIONS / "0055_user_mcp_servers.py").read_text(encoding="utf-8")
    assert '_DEFAULT_SERVERS = ("tavily", "arxiv")' in text
