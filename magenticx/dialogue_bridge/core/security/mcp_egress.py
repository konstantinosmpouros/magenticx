"""The one httpx client the bridge uses for every MCP and MCP-OAuth connection (plan 46 §3).

The connection test, OAuth discovery, the token, refresh and revocation calls
all reach addresses a user typed (or a server they named advertised). Every
one of them goes out through ``mcp_gateway``, the stack's egress proxy
(Smokescreen), which refuses any non-public destination at connect time. This
module is the client half of the same policy, and the half the proxy cannot
see:

* **The proxy, always.** The client is built with ``proxy=MCP_GATEWAY_URL``
  and ``trust_env=False`` (no ``HTTP(S)_PROXY`` / ``NO_PROXY`` / ``.netrc``
  from the environment can change the route). With no proxy configured there
  is no client at all — :class:`McpEgressUnavailable` — never a direct
  connection.
* **https, port 443, no userinfo** — checked on every request before it is
  sent (:func:`check_mcp_url`). Smokescreen has no port-wide rule, so this is
  where "443 only" (plan 46 decision 10) is enforced.
* **No redirects** (``follow_redirects=False``): a redirect from an MCP or
  OAuth endpoint is an answer, never followed.

The one exception is ``local=True``: the platform's own servers (the
``mcp_servers`` container) are neighbours, not destinations. That client goes
to them directly and to nothing else (:func:`check_local_url`).

The agents service has its own copy of this module for its MCP sessions.

Tests drive the clients through an in-process transport
(:func:`set_test_transport`), which production refuses.
"""
from __future__ import annotations

import httpx

from core.settings import settings

#: The only port an MCP server (or its OAuth endpoints) may be reached on.
MCP_PORT = 443
#: The container of the platform's own MCP servers (``mcp_gateway/servers``), beside us on ``mcp_net``.
LOCAL_SERVERS_HOST = "mcp_servers"
#: Environments in which a test transport may replace the proxy.
_TEST_ENVS = frozenset({"development", "test"})

_test_transport: httpx.AsyncBaseTransport | None = None


class McpEgressRefused(httpx.RequestError):
    """A request this service will not send (wrong scheme, port or userinfo).
    Raised before connecting; the message names no URL."""


class McpEgressUnavailable(RuntimeError):
    """MCP is off on this deployment: no egress proxy is configured."""


def check_mcp_url(url: str | httpx.URL) -> httpx.URL:
    """``url`` parsed, if an MCP client may send to it: https, port 443, no userinfo.

    Raises :class:`McpEgressRefused` otherwise. The address itself is the
    proxy's to judge (it resolves and connects in one step).
    """
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, TypeError) as exc:
        raise McpEgressRefused("MCP server URL is not a valid URL") from exc
    if parsed.scheme != "https":
        raise McpEgressRefused("MCP servers are reached over https only")
    if not parsed.host:
        raise McpEgressRefused("MCP server URL has no host")
    if parsed.port not in (None, MCP_PORT):
        raise McpEgressRefused("MCP servers are reached on port 443 only")
    if parsed.userinfo:
        raise McpEgressRefused("MCP server URL must not carry credentials")
    return parsed


def is_local_server(url: str | httpx.URL | None) -> bool:
    """Whether ``url`` is one of the platform's own MCP servers (the ``mcp_servers`` container).

    They sit beside us on ``mcp_net``, so they are the one MCP address reached
    directly and over plain http. Only a catalogue entry (written by a
    migration) can name one: the URL rules refuse it from a user
    (``engine.agents.mcp_url_guard``).
    """
    try:
        parsed = httpx.URL(url or "")
    except (httpx.InvalidURL, TypeError):
        return False
    return parsed.scheme == "http" and parsed.host == LOCAL_SERVERS_HOST and not parsed.userinfo


def check_local_url(url: str | httpx.URL) -> httpx.URL:
    """``url`` parsed, if it is one of the platform's own servers; raises :class:`McpEgressRefused` otherwise."""
    if not is_local_server(url):
        raise McpEgressRefused("Not one of the platform's own MCP servers")
    return httpx.URL(url)


async def _refuse_disallowed(request: httpx.Request) -> None:
    """httpx request hook: the URL rules, on every request the client sends."""
    try:
        check_mcp_url(request.url)
    except McpEgressRefused as exc:
        raise McpEgressRefused(str(exc), request=request) from None


async def _refuse_not_local(request: httpx.Request) -> None:
    """The same hook for a client of the platform's own servers: nothing but them."""
    try:
        check_local_url(request.url)
    except McpEgressRefused as exc:
        raise McpEgressRefused(str(exc), request=request) from None


def set_test_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """Route every MCP client through ``transport`` instead of the proxy (tests only).

    Refused outside development/test, so no configuration can switch the
    proxy off in production.
    """
    global _test_transport
    if transport is not None and settings.app.env not in _TEST_ENVS:
        raise RuntimeError("A test transport for MCP egress is refused outside development/test.")
    _test_transport = transport


def mcp_http_client(
    *,
    headers: dict[str, str] | None = None,
    timeout: httpx.Timeout | float | None = None,
    local: bool = False,
) -> httpx.AsyncClient:
    """An ``httpx.AsyncClient`` for one MCP server or OAuth endpoint, through ``mcp_gateway``.

    ``headers`` are that one server's (its credentials included): a client is
    never shared between servers. ``local`` is for one of the platform's own
    servers: direct, and to them only. Raises :class:`McpEgressUnavailable`
    when no proxy is configured (MCP is off, local servers included).
    """
    proxy = settings.mcp.gateway_url.strip()
    if not proxy:
        raise McpEgressUnavailable("MCP_GATEWAY_URL is not set")
    if timeout is None:
        timeout = httpx.Timeout(settings.mcp.oauth_http_timeout_seconds)
    common = {
        "headers": headers,
        "timeout": timeout,
        "follow_redirects": False,
        "trust_env": False,
        "event_hooks": {"request": [_refuse_not_local if local else _refuse_disallowed]},
    }
    if _test_transport is not None:
        return httpx.AsyncClient(transport=_test_transport, **common)
    if local:
        return httpx.AsyncClient(**common)
    return httpx.AsyncClient(proxy=proxy, **common)


__all__ = [
    "LOCAL_SERVERS_HOST",
    "MCP_PORT",
    "McpEgressRefused",
    "McpEgressUnavailable",
    "check_local_url",
    "check_mcp_url",
    "is_local_server",
    "mcp_http_client",
    "set_test_transport",
]
