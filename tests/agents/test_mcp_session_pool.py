"""Warm MCP sessions: a run with an owner borrows its sessions from that owner's pool.

Driven against real ``mcp`` SDK servers over in-memory streams
(``fixtures/hostile_mcp_server.py``), with the transport counting how often a
session is opened. Pinned:

* the same owner's next run reuses the open session (no new connection);
* another owner, or another credential, never gets that session;
* a run without an owner opens and closes its own, as before;
* a session idle past ``MCP_SESSION_IDLE_SECONDS`` is closed;
* a reused session that stops answering is replaced;
* ``warm_mcp_sessions`` opens them ahead of the run.
"""
from __future__ import annotations

import asyncio
import importlib
import importlib.util
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

_FIXTURE = Path(__file__).parent / "fixtures" / "hostile_mcp_server.py"
_spec = importlib.util.spec_from_file_location("hostile_mcp_server_pool", _FIXTURE)
hostile = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(hostile)


@pytest.fixture
async def m(agents_service, monkeypatch):
    """The sessions module with MCP on, a counting in-memory transport, and an empty pool."""
    sessions = importlib.import_module("utils.mcp_sessions")
    schema = importlib.import_module("schema.mcp_access")
    settings = agents_service.settings_module.settings
    monkeypatch.setattr(settings.mcp, "mcp_gateway_url", "http://mcp-gateway.test:4750")
    monkeypatch.setattr(settings.mcp, "connect_timeout_seconds", 1.0)
    monkeypatch.setattr(settings.mcp, "session_idle_seconds", 600.0)
    servers = {"r-docs": hostile.build_server("docs", [hostile.tool("lookup", "Look a thing up.")])}
    seen: dict[str, dict[str, str]] = {}
    inner = hostile.memory_transport(servers, seen)
    opens: list[str] = []

    @asynccontextmanager
    async def counting(entry):
        opens.append(entry.id)
        async with inner(entry) as streams:
            yield streams

    monkeypatch.setattr(sessions, "_transport", counting)
    await sessions.close_mcp_pool()
    yield SimpleNamespace(sessions=sessions, schema=schema, settings=settings, opens=opens)
    await sessions.close_mcp_pool()


def _bundle(m, token: str = "sk-docs-0123456789"):
    return m.schema.McpAccessBundle.model_validate({"servers": [{
        "id": "r-docs", "kind": "remote", "url": "https://docs.example.com/mcp", "prefix": "docs",
        "headers": {"Authorization": f"Bearer {token}"},
    }]})


async def _run(m, bundle, owner):
    async with m.sessions.open_mcp_sessions(bundle, owner=owner) as run_tools:
        assert run_tools.available
        # The tool works through the (possibly reused) session.
        result = await run_tools.entries[0].tool.ainvoke({})
        return result


async def test_the_same_owner_s_next_run_reuses_the_open_session(m):
    await _run(m, _bundle(m), "user-a")
    await _run(m, _bundle(m), "user-a")
    assert m.opens == ["r-docs"]


async def test_another_owner_or_credential_never_gets_that_session(m):
    await _run(m, _bundle(m), "user-a")
    await _run(m, _bundle(m), "user-b")
    await _run(m, _bundle(m, token="sk-docs-rotated-999"), "user-a")
    assert m.opens == ["r-docs", "r-docs", "r-docs"]


async def test_a_run_without_an_owner_opens_its_own(m):
    async with m.sessions.open_mcp_sessions(_bundle(m)) as run_tools:
        assert run_tools.available
    async with m.sessions.open_mcp_sessions(_bundle(m)) as run_tools:
        assert run_tools.available
    assert m.opens == ["r-docs", "r-docs"]
    assert not m.sessions._pool


async def test_a_session_idle_past_the_limit_is_closed(m, monkeypatch):
    monkeypatch.setattr(m.settings.mcp, "session_idle_seconds", 0.05)
    monkeypatch.setattr(m.sessions, "_REAP_EVERY_SECONDS", 0.02)
    await _run(m, _bundle(m), "user-a")
    assert len(m.sessions._pool) == 1
    for _ in range(50):
        if not m.sessions._pool:
            break
        await asyncio.sleep(0.02)
    assert not m.sessions._pool
    await _run(m, _bundle(m), "user-a")
    assert m.opens == ["r-docs", "r-docs"]


async def test_a_reused_session_that_stops_answering_is_replaced(m, monkeypatch):
    monkeypatch.setattr(m.sessions, "_FRESH_SECONDS", 0.0)
    await _run(m, _bundle(m), "user-a")

    async def silent(_session):
        return False

    monkeypatch.setattr(m.sessions, "_still_answers", silent)
    await _run(m, _bundle(m), "user-a")
    assert m.opens == ["r-docs", "r-docs"]


async def test_a_session_used_a_moment_ago_is_not_pinged(m, monkeypatch):
    pings: list[int] = []

    async def counting(_session):
        pings.append(1)
        return True

    monkeypatch.setattr(m.sessions, "_still_answers", counting)
    await _run(m, _bundle(m), "user-a")
    await _run(m, _bundle(m), "user-a")
    assert pings == []  # used a moment ago: trusted without a round trip
    monkeypatch.setattr(m.sessions, "_FRESH_SECONDS", 0.0)
    await _run(m, _bundle(m), "user-a")
    assert pings == [1]


async def test_warming_opens_the_sessions_ahead_of_the_run(m):
    assert await m.sessions.warm_mcp_sessions(_bundle(m), owner="user-a") == 1
    await _run(m, _bundle(m), "user-a")
    assert m.opens == ["r-docs"]


async def test_pooling_off_closes_every_session_after_its_run(m, monkeypatch):
    monkeypatch.setattr(m.settings.mcp, "session_idle_seconds", 0.0)
    await _run(m, _bundle(m), "user-a")
    await _run(m, _bundle(m), "user-a")
    assert m.opens == ["r-docs", "r-docs"]
    assert await m.sessions.warm_mcp_sessions(_bundle(m), owner="user-a") == 0


async def test_a_server_that_changed_is_read_again_once_per_approval(m, monkeypatch):
    reads: list[int] = []
    real_list = m.sessions._list_tools

    async def counting_list(session):
        reads.append(1)
        return await real_list(session)

    monkeypatch.setattr(m.sessions, "_list_tools", counting_list)
    stale = m.schema.McpAccessBundle.model_validate({"servers": [{
        "id": "r-docs", "kind": "remote", "url": "https://docs.example.com/mcp", "prefix": "docs",
        "headers": {"Authorization": "Bearer sk-docs-0123456789"}, "tools_hash": "0" * 64,
    }]})
    for _ in range(3):
        async with m.sessions.open_mcp_sessions(stale, owner="user-a") as run_tools:
            assert run_tools.outcomes["r-docs"] == "changed"
    # One read on opening, one re-read for this approval, none after.
    assert len(reads) == 2
