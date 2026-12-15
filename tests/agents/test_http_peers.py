"""The pooled clients to the internal peers (plan 52, phase 1).

Pinned: with the pools open, every call to a peer borrows the same shared
client, which a borrower never closes, and each request carries the
borrower's timeout; with the pools closed (every other test, scripts) a call
builds today's per-call client through ``httpx.AsyncClient``; closing is
idempotent; no sandbox pool exists without ``SANDBOX_RUNNER_URL``; a call with
its own transport never touches the shared client.
"""
from __future__ import annotations

import importlib

import httpx
import pytest

TIMEOUT = httpx.Timeout(7.0, connect=2.0)


@pytest.fixture
def peers(agents_service):
    module = importlib.import_module("core.http.peers")
    yield module
    module._pools.clear()
    module._pool_loop = None


@pytest.fixture
def seen_timeouts(peers, monkeypatch):
    """Shared pools on a mock transport; records each request's timeout."""
    timeouts: list[dict] = []

    def handler(request: httpx.Request) -> httpx.Response:
        timeouts.append(request.extensions["timeout"])
        return httpx.Response(200, json={"ok": True})

    real = httpx.AsyncClient
    monkeypatch.setattr(
        peers, "_new_pool", lambda: real(transport=httpx.MockTransport(handler), limits=peers._LIMITS)
    )
    return timeouts


def _runner_url(agents_service, url: str) -> None:
    agents_service.settings_module.settings.filesystem.sandbox_runner_url = url


async def test_open_pools_share_one_client_that_borrowers_never_close(peers, seen_timeouts, agents_service):
    _runner_url(agents_service, "https://sandbox.test:8443")
    await peers.open_peer_pools()
    try:
        shared = peers._pools["bridge"]
        async with peers.peer_client("bridge", TIMEOUT) as first:
            await first.get("https://bridge.test/v1/internal/a")
        async with peers.peer_client("bridge", TIMEOUT) as second:
            await second.post("https://bridge.test/v1/internal/b", json={})
        assert isinstance(first, peers.PooledPeerClient)
        assert first._client is shared and second._client is shared
        assert not shared.is_closed
        async with peers.peer_client("sandbox", TIMEOUT) as sandbox:
            assert sandbox._client is peers._pools["sandbox"] is not shared
    finally:
        await peers.close_peer_pools()
    assert shared.is_closed


async def test_the_borrowers_timeout_rides_every_request(peers, seen_timeouts):
    await peers.open_peer_pools()
    try:
        async with peers.peer_client("bridge", TIMEOUT) as client:
            await client.get("https://bridge.test/x")
            await client.request("PUT", "https://bridge.test/x")
            async with client.stream("POST", "https://bridge.test/x") as response:
                await response.aread()
            await client.send(client.build_request("DELETE", "https://bridge.test/x"))
            await client.get("https://bridge.test/x", timeout=httpx.Timeout(1.0))
    finally:
        await peers.close_peer_pools()
    expected = TIMEOUT.as_dict()
    assert seen_timeouts[:4] == [expected] * 4
    assert seen_timeouts[4] == httpx.Timeout(1.0).as_dict()


async def test_closed_pools_fall_back_to_a_per_call_client(peers, monkeypatch):
    marker = object()
    built: list[dict] = []
    clients: list[httpx.AsyncClient] = []
    real = httpx.AsyncClient

    class _Recording(real):
        def __init__(self, **kwargs):
            built.append(dict(kwargs))
            kwargs["verify"] = True
            super().__init__(**kwargs)
            clients.append(self)

    monkeypatch.setattr(peers, "get_httpx_verify", lambda: marker)
    monkeypatch.setattr(httpx, "AsyncClient", _Recording)
    async with peers.peer_client("bridge", TIMEOUT) as client:
        assert isinstance(client, real)
    assert built == [{"timeout": TIMEOUT, "verify": marker, "cert": None}]
    assert clients[0].is_closed


async def test_a_call_with_its_own_transport_never_borrows_the_pool(peers, seen_timeouts):
    await peers.open_peer_pools()
    try:
        transport = httpx.MockTransport(lambda request: httpx.Response(204))
        async with peers.peer_client("bridge", TIMEOUT, transport=transport) as client:
            assert isinstance(client, httpx.AsyncClient)
            assert client is not peers._pools["bridge"]
            assert (await client.get("https://bridge.test/x")).status_code == 204
        assert seen_timeouts == []
    finally:
        await peers.close_peer_pools()


async def test_a_pool_is_not_borrowed_from_another_event_loop(peers, seen_timeouts):
    await peers.open_peer_pools()
    try:
        peers._pool_loop = object()  # the pools belong to some other loop
        async with peers.peer_client("bridge", TIMEOUT) as client:
            assert not isinstance(client, peers.PooledPeerClient)
    finally:
        await peers.close_peer_pools()


async def test_closing_is_idempotent_and_the_pools_reopen(peers, seen_timeouts):
    await peers.close_peer_pools()  # never opened
    await peers.open_peer_pools()
    first = peers._pools["bridge"]
    await peers.close_peer_pools()
    await peers.close_peer_pools()
    assert peers._pools == {} and first.is_closed
    await peers.open_peer_pools()
    try:
        assert peers._pools["bridge"] is not first
    finally:
        await peers.close_peer_pools()


async def test_no_sandbox_pool_without_a_runner_url(peers, seen_timeouts, agents_service):
    _runner_url(agents_service, "")
    await peers.open_peer_pools()
    try:
        assert set(peers._pools) == {"bridge"}
        async with peers.peer_client("sandbox", TIMEOUT) as client:
            assert not isinstance(client, peers.PooledPeerClient)
    finally:
        await peers.close_peer_pools()
