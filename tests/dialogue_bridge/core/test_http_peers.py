"""The pooled agents-service client (``core.http.peers``, plan 52 Phase 1).

Pins the contract every migrated call site relies on: inside the app lifespan
``peer_client`` lends the one shared client (never closing it) and keeps each
block's timeout per request; outside it, ``peer_client`` is exactly the old
per-call ``httpx.AsyncClient``, so tests that patch ``httpx.AsyncClient`` still
reach their fake.
"""
from __future__ import annotations

import httpx
import pytest

import core.http.peers as peers

_REAL_ASYNC_CLIENT = httpx.AsyncClient


def _timeout_of(request: httpx.Request) -> dict:
    return request.extensions["timeout"]


@pytest.fixture
def created(monkeypatch):
    """Every ``httpx.AsyncClient`` built through ``peers``, on a mock transport that records requests."""
    clients: list[tuple[httpx.AsyncClient, dict]] = []
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"ok": True})

    def factory(**kwargs):
        client = _REAL_ASYNC_CLIENT(transport=httpx.MockTransport(handler), **kwargs)
        clients.append((client, kwargs))
        return client

    monkeypatch.setattr(peers.httpx, "AsyncClient", factory)
    yield clients, seen


@pytest.fixture(autouse=True)
async def _pool_closed_after():
    yield
    await peers.close_peer_pool()


async def test_open_pool_lends_the_same_client_and_never_closes_it(created):
    clients, _ = created
    await peers.open_peer_pool()
    await peers.open_peer_pool()  # a second open is a no-op
    assert len(clients) == 1
    shared, kwargs = clients[0]
    assert isinstance(kwargs["limits"], httpx.Limits)
    assert kwargs["limits"].keepalive_expiry < 5.0  # below uvicorn's --timeout-keep-alive
    assert "headers" not in kwargs  # never a default (secret) header on the shared client

    async with peers.peer_client(3.0) as first:
        await first.get("https://agents.test/a")
    async with peers.peer_client(7.0) as second:
        await second.post("https://agents.test/b", json={})

    assert isinstance(first, peers.PeerClientView) and isinstance(second, peers.PeerClientView)
    assert first._client is shared and second._client is shared
    assert not shared.is_closed
    assert not hasattr(first, "aclose")


async def test_pool_injects_the_block_timeout_unless_the_call_sets_one(created):
    _, seen = created
    await peers.open_peer_pool()
    async with peers.peer_client(httpx.Timeout(12.0)) as client:
        await client.get("https://agents.test/default")
        await client.request("DELETE", "https://agents.test/explicit", timeout=1.5)
        async with client.stream("POST", "https://agents.test/stream") as response:
            await response.aread()

    assert _timeout_of(seen[0]) == {"connect": 12.0, "read": 12.0, "write": 12.0, "pool": 12.0}
    assert _timeout_of(seen[1]) == {"connect": 1.5, "read": 1.5, "write": 1.5, "pool": 1.5}
    assert _timeout_of(seen[2])["read"] == 12.0


async def test_closed_pool_falls_back_to_a_per_call_client(created):
    clients, seen = created
    async with peers.peer_client(9.0) as client:
        assert isinstance(client, _REAL_ASYNC_CLIENT)
        await client.get("https://agents.test/x")
    assert len(clients) == 1
    fallback, kwargs = clients[0]
    assert kwargs["timeout"] == 9.0 and "verify" in kwargs
    assert fallback.is_closed
    assert _timeout_of(seen[0])["read"] == 9.0


async def test_close_is_idempotent_and_reverts_to_the_fallback(created):
    clients, _ = created
    await peers.close_peer_pool()  # closing a never-opened pool is fine
    await peers.open_peer_pool()
    shared = clients[0][0]
    await peers.close_peer_pool()
    await peers.close_peer_pool()
    assert shared.is_closed
    async with peers.peer_client(2.0) as client:
        assert isinstance(client, _REAL_ASYNC_CLIENT) and client is not shared
