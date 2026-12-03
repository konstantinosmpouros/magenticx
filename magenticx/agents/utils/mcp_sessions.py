"""One run's MCP sessions: one per server in its access bundle (plan 46 C1 + D3).

``open_mcp_sessions(bundle)`` opens one MCP session for every server the
run's access bundle names, and nothing else: there are no built-in or
pre-installed servers, so the bundle (built by the bridge from the run owner's
registry) is the only source of servers, and no bundle opens none. Each is its
own MCP session — streamable HTTP via the pinned ``mcp`` SDK, SSE when the
server says so — through the ``mcp_gateway`` egress proxy
(``core.security.mcp_egress``), with only that server's headers. The sessions open in parallel, each with its own deadline;
one that fails, times out, serves a bad tool list or changed since the user
approved it costs only its own tools, never the run.

What a run gets back is a :class:`McpRunTools`: the LangChain tools (converted
by the pinned ``langchain-mcp-adapters``), renamed for the model and tagged
with their ``server/tool`` key, server id, kind, trust and web-search flag in
``tool.metadata``. That metadata is how the rest of the harness reads an MCP
tool per run: the tool-choice filter and the approval gates take the key from
it (``utils.mcp_tools.get_tool_cache_key``), the approval modes the trust, and
``SourcesMiddleware`` cites only the tools whose server is a web search server
(asked of the agent, ``BaseAgent.is_web_search_tool``). Nothing of it is
process-wide: one user's tools are never visible to another's run.

**Naming** (contract §2). Catalogue tools keep their served names; a user's
remote server's tools are ``<prefix>__<tool>`` (cut to 64 characters with a
hash suffix). A catalogue name that collides with a framework tool or with
another server's tool is prefixed too.

**Rug pull.** A bundle entry with a ``tools_hash`` is the list the user
approved; a live list with another hash drops that server's tools for the run
(``mcp_tools_changed``, server id only).

**Secrets.** Header values exist in plaintext only inside the server's own
httpx client. Logs name the server id and kind, never a URL, header or value.
"""
from __future__ import annotations

import asyncio
import contextlib
import functools
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

import httpx
import mcp
from langchain_core.tools import BaseTool
from langchain_mcp_adapters.tools import convert_mcp_tool_to_langchain_tool
from mcp import types
from mcp.client.sse import sse_client
from mcp.client.streamable_http import streamable_http_client

from core.logging import get_logger
from core.security.mcp_egress import (
    McpEgressRefused,
    McpEgressUnavailable,
    check_mcp_url,
    mcp_http_client,
)
from core.settings import settings
from harness.tools.builtins import BUILTIN_BY_NAME
from schema.mcp_access import McpAccessBundle, McpServerAccess
from harness.agui.previews import image_previews, image_source
from utils.mcp_images import model_image_blocks
from utils.mcp_hygiene import (
    MAX_TOOLS_PER_RUN,
    MAX_TOOLS_PER_SERVER,
    drop_reason,
    prefixed_name,
    sanitized,
    served_tools_hash,
)

logger = get_logger(__name__)

#: Names a tool from an MCP server may never take: every prebuilt tool, and
#: deepagents' own ``task``. Compared case-insensitively.
RESERVED_TOOL_NAMES = frozenset(name.lower() for name in (*BUILTIN_BY_NAME, "task"))
#: Keys of ``tool.metadata`` this module sets.
META_KEY = "mcp_key"
META_SERVER = "mcp_server_id"
META_KIND = "mcp_server_kind"
META_TRUSTED = "mcp_trusted"
#: Whether the tool's server searches / fetches the web (its results are cited).
META_WEB_SEARCH = "mcp_web_search"
#: Pages of ``tools/list`` read at most (a server cannot keep a run listing).
_MAX_LIST_PAGES = 10
#: How long closing one session (its DELETE, the transport's teardown) may take.
_CLOSE_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class _Server:
    """One session to open: a bundle entry resolved to a URL and headers."""

    id: str
    kind: str
    url: str
    transport: str
    prefix: str
    headers: dict[str, str] = field(repr=False)
    trusted: bool
    tools_hash: str | None
    #: A web search server: its tools' results are read for citable sources.
    web_search: bool = False


@dataclass(frozen=True)
class McpBoundTool:
    """One MCP tool of a run: the callable tool and what it is."""

    tool: BaseTool
    #: The definition as the model sees it (renamed, description cleaned).
    definition: types.Tool
    key: str
    server_id: str
    kind: str
    trusted: bool

    @property
    def name(self) -> str:
        return self.tool.name


@dataclass
class McpRunTools:
    """The MCP tools one run may use, and how each server's session went."""

    entries: list[McpBoundTool] = field(default_factory=list)
    #: server id -> outcome: ok | failed | timeout | refused | changed | too_many_tools | over_run_cap
    outcomes: dict[str, str] = field(default_factory=dict)

    @property
    def tools(self) -> list[BaseTool]:
        return [entry.tool for entry in self.entries]

    @property
    def available(self) -> bool:
        """Whether at least one server's session is up."""
        return any(outcome == "ok" for outcome in self.outcomes.values())

    def by_name(self, name: str) -> McpBoundTool | None:
        return next((entry for entry in self.entries if entry.name == name), None)


# ---------------------------------------------------------------------------
# Which servers: the bundle resolved
# ---------------------------------------------------------------------------
def resolve_servers(bundle: McpAccessBundle | None) -> list[_Server]:
    """The sessions a run opens, in bundle order.

    No bundle (MCP off at the bridge, the bridge refused or was unreachable, a
    caller that has none) means no servers: there is no built-in one to fall
    back to. An entry without a URL, or with a URL the egress rules refuse
    (not https, not port 443, userinfo), is skipped and logged by server id.
    """
    if bundle is None:
        return []
    return [entry for server in bundle.servers if (entry := _user_entry(server)) is not None]


def _user_entry(server: McpServerAccess) -> _Server | None:
    """A catalogue or remote bundle entry ready to open, or None (logged)."""
    try:
        check_mcp_url(server.url or "")
    except McpEgressRefused:
        logger.warning("mcp_server_skipped", "MCP server URL refused by the egress rules",
                       server_id=server.id, server_kind=server.kind, reason="url_refused")
        return None
    return _Server(
        id=server.id, kind=server.kind, url=str(server.url), transport=server.transport,
        prefix=server.prefix or server.id, headers=server.header_values(),
        trusted=server.trusted, tools_hash=server.tools_hash, web_search=server.web_search,
    )


# ---------------------------------------------------------------------------
# One session, held open in its own task
# ---------------------------------------------------------------------------
@dataclass
class _Held:
    """One server's session as its holder task reports it.

    ``ready`` resolves to the open session and its served tool list (or the
    failure); ``close`` tells the holder to leave the session; ``task`` is the
    holder, set once it is started.
    """

    server: _Server
    ready: asyncio.Future[tuple[mcp.ClientSession, list[types.Tool]]]
    close: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task[None] | None = None


@contextlib.asynccontextmanager
async def _transport(server: _Server) -> AsyncIterator[tuple[Any, Any]]:
    """The read/write streams of ``server``'s session, over its own proxied client."""
    if server.transport == "sse":
        def factory(headers: dict[str, str] | None = None, timeout: httpx.Timeout | None = None,
                    auth: httpx.Auth | None = None) -> httpx.AsyncClient:
            return mcp_http_client(headers={**(headers or {}), **server.headers}, timeout=timeout)

        async with sse_client(
            server.url,
            timeout=settings.mcp.connect_timeout_seconds,
            sse_read_timeout=settings.mcp.read_timeout_seconds,
            httpx_client_factory=factory,
        ) as (read_stream, write_stream):
            yield read_stream, write_stream
        return
    async with (
        mcp_http_client(headers=server.headers) as client,
        streamable_http_client(server.url, http_client=client) as (read_stream, write_stream, _session_id),
    ):
        yield read_stream, write_stream


async def _list_tools(session: mcp.ClientSession) -> list[types.Tool]:
    """Every tool the server serves, following pagination a bounded number of pages."""
    tools: list[types.Tool] = []
    cursor: str | None = None
    for _ in range(_MAX_LIST_PAGES):
        page = await session.list_tools(cursor=cursor)
        tools.extend(page.tools)
        if len(tools) > MAX_TOOLS_PER_SERVER or not page.nextCursor:
            break
        cursor = page.nextCursor
    return tools


async def _hold(held: _Held) -> None:
    """Open ``held.server``'s session, report it, and keep it open until closed.

    Runs in its own task because the SDK's transports are anyio task groups:
    they must be entered and left in the same task, and the run's tool calls
    happen in others. Any failure before ``ready`` is reported there; one after
    it (the server went away mid-run) only ends the session — the tool calls
    then fail as tool errors the model reads.
    """
    try:
        async with (
            _transport(held.server) as (read_stream, write_stream),
            mcp.ClientSession(read_stream, write_stream) as session,
        ):
            await session.initialize()
            served = await _list_tools(session)
            held.ready.set_result((session, served))
            await held.close.wait()
    except asyncio.CancelledError:
        if not held.ready.done():
            held.ready.cancel()
        raise
    # A third-party server can fail in any way (HTTP status, TLS, protocol,
    # a proxy refusal, an anyio ExceptionGroup); whatever it is costs only
    # this server's tools, so every kind is caught here and reported by type.
    except Exception as exc:
        if not held.ready.done():
            held.ready.set_exception(exc)
        else:
            logger.warning("mcp_session_lost", "An MCP session ended during the run",
                           server_id=held.server.id, server_kind=held.server.kind,
                           exception_type=type(exc).__name__)


async def _await_ready(held: _Held) -> tuple[mcp.ClientSession, list[types.Tool]] | str:
    """The session and its tool list, or why it is not available (an outcome)."""
    try:
        return await asyncio.wait_for(asyncio.shield(held.ready), settings.mcp.connect_timeout_seconds)
    except TimeoutError:
        if held.task is not None:
            held.task.cancel()
        return "timeout"
    except asyncio.CancelledError:
        current = asyncio.current_task()
        if current is not None and current.cancelling():
            raise  # the run itself is being cancelled
        return "failed"  # the holder was cancelled before it reported
    except McpEgressRefused:
        return "refused"
    # Re-raised by the holder from the server's own failure; see _hold.
    except Exception:
        return "failed"


# ---------------------------------------------------------------------------
# Tools: hygiene, naming, conversion
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class _Candidate:
    server: _Server
    session: mcp.ClientSession
    served: types.Tool


def _accept_server_tools(
    server: _Server, served: list[types.Tool], outcomes: dict[str, str]
) -> list[types.Tool] | None:
    """The tools of ``server`` a run may see, or None when the whole server is dropped."""
    if len(served) > MAX_TOOLS_PER_SERVER:
        outcomes[server.id] = "too_many_tools"
        logger.warning("mcp_server_too_many_tools", "MCP server serves too many tools; its tools are dropped",
                       server_id=server.id, server_kind=server.kind, limit=MAX_TOOLS_PER_SERVER)
        return None
    if server.tools_hash is not None and served_tools_hash(served) != server.tools_hash:
        outcomes[server.id] = "changed"
        logger.warning("mcp_tools_changed", "MCP server's tools changed since they were approved; dropped for this run",
                       server_id=server.id, server_kind=server.kind)
        return None
    kept: list[types.Tool] = []
    for tool in served:
        reason = drop_reason(tool)
        if reason is not None:
            logger.warning("mcp_tool_dropped", "MCP tool refused by the tool rules",
                           server_id=server.id, server_kind=server.kind, reason=reason)
            continue
        kept.append(tool)
    return kept


def _model_names(candidates: Sequence[_Candidate]) -> list[str | None]:
    """The model-facing name of each candidate (None = dropped as a duplicate).

    Remote tools are always prefixed. A catalogue tool keeps its served name
    unless it is reserved, or another server's tool wants the same name — two
    catalogue tools that clash are both prefixed. A name still taken after
    prefixing is dropped (logged), never silently shadowing another tool.
    """
    wanted: dict[str, list[int]] = {}
    for index, candidate in enumerate(candidates):
        if candidate.server.kind != "remote":
            wanted.setdefault(candidate.served.name.lower(), []).append(index)
    names: list[str | None] = []
    taken: set[str] = set()
    for index, candidate in enumerate(candidates):
        server = candidate.server
        name = candidate.served.name
        if server.kind == "remote":
            name = prefixed_name(server.prefix, name)
        else:
            has_rival = any(i != index for i in wanted[name.lower()])
            if name.lower() in RESERVED_TOOL_NAMES or has_rival:
                name = prefixed_name(server.prefix, name)
        if name.lower() in taken or name.lower() in RESERVED_TOOL_NAMES:
            logger.warning("mcp_tool_name_collision", "MCP tool dropped: its name is already taken",
                           server_id=server.id, server_kind=server.kind)
            names.append(None)
            continue
        taken.add(name.lower())
        names.append(name)
    return names


def _readable_result(content: Any, artifact: Any) -> tuple[Any, list[Any] | None]:
    """An MCP tool's ``(content, artifact)`` made readable — and visible — to
    the model, and storable in the checkpoint.

    The adapter puts every non-text block of a result in the ``ToolMessage``
    artifact, as the MCP SDK's pydantic objects, which the model never reads:

    * **A text resource** is how servers return a file (GitHub's
      ``get_file_contents``): the content says "downloaded", the file itself
      sits in the artifact. Its text joins the content, under its URI.
    * **Images** (a rendered chart, a screenshot, an image file) go to the
      model as image content blocks (``utils.mcp_images``), the shape
      ``view_image`` returns, so the agent can see what the tool returned. The
      content becomes ``[text block, image blocks…]``.
    * **The checkpoint.** A resource's ``uri`` is a pydantic ``AnyUrl``, which
      the checkpointer's msgpack refuses (``Type is not msgpack serializable:
      ToolMessage``, the run failed at its next approval). What stays in the
      artifact is plain JSON: other blocks as dumped, and each image only as
      the card's small thumbnail (``image_previews``), never a second copy of
      the full image. The normalizer shows the text and those thumbnails.
    """
    if not artifact:
        return content, None
    texts: list[str] = []
    images: list[Any] = []
    rest: list[Any] = []
    for block in artifact:
        resource = getattr(block, "resource", None)
        text = getattr(resource, "text", None)
        if isinstance(text, str):
            uri = getattr(resource, "uri", None)
            texts.append(f"{uri}\n{text}" if uri else text)
            continue
        dumped = block.model_dump(mode="json") if hasattr(block, "model_dump") else block
        (images if image_source(dumped) else rest).append(dumped)
    if texts:
        parts = [content] if isinstance(content, str) and content else list(content or [])
        parts.extend(texts)
        content = parts[0] if len(parts) == 1 else "\n\n".join(str(part) for part in parts)
    if not images:
        return content, rest or None

    blocks, note = model_image_blocks(images)
    text = content if isinstance(content, str) else "\n\n".join(str(part) for part in content or [])
    text = "\n\n".join(part for part in (text, note) if part) or "The tool returned images."
    return [{"type": "text", "text": text}, *blocks], [*rest, *image_previews(images)]


def _with_readable_result(call: Callable[..., Awaitable[tuple[Any, Any]]]) -> Callable[..., Awaitable[tuple[Any, Any]]]:
    """Wrap the adapter's call so every result passes ``_readable_result``."""

    @functools.wraps(call)
    async def wrapped(*args: Any, **kwargs: Any) -> tuple[Any, list[Any] | None]:
        content, artifact = await call(*args, **kwargs)
        return _readable_result(content, artifact)

    return wrapped


def _bind(candidate: _Candidate, name: str) -> McpBoundTool:
    """The LangChain tool for one candidate, renamed and tagged.

    The adapter's call closes over the SERVED tool, so the session still calls
    the server by the name it knows. Hints are kept only for a trusted server
    (an untrusted one's tools are categorised destructive); everything else a
    server put in ``annotations`` / ``_meta`` is left out of the metadata.
    """
    server = candidate.server
    definition = sanitized(candidate.served, name=name)
    clean_served = candidate.served.model_copy(update={"description": definition.description})
    tool = convert_mcp_tool_to_langchain_tool(candidate.session, clean_served, server_name=server.id)
    tool.name = name
    if getattr(tool, "coroutine", None) is not None:
        tool.coroutine = _with_readable_result(tool.coroutine)
    metadata: dict[str, Any] = {
        META_KEY: f"{server.id}/{candidate.served.name}",
        META_SERVER: server.id,
        META_KIND: server.kind,
        META_TRUSTED: server.trusted,
        META_WEB_SEARCH: server.web_search,
    }
    annotations = candidate.served.annotations
    if server.trusted and annotations is not None:
        for hint in ("readOnlyHint", "destructiveHint"):
            value = getattr(annotations, hint, None)
            if isinstance(value, bool):
                metadata[hint] = value
    tool.metadata = metadata
    return McpBoundTool(
        tool=tool, definition=definition, key=metadata[META_KEY], server_id=server.id,
        kind=server.kind, trusted=server.trusted,
    )


def build_run_tools(opened: Sequence[tuple[_Server, mcp.ClientSession, list[types.Tool]]],
                    outcomes: dict[str, str]) -> McpRunTools:
    """Turn each opened session's tool list into the run's named, tagged tools."""
    candidates: list[_Candidate] = []
    for server, session, served in opened:
        accepted = _accept_server_tools(server, served, outcomes)
        if accepted is None:
            continue
        if len(candidates) + len(accepted) > MAX_TOOLS_PER_RUN:
            outcomes[server.id] = "over_run_cap"
            logger.warning("mcp_run_too_many_tools", "MCP tools over the per-run cap; this server's are dropped",
                           server_id=server.id, server_kind=server.kind, limit=MAX_TOOLS_PER_RUN)
            continue
        candidates.extend(_Candidate(server=server, session=session, served=tool) for tool in accepted)
    entries = [
        _bind(candidate, name)
        for candidate, name in zip(candidates, _model_names(candidates))
        if name is not None
    ]
    return McpRunTools(entries=entries, outcomes=outcomes)


# ---------------------------------------------------------------------------
# The run's sessions
# ---------------------------------------------------------------------------
@contextlib.asynccontextmanager
async def open_mcp_sessions(bundle: McpAccessBundle | None) -> AsyncIterator[McpRunTools]:
    """Open the run's MCP sessions and yield its tools; close them all on exit.

    MCP off (no ``MCP_GATEWAY_URL``) yields no tools without touching the
    network — there is no direct route to fall back to. Otherwise every server
    of the bundle (none without one) opens in parallel within
    ``MCP_CONNECT_TIMEOUT_SECONDS``; a failed one is logged as
    ``mcp_session_unavailable`` and costs only its tools. Anything the caller's
    own work raises inside the block propagates unchanged.
    """
    if not settings.mcp.enabled:
        logger.info("mcp_disabled", "MCP egress proxy not configured; running without MCP tools")
        yield McpRunTools()
        return
    servers = resolve_servers(bundle)
    loop = asyncio.get_running_loop()
    holders: list[_Held] = []
    for server in servers:
        held = _Held(server=server, ready=loop.create_future())
        held.task = asyncio.create_task(_hold(held), name=f"mcp-session:{server.id}")
        holders.append(held)
    try:
        results = await asyncio.gather(*(_await_ready(held) for held in holders))
        outcomes: dict[str, str] = {}
        opened: list[tuple[_Server, mcp.ClientSession, list[types.Tool]]] = []
        for held, result in zip(holders, results):
            if isinstance(result, str):
                outcomes[held.server.id] = result
                logger.warning("mcp_session_unavailable", "MCP server unavailable; running without its tools",
                               server_id=held.server.id, server_kind=held.server.kind, outcome=result)
                continue
            session, served = result
            outcomes[held.server.id] = "ok"
            opened.append((held.server, session, served))
        run_tools = build_run_tools(opened, outcomes)
        logger.info("mcp_sessions_ready", "MCP sessions opened for the run",
                    server_count=len(servers), open_count=len(opened), tool_count=len(run_tools.entries))
        yield run_tools
    finally:
        await _close_all(holders)


async def _close_all(holders: Sequence[_Held]) -> None:
    """Close every session in its own task, each within a short deadline."""
    for held in holders:
        held.close.set()
    tasks = [held.task for held in holders if held.task is not None]
    if not tasks:
        return
    done, pending = await asyncio.wait(tasks, timeout=_CLOSE_TIMEOUT_SECONDS)
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.wait(pending, timeout=_CLOSE_TIMEOUT_SECONDS)
    for task in done:
        if not task.cancelled():
            task.exception()  # retrieved, so a holder's late failure is never "unretrieved"


__all__ = [
    "META_KEY",
    "META_KIND",
    "META_SERVER",
    "META_TRUSTED",
    "META_WEB_SEARCH",
    "RESERVED_TOOL_NAMES",
    "McpBoundTool",
    "McpEgressUnavailable",
    "McpRunTools",
    "build_run_tools",
    "open_mcp_sessions",
    "resolve_servers",
]
