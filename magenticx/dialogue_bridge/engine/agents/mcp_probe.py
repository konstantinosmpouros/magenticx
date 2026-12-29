"""Test connection: does this URL answer as an MCP server, and with which tools (plan 46 §4.4).

Runs before a custom server is saved, after its URL changes, from Details,
after an OAuth connect and in the daily re-list. Everything goes through
``mcp_gateway`` (``core.security.mcp_egress``) and finishes within
``MCP_PROBE_TIMEOUT_SECONDS`` (10 s).

Two steps, so a failure gets a reason the user can act on:

1. **A plain ``initialize`` POST** (streamable HTTP, the current transport).
   Its HTTP answer is classified directly: ``401`` with an OAuth challenge
   (``WWW-Authenticate: Bearer resource_metadata=…``, RFC 9728) and no
   credentials given is ``oauth_required``; ``401``/``403`` otherwise is
   ``sign_in_failed``; ``404``/``405``/``400``/``406``/``415`` (or an answer that
   is not JSON-RPC) means "try the old HTTP+SSE transport"; anything else not
   2xx is ``unreachable``.
2. **The MCP session**, with the pinned ``mcp`` SDK over the transport that
   answered: ``initialize`` then ``tools/list`` (paginated, bounded). The SSE
   fallback first checks that a ``GET`` really opens an event stream.

The tool list is then put through the hygiene rules (``mcp_snapshot``):
more than ``MCP_MAX_TOOLS_PER_SERVER`` is ``too_many_tools``; a list whose
every tool has a disallowed name is ``bad_tool_names``.

Credentials (the ``headers``) are used for this call only and never logged;
logs name the outcome and the host's hash.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import re
import time
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx
import mcp
from mcp import types as mcp_types
from mcp.client.sse import sse_client
from mcp.client.streamable_http import streamable_http_client
from mcp.shared.exceptions import McpError

from core.logging import get_logger, hash_identifier
from core.security.mcp_egress import (
    LOCAL_SERVERS_HOST,
    McpEgressRefused,
    McpEgressUnavailable,
    is_local_server,
    mcp_http_client,
)
from core.settings import settings
from engine.agents.mcp_snapshot import ServedTool, Snapshot, build_snapshot
from engine.agents.mcp_url_guard import CheckedUrl, McpUrlError, check_url

logger = get_logger(__name__)

TRANSPORT_STREAMABLE = "streamable_http"
TRANSPORT_SSE = "sse"

_FALLBACK_STATUSES = frozenset({400, 404, 405, 406, 415})
_MAX_PREFLIGHT_BYTES = 256 * 1024
_MAX_LIST_PAGES = 5
_PROTOCOL_VERSION = "2025-06-18"
_RESOURCE_METADATA = re.compile(r'resource_metadata\s*=\s*"([^"]+)"', re.IGNORECASE)


@dataclass
class ProbeResult:
    """What a test found. ``snapshot`` is set only when ``ok``.

    ``resource_metadata`` is the protected-resource metadata URL an OAuth
    challenge named (used by the OAuth discovery), never shown to the user.
    """

    ok: bool
    error_code: str | None = None
    transport: str | None = None
    snapshot: Snapshot | None = None
    resource_metadata: str | None = None
    tools: list[dict[str, Any]] = field(default_factory=list)
    #: Wall time of the probe (connect + handshake + tools/list), in ms.
    latency_ms: int | None = None


class _ProbeFailure(Exception):
    """A classified failure inside the probe."""

    def __init__(self, code: str, *, resource_metadata: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.resource_metadata = resource_metadata


def _initialize_body() -> dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": 0,
        "method": "initialize",
        "params": {
            "protocolVersion": _PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": {"name": settings.mcp.oauth_client_name, "version": settings.app.version},
        },
    }


def _auth_failure(response: httpx.Response, *, has_credentials: bool) -> _ProbeFailure:
    """``oauth_required`` for an OAuth challenge without credentials, else ``sign_in_failed``."""
    challenge = response.headers.get("www-authenticate", "")
    match = _RESOURCE_METADATA.search(challenge)
    # Only an RFC 9728 challenge means "sign in with OAuth"; a bare "Bearer"
    # is a server that wants a token the user did not give.
    if response.status_code == 401 and not has_credentials and match:
        return _ProbeFailure("oauth_required", resource_metadata=match.group(1))
    return _ProbeFailure("sign_in_failed")


def _first_jsonrpc(body: bytes, content_type: str) -> Any:
    """The first JSON-RPC message of a JSON or SSE answer, or None."""
    text = body.decode("utf-8", errors="replace")
    if content_type.startswith("text/event-stream"):
        for line in text.splitlines():
            if line.startswith("data:"):
                with contextlib.suppress(ValueError):
                    return json.loads(line[5:].strip())
        return None
    try:
        return json.loads(text)
    except ValueError:
        return None


def _is_initialize_result(message: Any) -> bool:
    result = message.get("result") if isinstance(message, dict) else None
    return isinstance(result, dict) and ("protocolVersion" in result or "serverInfo" in result)


async def _preflight(client: httpx.AsyncClient, url: str, *, has_credentials: bool) -> str:
    """Classify the server by one ``initialize`` POST: the transport to use, or a failure."""
    headers = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    async with client.stream("POST", url, json=_initialize_body(), headers=headers) as response:
        if response.status_code in (401, 403):
            raise _auth_failure(response, has_credentials=has_credentials)
        if response.status_code in _FALLBACK_STATUSES:
            return TRANSPORT_SSE
        if 300 <= response.status_code < 400:
            raise _ProbeFailure("not_mcp")
        if response.status_code >= 400:
            raise _ProbeFailure("unreachable")
        body = b""
        async for chunk in response.aiter_bytes():
            body += chunk
            # One message is all we need; an SSE answer may stay open.
            if len(body) > _MAX_PREFLIGHT_BYTES or b"\n\n" in body and b"data:" in body:
                break
        session_id = response.headers.get("mcp-session-id")
        content_type = response.headers.get("content-type", "").lower()
    if session_id:
        # Close the session the preflight opened; the SDK opens its own.
        with contextlib.suppress(httpx.HTTPError):
            await client.delete(url, headers={"mcp-session-id": session_id})
    return TRANSPORT_STREAMABLE if _is_initialize_result(_first_jsonrpc(body, content_type)) else TRANSPORT_SSE


async def _check_sse(client: httpx.AsyncClient, url: str, *, has_credentials: bool) -> None:
    """The old transport answers a GET with an event stream; anything else is not MCP."""
    async with client.stream("GET", url, headers={"Accept": "text/event-stream"}) as response:
        if response.status_code in (401, 403):
            raise _auth_failure(response, has_credentials=has_credentials)
        content_type = response.headers.get("content-type", "").lower()
        if response.status_code >= 400 or not content_type.startswith("text/event-stream"):
            raise _ProbeFailure("not_mcp")


@contextlib.asynccontextmanager
async def _session(url: str, transport: str, headers: dict[str, str]) -> AsyncIterator[mcp.ClientSession]:
    """An initialised SDK session over ``transport``, through the egress proxy."""
    read_timeout = timedelta(seconds=settings.mcp.probe_timeout_seconds)
    if transport == TRANSPORT_SSE:
        def factory(headers_: dict[str, str] | None = None, timeout: httpx.Timeout | None = None,
                    auth: httpx.Auth | None = None) -> httpx.AsyncClient:
            return mcp_http_client(headers={**(headers_ or {}), **headers}, timeout=timeout)

        async with (
            sse_client(url, timeout=settings.mcp.probe_timeout_seconds,
                       sse_read_timeout=settings.mcp.probe_timeout_seconds, httpx_client_factory=factory)
            as (read_stream, write_stream),
            mcp.ClientSession(read_stream, write_stream, read_timeout_seconds=read_timeout) as session,
        ):
            await session.initialize()
            yield session
        return
    async with (
        mcp_http_client(headers=headers, timeout=settings.mcp.probe_timeout_seconds, local=is_local_server(url)) as client,
        streamable_http_client(url, http_client=client) as (read_stream, write_stream, _session_id),
        mcp.ClientSession(read_stream, write_stream, read_timeout_seconds=read_timeout) as session,
    ):
        await session.initialize()
        yield session


async def _list_tools(session: mcp.ClientSession) -> list[mcp_types.Tool]:
    """Every tool, following pagination a bounded number of pages (stops past the cap)."""
    tools: list[mcp_types.Tool] = []
    cursor: str | None = None
    for _ in range(_MAX_LIST_PAGES):
        page = await session.list_tools(cursor=cursor)
        tools.extend(page.tools)
        if len(tools) > settings.mcp.max_tools_per_server or not page.nextCursor:
            break
        cursor = page.nextCursor
    return tools


def _served(tools: Sequence[mcp_types.Tool]) -> list[ServedTool]:
    out = []
    for tool in tools:
        annotations = tool.annotations
        out.append(ServedTool(
            name=tool.name,
            description=tool.description,
            input_schema=tool.inputSchema,
            read_only_hint=getattr(annotations, "readOnlyHint", None),
            destructive_hint=getattr(annotations, "destructiveHint", None),
        ))
    return out


def _leaves(exc: BaseException) -> list[BaseException]:
    """The real exceptions inside an (anyio) exception group."""
    if isinstance(exc, BaseExceptionGroup):
        return [leaf for inner in exc.exceptions for leaf in _leaves(inner)]
    return [exc]


def _classify(exc: BaseException, *, has_credentials: bool) -> str:
    """A transport or protocol failure as a test error code."""
    for leaf in _leaves(exc):
        if isinstance(leaf, _ProbeFailure):
            return leaf.code
        if isinstance(leaf, McpEgressRefused | httpx.ProxyError):
            return "address_not_allowed"
        if isinstance(leaf, httpx.HTTPStatusError):
            if leaf.response.status_code in (401, 403):
                return "sign_in_failed" if has_credentials or leaf.response.status_code == 403 else "oauth_required"
            return "not_mcp" if leaf.response.status_code < 500 else "unreachable"
        if isinstance(leaf, httpx.TimeoutException | TimeoutError):
            return "timeout"
        if isinstance(leaf, McpError | ValueError):
            return "not_mcp"
    return "unreachable"


async def _run(url: str, headers: dict[str, str]) -> ProbeResult:
    has_credentials = bool(headers)
    async with mcp_http_client(
        headers=headers, timeout=settings.mcp.probe_timeout_seconds, local=is_local_server(url)
    ) as client:
        transport = await _preflight(client, url, has_credentials=has_credentials)
        if transport == TRANSPORT_SSE:
            await _check_sse(client, url, has_credentials=has_credentials)
    async with _session(url, transport, headers) as session:
        served = await _list_tools(session)
    if len(served) > settings.mcp.max_tools_per_server:
        return ProbeResult(ok=False, error_code="too_many_tools", transport=transport)
    snapshot = build_snapshot(_served(served), own=is_local_server(url))
    if served and not snapshot.tools and snapshot.dropped_bad_name:
        return ProbeResult(ok=False, error_code="bad_tool_names", transport=transport)
    return ProbeResult(ok=True, transport=transport, snapshot=snapshot, tools=snapshot.tools)


async def probe_server(url: str, headers: dict[str, str] | None = None) -> ProbeResult:
    """Test ``url`` as an MCP server with ``headers`` (the server's credentials, if any).

    Never raises for a server's failure — every one is a :class:`ProbeResult`
    with a code. Raises :class:`McpEgressUnavailable` when MCP is off here (no
    proxy), which the caller turns into a 503.

    One of the platform's own servers is taken as it is: only the catalogue
    names one, every address a user gives has passed ``check_url`` before.
    """
    if not settings.mcp.enabled:
        raise McpEgressUnavailable("MCP_GATEWAY_URL is not set")
    headers = dict(headers or {})
    try:
        checked = CheckedUrl(url=url, host=LOCAL_SERVERS_HOST) if is_local_server(url) else await check_url(url)
    except McpUrlError:
        return ProbeResult(ok=False, error_code="address_not_allowed")
    host_ref = hash_identifier(checked.host)
    started = time.monotonic()
    try:
        async with asyncio.timeout(settings.mcp.probe_timeout_seconds):
            result = await _run(checked.url, headers)
    except _ProbeFailure as failure:
        result = ProbeResult(ok=False, error_code=failure.code, resource_metadata=failure.resource_metadata)
    except TimeoutError:
        result = ProbeResult(ok=False, error_code="timeout")
    except McpEgressUnavailable:
        raise
    # A third-party server can fail in any way (HTTP status, TLS, protocol, a
    # proxy refusal, an anyio ExceptionGroup): every kind is a test outcome.
    except Exception as exc:  # noqa: BLE001 — classified, never swallowed silently
        code = _classify(exc, has_credentials=bool(headers))
        resource_metadata = next(
            (leaf.resource_metadata for leaf in _leaves(exc) if isinstance(leaf, _ProbeFailure)), None
        )
        result = ProbeResult(ok=False, error_code=code, resource_metadata=resource_metadata)
        logger.info("mcp_probe_failed", "An MCP connection test failed", host_ref=host_ref,
                    error_code=code, exception_type=type(exc).__name__)
    result.latency_ms = round((time.monotonic() - started) * 1000)
    logger.info("mcp_user_server_test", "Tested an MCP server", host_ref=host_ref, ok=result.ok,
                error_code=result.error_code, transport=result.transport, tool_count=len(result.tools))
    return result


__all__ = [
    "TRANSPORT_SSE",
    "TRANSPORT_STREAMABLE",
    "ProbeResult",
    "probe_server",
]
