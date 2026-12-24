"""The MCP access bundle at run start (plan 46 §2, §4.4, §8 "A secret leaks into storage").

Pinned here:

* the bundle rides the agents request body as a **top-level** ``mcp_access``
  (beside ``messages`` and ``config``), on the ``/stream`` leg and on every
  ``/resume`` leg — never inside ``config``, ``configurable`` or ``context``;
* it lists only the user's runnable servers (there is no built-in one), with
  their URL, prefix, trust, web search flag, approved ``tools_hash`` and
  headers (a catalogue server's flag is its entry's, a remote one's the
  user's); a
  disabled, changed, blocked or untested server is left out, and so is one
  whose secret cannot be opened — never the run;
* a marked secret appears nowhere but that body: not in the run config, not
  in Redis (event log, drafts, policy), not in the database rows of the run;
* the run's ``tool_config.approvals`` carries "Ask first" for the user's
  server tools by default;
* MCP off on the bridge → no ``mcp_access`` at all (the run opens no MCP
  server).
"""
from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest
from sqlalchemy import select

import engine.agents.mcp_access as mcp_access
import engine.inference.runs.finish as run_finish
import engine.inference.runs.legs as run_legs
import engine.inference.runs.manager as run_manager
import engine.inference.runs.records as run_records
import engine.inference.runs.stream as run_stream
import engine.inference.start as inference_start_module
from core.database import McpCatalogueEntryTable, MessageTable, UserMcpServerTable
from core.settings import settings
from engine.account import user_secrets
from engine.inference.event_log import event_log
from engine.inference.runs.manager import inference_run_manager
from engine.inference.runs.runtime import InferenceRunRuntime
from engine.inference.start import start_inference_flow
from schema import InferenceStartPayload, MessageIn

MARKED = "MARKED-SECRET-7f3a9c1e5b"
SNAPSHOT = {"transport": "streamable_http", "tools": [
    {"name": "search", "description": "", "read_only": True, "destructive": False, "schema_hash": "a"}]}


@pytest.fixture
async def mcp_on(monkeypatch, session_factory):
    """MCP on (an egress proxy configured) and the secrets store."""
    monkeypatch.setattr(settings.mcp, "gateway_url", "http://mcp_gateway:4750")
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)


async def _server(session_factory, user_id: str, server_id: str, **overrides: Any) -> None:
    values = dict(user_id=user_id, server_id=server_id, kind="remote", display_name=server_id[2:],
                  url=f"https://{server_id[2:]}.example.com/mcp", auth_type="none", enabled=True, trusted=False,
                  health="ok", tools_hash="ab" * 32, tools_snapshot=SNAPSHOT)
    values.update(overrides)
    async with session_factory() as db:
        db.add(UserMcpServerTable(**values))
        await db.commit()


async def _secret(session_factory, user_id: str, purpose: str, value: str) -> None:
    async with session_factory() as db:
        await user_secrets.put(db, user_id=user_id, purpose=purpose, value=value)
        await db.commit()


async def test_the_bundle_lists_only_runnable_servers(mcp_on, session_factory, seeded_user):
    uid = seeded_user.id
    await _server(session_factory, uid, "r-good", auth_type="token", trusted=True)
    await _secret(session_factory, uid, "mcp_server:r-good:var:GOOD_TOKEN", MARKED)
    await _server(session_factory, uid, "r-header", auth_type="header", auth_header="X-Api-Key")
    await _secret(session_factory, uid, "mcp_server:r-header:var:HEADER_X_API_KEY", "hv-123456789012")
    await _server(session_factory, uid, "r-off", enabled=False)
    await _server(session_factory, uid, "r-changed", health="changed")
    await _server(session_factory, uid, "r-blocked", health="blocked")
    await _server(session_factory, uid, "r-new", health="unknown", tools_hash=None)
    await _server(session_factory, uid, "r-nokey", auth_type="token")
    async with session_factory() as db:
        bundle = await mcp_access.build_bundle(db, uid)
    wire = bundle.wire()
    assert [s["id"] for s in wire["servers"]] == ["r-good", "r-header"]
    good = wire["servers"][0]
    assert good == {"id": "r-good", "kind": "remote", "url": "https://good.example.com/mcp",
                    "transport": "streamable_http", "prefix": "good",
                    "headers": {"Authorization": f"Bearer {MARKED}"}, "tools_hash": "ab" * 32,
                    "web_search": False, "disabled_tools": []}
    # The row is marked Trusted, but trust plays no part in approvals: it never reaches the agents.
    assert wire["servers"][1]["headers"] == {"X-Api-Key": "hv-123456789012"}
    assert MARKED not in repr(bundle)


async def test_the_bundle_carries_each_servers_web_search_flag(mcp_on, session_factory, seeded_user):
    """Catalogue: the entry's flag (the row's own column is ignored). Remote: the user's choice."""
    uid = seeded_user.id
    async with session_factory() as db:
        db.add(McpCatalogueEntryTable(id="notion", kind="vendor_remote", display_name="Notion",
                                      url="https://mcp.notion.com/mcp", auth_type="none", web_search=False))
        db.add(McpCatalogueEntryTable(id="searchco", kind="vendor_remote", display_name="SearchCo",
                                      url="https://mcp.searchco.example/mcp", auth_type="none", web_search=True))
        await db.commit()
    # The notion row claims the flag on its own column: the entry wins.
    await _server(session_factory, uid, "notion", kind="catalogue", catalogue_id="notion", url=None,
                  web_search=True)
    await _server(session_factory, uid, "searchco", kind="catalogue", catalogue_id="searchco", url=None)
    await _server(session_factory, uid, "r-web", web_search=True)
    await _server(session_factory, uid, "r-plain")
    async with session_factory() as db:
        bundle = await mcp_access.build_bundle(db, uid)
    wire = {s["id"]: s for s in bundle.wire()["servers"]}
    assert {sid: s["web_search"] for sid, s in wire.items()} == {
        "notion": False, "searchco": True, "r-web": True, "r-plain": False}
    assert wire["searchco"]["url"] == "https://mcp.searchco.example/mcp"


async def test_a_secret_that_cannot_be_opened_drops_its_server_not_the_run(
    mcp_on, session_factory, seeded_user, monkeypatch,
):
    uid = seeded_user.id
    await _server(session_factory, uid, "r-good", auth_type="token")
    await _secret(session_factory, uid, "mcp_server:r-good:var:GOOD_TOKEN", MARKED)

    async def kms_down(*_args, **_kwargs):
        raise user_secrets.SecretsUnavailableError("down")

    monkeypatch.setattr(mcp_access.user_secrets, "read_for_call", kms_down)
    async with session_factory() as db:
        bundle = await mcp_access.build_bundle(db, uid)
    assert bundle.servers == []


async def test_a_user_with_no_servers_gets_an_empty_bundle(mcp_on, session_factory, seeded_user):
    async with session_factory() as db:
        bundle = await mcp_access.build_bundle(db, seeded_user.id)
    assert bundle.wire() == {"servers": []}


async def test_no_bundle_when_mcp_is_off(session_factory, seeded_user, monkeypatch):
    monkeypatch.setattr(settings.mcp, "gateway_url", "")
    async with session_factory() as db:
        assert await mcp_access.build_bundle(db, seeded_user.id) is None
    assert await run_legs._mcp_access_field("run-1", {"userId": seeded_user.id}) == {}


# ---------------------------------------------------------------------------
# The run
# ---------------------------------------------------------------------------
def _sse() -> httpx.Response:
    return httpx.Response(200, text="", headers={"content-type": "text/event-stream"})


@pytest.fixture
def stream_upstream(agents_service, monkeypatch, session_factory, seeded_agent):
    bodies: list[dict[str, Any]] = []

    def stream(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return _sse()

    agents_service.on("POST", f"/agents/{seeded_agent.slug}/stream", stream)
    agents_service.on("POST", f"/agents/{seeded_agent.slug}/resume", stream)

    async def agent_by_id(agent_id):
        return seeded_agent if agent_id == seeded_agent.id else None

    monkeypatch.setattr(inference_start_module, "get_agent_by_id", agent_by_id)
    monkeypatch.setattr(run_manager, "get_agent_by_id", agent_by_id)
    for run_module in (run_finish, run_manager, run_legs, run_records, run_stream):
        monkeypatch.setattr(run_module, "SessionLocal", session_factory)
    return bodies


async def _redis_dump() -> str:
    client = event_log._client
    out: list[str] = []
    for key in await client.keys("*"):
        kind = await client.type(key)
        if kind == "string":
            out.append(str(await client.get(key)))
        elif kind == "stream":
            out.append(str(await client.xrange(key)))
        elif kind == "hash":
            out.append(str(await client.hgetall(key)))
        elif kind == "list":
            out.append(str(await client.lrange(key, 0, -1)))
        out.append(str(key))
    return "\n".join(out)


async def test_the_bundle_rides_the_body_top_level_and_nowhere_else(
    mcp_on, stream_upstream, session_factory, seeded_user, seeded_agent,
):
    uid = seeded_user.id
    await _server(session_factory, uid, "r-good", auth_type="token")
    await _secret(session_factory, uid, "mcp_server:r-good:var:GOOD_TOKEN", MARKED)
    payload = InferenceStartPayload(mode="new", agentId=seeded_agent.id, title="t",
                                    message=MessageIn(sender="user", content="go"))
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=payload)
    run_id = response.message.id
    inference_run_manager.launch(run_id)
    task = inference_run_manager._tasks.get(run_id)
    if task is not None:
        await asyncio.wait_for(task, timeout=5)

    [body] = stream_upstream
    assert [s["id"] for s in body["mcp_access"]["servers"]] == ["r-good"]
    assert body["mcp_access"]["servers"][0]["headers"] == {"Authorization": f"Bearer {MARKED}"}
    config_text = json.dumps(body["config"])
    assert "mcp_access" not in config_text and MARKED not in config_text
    # Ask first, by default, for the user's server's tools.
    assert body["config"]["context"]["tool_config"]["approvals"] == {"r-good/search": True}

    assert MARKED not in await _redis_dump()
    async with session_factory() as db:
        rows = (await db.execute(select(MessageTable))).scalars().all()
    assert all(MARKED not in json.dumps({k: str(v) for k, v in vars(row).items()}) for row in rows)


async def test_a_connector_switched_off_reaches_no_run(
    mcp_on, stream_upstream, session_factory, seeded_user, seeded_agent,
):
    """Plan 53: the ones left on are on for the agent, one switched off is in no run."""
    uid = seeded_user.id
    for name in ("notion", "linear"):
        async with session_factory() as db:
            db.add(McpCatalogueEntryTable(id=name, kind="vendor_remote", display_name=name, description="",
                                          url=f"https://mcp.{name}.example.com/mcp", auth_type="oauth", enabled=True))
            await db.commit()
        await _server(session_factory, uid, name, kind="catalogue", catalogue_id=name, url=None, auth_type="oauth",
                      enabled=name == "notion")
        await _secret(session_factory, uid, f"mcp_server:{name}:oauth_access_token", MARKED)
    payload = InferenceStartPayload(mode="new", agentId=seeded_agent.id, title="t",
                                    message=MessageIn(sender="user", content="go"))
    async with session_factory() as db:
        response = await start_inference_flow(db=db, user=seeded_user, payload=payload)
    run_id = response.message.id
    inference_run_manager.launch(run_id)
    if (task := inference_run_manager._tasks.get(run_id)) is not None:
        await asyncio.wait_for(task, timeout=5)

    [body] = stream_upstream
    assert [s["id"] for s in body["mcp_access"]["servers"]] == ["notion"]
    # On for the agent without anyone switching it on, and still "Ask first".
    config = body["config"]["context"]["tool_config"]
    assert config["enabled"] == ["notion/search"]
    assert config["approvals"]["notion/search"] is True


async def test_every_resume_leg_gets_a_fresh_bundle(mcp_on, stream_upstream, session_factory, seeded_user, seeded_agent):
    uid = seeded_user.id
    await _server(session_factory, uid, "r-good", auth_type="token")
    await _secret(session_factory, uid, "mcp_server:r-good:var:GOOD_TOKEN", MARKED)
    config = {"run_config": {"configurable": {"thread_id": "t-1"}}, "context": {"user_id": uid}}
    result = await inference_run_manager._do_resume(
        "run-x", {"userId": uid}, InferenceRunRuntime(),
        f"{settings.upstream.agents_service_url.rstrip('/')}/agents/{seeded_agent.slug}/resume",
        config, {"decision": "approve", "interrupt_id": "i-1"},
    )
    assert result == "completed"
    [body] = stream_upstream
    assert body["mcp_access"]["servers"][0]["headers"] == {"Authorization": f"Bearer {MARKED}"}
    assert "mcp_access" not in config and "mcp_access" not in config["context"]
