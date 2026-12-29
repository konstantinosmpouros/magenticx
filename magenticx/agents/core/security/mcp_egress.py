"""The one httpx client every MCP connection of this service uses (plan 46 §3).

Every MCP session — each one to a server a user added to their registry —
goes out through ``mcp_gateway``, the stack's egress proxy (Smokescreen). The
proxy refuses any non-public destination at connect time; this module is the
client half of the same policy, and the half that owns what the proxy cannot
see or filter:

* **The proxy, always.** The client is built with ``proxy=MCP_GATEWAY_URL``
  and ``trust_env=False`` (no ``HTTP(S)_PROXY`` / ``NO_PROXY`` / ``.netrc``
  from the environment can change the route). With no proxy configured there
  is no client at all — :class:`McpEgressUnavailable` — never a direct
  connection.
* **https, port 443, no userinfo** — checked on every request, redirects
  included, before anything is sent (:func:`check_mcp_url`). Smokescreen has
  no port-wide rule, so this is where "443 only" (plan 46 decision 10) is
  enforced.
* **No redirects followed by httpx** (``follow_redirects=False``). The MCP SDK
  follows a same-origin redirect itself (scheme, host and port unchanged);
  that hop passes the same request check.

The same proxy carries a user's own **custom model server** (plan 47 §3.12):
its base URL arrives per request in ``X-Provider-Endpoints`` and is reached
only through this proxy, never directly. Its clients (``endpoint=True``) use
:func:`check_endpoint_url` instead: http or https on any port, since
self-hosted servers (vLLM, Ollama) mostly speak plain http on their own port. :func:`mcp_sync_http_client` is the
synchronous twin, for the SDK clients (OpenAI's) that also take a sync client.

The bridge has its own copy of this module for its MCP test and OAuth calls.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable

import httpx

from core.settings import settings

#: The only port an MCP server may be reached on (plan 46 decision 10).
MCP_PORT = 443
#: The container of the platform's own MCP servers (``mcp_gateway/servers``), beside us on ``mcp_net``.
LOCAL_SERVERS_HOST = "mcp_servers"


class McpEgressRefused(httpx.RequestError):
    """A request this service will not send to an MCP server (wrong scheme,
    port or userinfo). Raised before connecting; the message names no URL."""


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
    migration) can name one, never a user's own server
    (``utils.mcp_sessions``).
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


def check_endpoint_url(url: str | httpx.URL) -> httpx.URL:
    """``url`` parsed, if a custom model server may be called at it: http(s), any port, no userinfo.

    Raises :class:`McpEgressRefused` otherwise. As for MCP, the address itself
    is the proxy's to judge.
    """
    try:
        parsed = httpx.URL(url)
    except (httpx.InvalidURL, TypeError) as exc:
        raise McpEgressRefused("Custom server URL is not a valid URL") from exc
    if parsed.scheme not in ("http", "https"):
        raise McpEgressRefused("Custom servers are reached over http or https only")
    if not parsed.host:
        raise McpEgressRefused("Custom server URL has no host")
    if parsed.userinfo:
        raise McpEgressRefused("Custom server URL must not carry credentials")
    return parsed


def _refuse(check: Callable[[httpx.URL], httpx.URL], request: httpx.Request) -> None:
    """Run ``check`` on a request's URL; a refusal carries the request, never the URL."""
    try:
        check(request.url)
    except McpEgressRefused as exc:
        raise McpEgressRefused(str(exc), request=request) from None


def _sync_hook(check: Callable[[httpx.URL], httpx.URL]) -> Callable[[httpx.Request], None]:
    """The sync client's request hook: the URL rules, on every request the client sends."""
    def hook(request: httpx.Request) -> None:
        _refuse(check, request)
    return hook


def _async_hook(check: Callable[[httpx.URL], httpx.URL]) -> Callable[[httpx.Request], Awaitable[None]]:
    """The async client's request hook: the same URL rules as :func:`_sync_hook`."""
    async def hook(request: httpx.Request) -> None:
        _refuse(check, request)
    return hook


def _proxy_url() -> str:
    """The egress proxy's address; :class:`McpEgressUnavailable` when none is configured."""
    proxy = settings.mcp.mcp_gateway_url.strip()
    if not proxy:
        raise McpEgressUnavailable("MCP_GATEWAY_URL is not set")
    return proxy


def _default_timeout() -> httpx.Timeout:
    """The MCP connect and read timeouts, for a client the caller gave none."""
    return httpx.Timeout(settings.mcp.read_timeout_seconds, connect=settings.mcp.connect_timeout_seconds)


def mcp_http_client(
    *,
    headers: dict[str, str] | None = None,
    timeout: httpx.Timeout | float | None = None,
    endpoint: bool = False,
    local: bool = False,
) -> httpx.AsyncClient:
    """An ``httpx.AsyncClient`` for one MCP server session, through ``mcp_gateway``.

    ``headers`` are that one server's (its credentials included): a client is
    never shared between servers. ``timeout`` defaults to the MCP settings'
    connect and read timeouts. ``endpoint`` applies a custom model server's
    URL rules instead of MCP's. ``local`` is for one of the platform's own
    servers: direct, and to them only. Raises :class:`McpEgressUnavailable`
    when no proxy is configured (MCP is off, local servers included).
    """
    proxy = _proxy_url()
    if timeout is None:
        timeout = _default_timeout()
    check = check_local_url if local else check_endpoint_url if endpoint else check_mcp_url
    return httpx.AsyncClient(
        proxy=None if local else proxy,
        headers=headers,
        timeout=timeout,
        follow_redirects=False,
        trust_env=False,
        event_hooks={"request": [_async_hook(check)]},
    )


def mcp_sync_http_client(
    *,
    headers: dict[str, str] | None = None,
    timeout: httpx.Timeout | float | None = None,
    endpoint: bool = False,
) -> httpx.Client:
    """The synchronous twin of :func:`mcp_http_client`: same proxy, same URL rules, no redirects.

    An SDK client that is given an async client still builds a sync one for
    its sync calls; handing it this one means no call of it can go direct.
    """
    proxy = _proxy_url()
    if timeout is None:
        timeout = _default_timeout()
    return httpx.Client(
        proxy=proxy,
        headers=headers,
        timeout=timeout,
        follow_redirects=False,
        trust_env=False,
        event_hooks={"request": [_sync_hook(check_endpoint_url if endpoint else check_mcp_url)]},
    )


__all__ = [
    "LOCAL_SERVERS_HOST",
    "MCP_PORT",
    "McpEgressRefused",
    "McpEgressUnavailable",
    "check_endpoint_url",
    "check_local_url",
    "check_mcp_url",
    "is_local_server",
    "mcp_http_client",
    "mcp_sync_http_client",
]
