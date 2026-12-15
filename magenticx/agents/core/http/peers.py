"""One pooled ``httpx.AsyncClient`` per internal peer (plan 52, phase 1).

A fresh client per call pays a new TCP connection and a full mTLS handshake
every time (~15-30 ms on Dennis), and the bridge's interjection claim is called
before every model step of a run. So the lifespan opens one shared client per
peer and call sites borrow it:

* ``"bridge"``  — the dialogue bridge's ``/v1/internal/*`` routes.
* ``"sandbox"`` — the sandbox runner (``/v1/exec``, ``/v1/exec/stream``); only
  when ``SANDBOX_RUNNER_URL`` is set.

The shared client carries only the transport: the internal SSLContext (CA +
this service's client certificate, ``core.security.tls``) and the pool limits.
It has **no default headers** — the internal secret is set per request by the
caller (``internal_service_headers``), never stored on a long-lived client —
and no base URL, so a call names its full URL exactly as before.

:func:`peer_client` hands out a thin view that adds the caller's ``timeout`` to
each request and never closes the shared client. Without open pools (tests,
scripts, a call from a loop other than the service's) it builds the same
per-call client the call sites built before, looked up as ``httpx.AsyncClient``
at call time, so a test that patches ``httpx.AsyncClient`` still sees the call.
"""
from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Literal, TypeAlias

import httpx

from core.logging import get_logger
from core.security.tls import get_httpx_client_cert, get_httpx_verify
from core.settings import settings

logger = get_logger(__name__)

Peer = Literal["bridge", "sandbox"]

# keepalive_expiry MUST stay below the server's idle keep-alive: uvicorn closes
# an idle connection after ``--timeout-keep-alive`` (default 5 s, which the
# bridge and the runner keep). A client that holds an idle connection longer
# races that close and gets ``RemoteProtocolError`` on the request it reuses
# the connection for; at 4 s the client always drops it first.
_LIMITS = httpx.Limits(max_connections=50, max_keepalive_connections=10, keepalive_expiry=4.0)

_pools: dict[str, httpx.AsyncClient] = {}
_pool_loop: asyncio.AbstractEventLoop | None = None


class PooledPeerClient:
    """A borrowed view of a peer's shared client.

    Each request method adds the borrower's ``timeout`` unless the call gives
    its own; nothing here closes the shared client.
    """

    def __init__(self, client: httpx.AsyncClient, timeout: httpx.Timeout) -> None:
        self._client = client
        self._timeout = timeout

    def _with_timeout(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        kwargs.setdefault("timeout", self._timeout)
        return kwargs

    async def request(self, method: str, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.request(method, url, **self._with_timeout(kwargs))

    async def get(self, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.get(url, **self._with_timeout(kwargs))

    async def post(self, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.post(url, **self._with_timeout(kwargs))

    async def put(self, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.put(url, **self._with_timeout(kwargs))

    async def patch(self, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.patch(url, **self._with_timeout(kwargs))

    async def delete(self, url: httpx.URL | str, **kwargs: Any) -> httpx.Response:
        return await self._client.delete(url, **self._with_timeout(kwargs))

    def stream(self, method: str, url: httpx.URL | str, **kwargs: Any) -> Any:
        """``AsyncClient.stream`` (an async context manager) with the timeout added."""
        return self._client.stream(method, url, **self._with_timeout(kwargs))

    def build_request(self, method: str, url: httpx.URL | str, **kwargs: Any) -> httpx.Request:
        return self._client.build_request(method, url, **self._with_timeout(kwargs))

    async def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        """Send a request built by :meth:`build_request` (its timeout rides on it)."""
        return await self._client.send(request, **kwargs)


PeerClient: TypeAlias = httpx.AsyncClient | PooledPeerClient


def _new_pool() -> httpx.AsyncClient:
    return httpx.AsyncClient(verify=get_httpx_verify(), limits=_LIMITS)


async def open_peer_pools() -> None:
    """Open the shared client of every configured peer. Idempotent."""
    global _pool_loop
    if _pools:
        return
    _pools["bridge"] = _new_pool()
    if settings.filesystem.sandbox_runner_url:
        _pools["sandbox"] = _new_pool()
    _pool_loop = asyncio.get_running_loop()
    logger.info("peer_pools_opened", "Internal peer connection pools opened", peers=sorted(_pools))


async def close_peer_pools() -> None:
    """Close every shared client (after the runs that use them stopped). Idempotent."""
    global _pool_loop
    pools = list(_pools.values())
    _pools.clear()
    _pool_loop = None
    for client in pools:
        await client.aclose()
    if pools:
        logger.info("peer_pools_closed", "Internal peer connection pools closed")


def _shared(peer: Peer) -> httpx.AsyncClient | None:
    """The peer's open pool, if it belongs to the running loop."""
    client = _pools.get(peer)
    if client is None or client.is_closed:
        return None
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return None
    # A client's connections are bound to the loop that opened them.
    return client if loop is _pool_loop else None


@asynccontextmanager
async def peer_client(
    peer: Peer,
    timeout: httpx.Timeout,
    *,
    transport: httpx.AsyncBaseTransport | None = None,
) -> AsyncIterator[PeerClient]:
    """A client for one call (or one exchange) with ``peer``.

    The pooled view while the pools are open; otherwise a per-call client with
    the same ``timeout``, ``verify`` and ``cert`` the call sites always used. A
    ``transport`` (tests mount an ``httpx.MockTransport``) always gets its own
    per-call client: the shared one cannot change transport per call.
    """
    shared = _shared(peer) if transport is None else None
    if shared is not None:
        yield PooledPeerClient(shared, timeout)
        return
    kwargs: dict[str, Any] = {"timeout": timeout, "verify": get_httpx_verify(), "cert": get_httpx_client_cert()}
    if transport is not None:
        kwargs["transport"] = transport
    async with httpx.AsyncClient(**kwargs) as client:
        yield client


__all__ = ["PeerClient", "PooledPeerClient", "close_peer_pools", "open_peer_pools", "peer_client"]
