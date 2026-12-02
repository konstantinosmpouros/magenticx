"""Unit tests for engine.agents.catalog.

Covers the in-memory agent cache (prime/get + active filtering), the
slug-based URL builders (success + missing-slug 500 + missing-agent 404), and
``sync_agents_with_service`` exercised against the real SQLite session with the
agents-service HTTP layer faked out — upsert, deactivation of agents absent
from the manifest, and the unreachable/HTTP/invalid-payload error branches.
"""

from __future__ import annotations

from contextlib import contextmanager
from types import SimpleNamespace

import httpx
import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select

import engine.agents.catalog as agents_util
import engine.agents.tools as agent_tools_mod
from core.database import AgentTable
from engine.agents.service_urls import build_agent_resume_url, build_agent_stream_url
from engine.agents.catalog import (
    get_agent_by_id,
    get_cached_agents,
    prime_agent_cache,
    sync_agents_with_service,
)


@pytest.fixture(autouse=True)
def _clear_cache():
    prime_agent_cache([])
    yield
    prime_agent_cache([])


# ---------------------------------------------------------------------------
# agent cache
# ---------------------------------------------------------------------------

def test_prime_and_get_cached_agents_keeps_only_active():
    active = SimpleNamespace(id="a1", slug="alpha", is_active=True)
    inactive = SimpleNamespace(id="a2", slug="beta", is_active=False)
    prime_agent_cache([active, inactive])
    cached = get_cached_agents()
    assert [a.id for a in cached] == ["a1"]


def test_get_cached_agents_returns_copy_not_internal_dict():
    prime_agent_cache([SimpleNamespace(id="a1", slug="x", is_active=True)])
    first = get_cached_agents()
    first.clear()
    # Mutating the returned list must not empty the underlying cache.
    assert len(get_cached_agents()) == 1


# ---------------------------------------------------------------------------
# URL builders
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    ("builder", "agent", "expected_suffix", "expected_status"),
    [
        (build_agent_stream_url, SimpleNamespace(id="a1", slug="researcher"), "/agents/researcher/stream", None),
        (build_agent_resume_url, SimpleNamespace(id="a1", slug="researcher"), "/agents/researcher/resume", None),
        (build_agent_stream_url, None, None, 404),
        (build_agent_resume_url, None, None, 404),
        (build_agent_stream_url, SimpleNamespace(id="a1", slug=None), None, 500),
        (build_agent_resume_url, SimpleNamespace(id="a1", slug=""), None, 500),
    ],
    ids=[
        "stream-uses-slug",
        "resume-uses-slug",
        "stream-none-agent-404",
        "resume-none-agent-404",
        "stream-missing-slug-500",
        "resume-missing-slug-500",
    ],
)
def test_build_agent_url(builder, agent, expected_suffix, expected_status):
    if expected_status is None:
        assert builder(agent).endswith(expected_suffix)
    else:
        with _expect_http(expected_status):
            builder(agent)


# ---------------------------------------------------------------------------
# fake httpx plumbing for sync_agents_with_service
# ---------------------------------------------------------------------------

class _FakeResponse:
    def __init__(self, *, json_data=None, json_exc: Exception | None = None, http_error: httpx.HTTPStatusError | None = None):
        self._json_data = json_data
        self._json_exc = json_exc
        self._http_error = http_error

    def raise_for_status(self):
        if self._http_error is not None:
            raise self._http_error

    def json(self):
        if self._json_exc is not None:
            raise self._json_exc
        return self._json_data


class _FakeAsyncClient:
    def __init__(self, response=None, request_error: httpx.RequestError | None = None, **_kwargs):
        self._response = response
        self._request_error = request_error

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_exc):
        return False

    async def get(self, *_args, **_kwargs):
        if self._request_error is not None:
            raise self._request_error
        return self._response


def _patch_client(monkeypatch, *, response=None, request_error=None):
    def factory(*args, **kwargs):
        return _FakeAsyncClient(response=response, request_error=request_error)

    monkeypatch.setattr(agents_util.httpx, "AsyncClient", factory)


def _http_status_error(url: str) -> httpx.HTTPStatusError:
    request = httpx.Request("GET", url)
    return httpx.HTTPStatusError("boom", request=request, response=httpx.Response(500, request=request))


# ---------------------------------------------------------------------------
# sync_agents_with_service — happy paths
# ---------------------------------------------------------------------------

async def test_sync_upserts_manifests_and_primes_cache(session_factory, monkeypatch):
    manifests = [
        {
            "id": "agent-1",
            "slug": "alpha",
            "name": "Alpha",
            "description": "first",
            "icon": "bot",
            "version": "1.0",
            "type": "deep agent",
        },
        {
            "id": "agent-2",
            "name": "Beta",  # no slug → falls back to name
        },
    ]
    _patch_client(monkeypatch, response=_FakeResponse(json_data=manifests))

    async with session_factory() as session:
        refreshed = await sync_agents_with_service(session)

    ids = sorted(a.id for a in refreshed)
    assert ids == ["agent-1", "agent-2"]
    by_id = {a.id: a for a in refreshed}
    assert by_id["agent-1"].slug == "alpha"
    assert by_id["agent-1"].type == "deep agent"
    # slug falls back to name when manifest omits slug
    assert by_id["agent-2"].slug == "Beta"
    # default type applied when manifest omits it
    assert by_id["agent-2"].type == "langgraph agent"
    # cache is primed from the refreshed list
    assert sorted(a.id for a in get_cached_agents()) == ["agent-1", "agent-2"]


async def test_sync_deactivates_agents_absent_from_manifest(session_factory, monkeypatch):
    async with session_factory() as session:
        session.add(AgentTable(id="stale", slug="stale", name="Stale", description="", icon="", is_active=True))
        await session.commit()

    _patch_client(
        monkeypatch,
        response=_FakeResponse(json_data=[{"id": "fresh", "slug": "fresh", "name": "Fresh"}]),
    )
    async with session_factory() as session:
        refreshed = await sync_agents_with_service(session)

    assert [a.id for a in refreshed] == ["fresh"]
    async with session_factory() as session:
        stale = (await session.execute(select(AgentTable).where(AgentTable.id == "stale"))).scalar_one()
        assert stale.is_active is False


async def test_sync_skips_manifest_missing_id(session_factory, monkeypatch):
    _patch_client(
        monkeypatch,
        response=_FakeResponse(json_data=[{"slug": "no-id", "name": "No id"}, {"id": "ok", "slug": "ok", "name": "Ok"}]),
    )
    async with session_factory() as session:
        refreshed = await sync_agents_with_service(session)
    assert [a.id for a in refreshed] == ["ok"]


async def test_sync_empty_manifest_deactivates_everything(session_factory, monkeypatch):
    async with session_factory() as session:
        session.add(AgentTable(id="x", slug="x", name="X", description="", icon="", is_active=True))
        await session.commit()

    _patch_client(monkeypatch, response=_FakeResponse(json_data=[]))
    async with session_factory() as session:
        refreshed = await sync_agents_with_service(session)
    assert refreshed == []
    async with session_factory() as session:
        x = (await session.execute(select(AgentTable).where(AgentTable.id == "x"))).scalar_one()
        assert x.is_active is False


# ---------------------------------------------------------------------------
# sync_agents_with_service — error branches
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    ("client_kwargs", "expected_status"),
    [
        (
            lambda: {
                "request_error": httpx.ConnectError(
                    "connection refused", request=httpx.Request("GET", "http://agents.test/agents")
                )
            },
            503,
        ),
        (lambda: {"response": _FakeResponse(http_error=_http_status_error("http://agents.test/agents"))}, 502),
        (lambda: {"response": _FakeResponse(json_exc=ValueError("not json"))}, None),
        (lambda: {"response": _FakeResponse(json_data={"agents": []})}, None),
    ],
    ids=["unreachable-503", "http-status-error-502", "invalid-json", "non-list-payload"],
)
async def test_sync_error_raises(session_factory, monkeypatch, client_kwargs, expected_status):
    _patch_client(monkeypatch, **client_kwargs())
    async with session_factory() as session:
        with _expect_http(expected_status):
            await sync_agents_with_service(session)


# ---------------------------------------------------------------------------
# get_agent_by_id
# ---------------------------------------------------------------------------

async def test_get_agent_by_id_returns_active_cached_agent():
    prime_agent_cache([SimpleNamespace(id="a1", slug="alpha", is_active=True)])
    agent = await get_agent_by_id("a1")
    assert agent is not None
    assert agent.id == "a1"


async def test_get_agent_by_id_unknown_returns_none():
    prime_agent_cache([SimpleNamespace(id="a1", slug="alpha", is_active=True)])
    assert await get_agent_by_id("missing") is None


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

@contextmanager
def _expect_http(expected_status: int | None = None):
    try:
        yield
    except HTTPException as exc:
        if expected_status is not None:
            assert exc.status_code == expected_status, f"expected {expected_status}, got {exc.status_code}"
        return
    raise AssertionError("HTTPException was not raised")


# ---------------------------------------------------------------------------
# What the bridge refuses to store
# ---------------------------------------------------------------------------
# Two refusals, both because accepting would leave the UI showing a control that
# does nothing. A prebuilt tool is constructed downstream of the tool list we
# hand the framework, so no stored row could switch it off; and a locked gate is
# re-applied by the runtime after every user choice, so storing "off" for one
# would show it cleared while every call still paused.


@pytest_asyncio.fixture
async def tool_rows(monkeypatch):
    """Stub the manifest read + slug resolution that both setters do first,
    leaving only the decision under test."""
    rows = [
        {"key": "rag/sql_query", "name": "sql_query", "kind": "mcp", "group": "rag",
         "declared": True, "enabled": True, "approval": False, "approvalLocked": False},
        {"key": "write_file", "name": "write_file", "kind": "builtin", "group": "Filesystem",
         "declared": True, "enabled": True, "approval": True, "approvalLocked": False},
        {"key": "execute", "name": "execute", "kind": "builtin", "group": "Execution",
         "declared": True, "enabled": True, "approval": True, "approvalLocked": True},
    ]

    async def fake_fetch(db, user_id, agent_id):
        return {"agentSlug": "omni", "tools": [dict(r) for r in rows]}

    async def fake_slug(db, user_id, agent_id):
        return "omni"

    monkeypatch.setattr(agent_tools_mod, "fetch_agent_tools", fake_fetch)
    monkeypatch.setattr(agent_tools_mod, "_resolve_agent_slug", fake_slug)
    return rows


@pytest.mark.asyncio
async def test_switching_an_mcp_tool_off_is_stored(tool_rows, session_factory):
    async with session_factory() as db:
        payload = await agent_tools_mod.set_agent_tool_enabled(
            db, "u1", "omni", "rag/sql_query", False
        )
    row = next(r for r in payload["tools"] if r["key"] == "rag/sql_query")
    assert row["enabled"] is False


@pytest.mark.asyncio
async def test_switching_a_builtin_off_is_refused(tool_rows, session_factory):
    async with session_factory() as db:
        with _expect_http(400):
            await agent_tools_mod.set_agent_tool_enabled(db, "u1", "omni", "write_file", False)


@pytest.mark.asyncio
async def test_gating_an_ordinary_tool_is_stored(tool_rows, session_factory):
    async with session_factory() as db:
        payload = await agent_tools_mod.set_agent_tool_approval(
            db, "u1", "omni", "rag/sql_query", True
        )
    row = next(r for r in payload["tools"] if r["key"] == "rag/sql_query")
    assert row["approval"] is True


@pytest.mark.asyncio
async def test_clearing_a_builtins_default_gate_is_stored(tool_rows, session_factory):
    # The capability the tri-state exists for.
    async with session_factory() as db:
        payload = await agent_tools_mod.set_agent_tool_approval(
            db, "u1", "omni", "write_file", False
        )
    row = next(r for r in payload["tools"] if r["key"] == "write_file")
    assert row["approval"] is False


@pytest.mark.asyncio
async def test_ungating_a_locked_tool_is_refused(tool_rows, session_factory):
    async with session_factory() as db:
        with _expect_http(409):
            await agent_tools_mod.set_agent_tool_approval(db, "u1", "omni", "execute", False)


@pytest.mark.asyncio
async def test_gating_a_tool_that_is_itself_a_pause_is_refused(tool_rows, session_factory):
    tool_rows.append(
        {"key": "ask_user", "name": "ask_user", "kind": "builtin", "group": "Interaction",
         "declared": True, "enabled": True, "approval": False, "approvalLocked": True}
    )
    async with session_factory() as db:
        with _expect_http(409):
            await agent_tools_mod.set_agent_tool_approval(db, "u1", "omni", "ask_user", True)


@pytest.mark.asyncio
async def test_a_tool_that_does_not_exist_is_a_404(tool_rows, session_factory):
    async with session_factory() as db:
        with _expect_http(404):
            await agent_tools_mod.set_agent_tool_approval(db, "u1", "omni", "gone/missing", True)
