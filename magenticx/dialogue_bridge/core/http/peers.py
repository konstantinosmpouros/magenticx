"""One pooled, long-lived HTTP client for the bridge's calls to the agents service.

**Why.** Every bridge -> agents call used to open its own ``httpx.AsyncClient``
and close it again, so each call paid a fresh TCP connect plus a full mTLS
handshake (about 30 ms on Dennis) before a byte of the request was sent. One
shared client keeps a small pool of warm, already-authenticated connections and
reuses them (plan 52, Phase 1).

**How callers use it.** ``async with peer_client(timeout) as client:`` replaces
``async with httpx.AsyncClient(timeout=timeout, verify=get_httpx_verify()) as client:``
one for one. Inside the app lifespan (``open_peer_pool`` at startup,
``close_peer_pool`` at shutdown) ``client`` is a thin view over the shared pool:
it adds the caller's ``timeout`` to every request that does not pass its own,
and leaving the ``async with`` does **not** close the shared client.

**Outside the lifespan** (unit tests, scripts) the pool is not open and
``peer_client`` falls back to exactly the old behaviour: a per-call
``httpx.AsyncClient(timeout=..., verify=get_httpx_verify())``, closed on exit.
``httpx.AsyncClient`` is looked up at call time, so the many tests that
monkeypatch ``<module>.httpx.AsyncClient`` keep working unchanged.

**Security.** The shared client carries no default headers: the internal
service secret is attached per request by the caller
(``internal_service_headers``), never stored on a long-lived object that every
call would then send. Only agents-service calls go through here; the MCP egress
proxy (``core.security.mcp_egress``) and external hosts (Entra, OCI KMS,
favicons) keep their own clients.
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Optional, Union

import httpx

from core.logging import get_logger
from core.security.tls import get_httpx_verify

logger = get_logger(__name__)

# Pool sizing. ``max_connections`` caps concurrent in-flight requests to agents
# from this process (long run streams hold one each); ``max_keepalive_connections``
# is how many idle, warm connections are kept for reuse.
_MAX_CONNECTIONS = 100
_MAX_KEEPALIVE_CONNECTIONS = 20
# An idle pooled connection is dropped after 4 s. This MUST stay below the
# agents service's uvicorn ``--timeout-keep-alive`` (default 5 s): uvicorn closes
# a connection that has been idle that long, and if our side still considered it
# reusable, a request written onto it just as the server hangs up would fail with
# ``RemoteProtocolError`` / a reset. Expiring first means we never reuse a
# connection the server may be closing.
_KEEPALIVE_EXPIRY_SECONDS = 4.0

TimeoutTypes = Union[float, httpx.Timeout, None]

_pool: Optional[httpx.AsyncClient] = None


class PeerClientView:
    """A borrowed view of the shared pooled client, scoped to one ``peer_client`` block.

    It exposes the request methods the call sites use and injects the block's
    ``timeout`` unless the caller passed one, so a pooled call keeps exactly the
    timeout its old per-call client had. It deliberately has no ``aclose`` and
    no attribute passthrough: a caller can never close or reconfigure (headers,
    cookies, auth) the client every other request shares.
    """

    __slots__ = ("_client", "_timeout")

    def __init__(self, client: httpx.AsyncClient, timeout: TimeoutTypes) -> None:
        self._client = client
        self._timeout = timeout

    def _with_timeout(self, kwargs: dict[str, Any]) -> dict[str, Any]:
        kwargs.setdefault("timeout", self._timeout)
        return kwargs

    async def request(self, method: str, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.request`` with the block's timeout."""
        return await self._client.request(method, url, **self._with_timeout(kwargs))

    async def get(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.get`` with the block's timeout."""
        return await self._client.get(url, **self._with_timeout(kwargs))

    async def head(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.head`` with the block's timeout."""
        return await self._client.head(url, **self._with_timeout(kwargs))

    async def options(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.options`` with the block's timeout."""
        return await self._client.options(url, **self._with_timeout(kwargs))

    async def post(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.post`` with the block's timeout."""
        return await self._client.post(url, **self._with_timeout(kwargs))

    async def put(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.put`` with the block's timeout."""
        return await self._client.put(url, **self._with_timeout(kwargs))

    async def patch(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.patch`` with the block's timeout."""
        return await self._client.patch(url, **self._with_timeout(kwargs))

    async def delete(self, url: Any, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.delete`` with the block's timeout."""
        return await self._client.delete(url, **self._with_timeout(kwargs))

    def stream(self, method: str, url: Any, **kwargs: Any) -> Any:
        """``httpx.AsyncClient.stream`` (an async context manager) with the block's timeout."""
        return self._client.stream(method, url, **self._with_timeout(kwargs))

    def build_request(self, method: str, url: Any, **kwargs: Any) -> httpx.Request:
        """``httpx.AsyncClient.build_request`` with the block's timeout (``send`` then honours it)."""
        return self._client.build_request(method, url, **self._with_timeout(kwargs))

    async def send(self, request: httpx.Request, **kwargs: Any) -> httpx.Response:
        """``httpx.AsyncClient.send``; the timeout travels on the request from ``build_request``."""
        return await self._client.send(request, **kwargs)


async def open_peer_pool() -> None:
    """Create the shared agents-service client (app startup). A second call is a no-op.

    No network happens here: connections are opened lazily by the first
    requests and then kept warm for reuse.
    """
    global _pool
    if _pool is not None:
        return
    _pool = httpx.AsyncClient(
        verify=get_httpx_verify(),
        limits=httpx.Limits(
            max_connections=_MAX_CONNECTIONS,
            max_keepalive_connections=_MAX_KEEPALIVE_CONNECTIONS,
            keepalive_expiry=_KEEPALIVE_EXPIRY_SECONDS,
        ),
    )
    logger.info("peer_pool_opened", "Pooled agents-service HTTP client opened",
                max_connections=_MAX_CONNECTIONS, max_keepalive_connections=_MAX_KEEPALIVE_CONNECTIONS)


async def close_peer_pool() -> None:
    """Close the shared client and its connections (app shutdown). Idempotent.

    The global is reset first, so a call racing with shutdown falls back to a
    per-call client instead of using a client that is being closed.
    """
    global _pool
    client, _pool = _pool, None
    if client is None:
        return
    await client.aclose()
    logger.info("peer_pool_closed", "Pooled agents-service HTTP client closed")


@asynccontextmanager
async def peer_client(timeout: TimeoutTypes) -> AsyncIterator[Union[PeerClientView, httpx.AsyncClient]]:
    """A client for one block of agents-service calls, with ``timeout`` as its default.

    Pool open: a :class:`PeerClientView` over the shared client, which stays
    open after the block. Pool closed: a fresh ``httpx.AsyncClient`` with the
    internal mTLS context, closed after the block — the pre-pool behaviour.
    """
    client = _pool
    if client is not None:
        yield PeerClientView(client, timeout)
        return
    # Looked up at call time (not bound at import) so tests that monkeypatch
    # ``httpx.AsyncClient`` on any module see their fake here.
    async with httpx.AsyncClient(timeout=timeout, verify=get_httpx_verify()) as fallback:
        yield fallback


__all__ = ["PeerClientView", "close_peer_pool", "open_peer_pool", "peer_client"]
