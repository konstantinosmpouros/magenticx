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
with their ``server/tool`` key, server id, kind, hints and web-search flag in
``tool.metadata``. That metadata is how the rest of the harness reads an MCP
tool per run: the tool-choice filter and the approval gates take the key from
it (``utils.mcp_tools.get_tool_cache_key``), the approval modes whether it is
an MCP tool at all (every one asks in "Ask before changes"), and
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

**Tools switched off.** A bundle entry's ``disabled_tools`` (plan 51) are the
server's own names the user switched off in Plugins: they are dropped after
the rug-pull check (the hash covers the list as served) and before naming,
so no run, async task or workflow Tool step can bind or call them
(``mcp_tool_disabled``, counts and server id only).

**Secrets.** Header values exist in plaintext only inside the server's own
httpx client. Logs name the server id and kind, never a URL, header or value.

**Warm sessions.** Opening a session (connect through the proxy, handshake,
tool list) costs seconds, and a conversation runs turn after turn. So a run
that names its owner (``open_mcp_sessions(bundle, owner=user_id)``) borrows
its sessions from a pool, and leaves them open for the owner's next run for
``MCP_SESSION_IDLE_SECONDS`` (10 minutes) after the last use. A pooled session
belongs to one owner and one exact server configuration (URL, transport and
headers, keyed by a hash — a changed credential is another session), so one
user's session is never another's. A reused session idle over a minute must answer a ping
first, or it is replaced; its tool list is read again when it no longer
matches the approved hash, so a re-approval takes effect at once.
:func:`warm_mcp_sessions` opens them ahead of a run (voice mode starting).
"""
from __future__ import annotations

import asyncio
import contextlib
import functools
import hashlib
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
    is_local_server,
    mcp_http_client,
)
from core.settings import settings
from harness.tools.builtins import BUILTIN_BY_NAME
from schema.mcp_access import McpAccessBundle, McpServerAccess
from harness.agui.previews import image_previews, image_source
from utils.mcp_approvals import ApprovingSession, asks_for_approval, declare_protocol
from utils.mcp_images import model_image_blocks
from utils.mcp_items import ItemReader, item_reader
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
#: Whether the tool's server searches / fetches the web (its results are cited).
META_WEB_SEARCH = "mcp_web_search"
#: The platform's own rule for a reviewed connector's tool: ``read`` or ``guarded`` (plan 53); absent otherwise.
META_RULE = "mcp_rule"
RULE_READ = "read"
RULE_GUARDED = "guarded"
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
    tools_hash: str | None
    #: A web search server: its tools' results are read for citable sources.
    web_search: bool = False
    #: The server's own tool names switched off in Plugins (plan 51): never bound.
    disabled_tools: frozenset[str] = frozenset()
    #: A reviewed connector's tools that run without asking, and those that always ask (plan 53).
    read_tools: frozenset[str] = frozenset()
    guarded_tools: frozenset[str] = frozenset()


@dataclass(frozen=True)
class McpBoundTool:
    """One MCP tool of a run: the callable tool and what it is."""

    tool: BaseTool
    #: The definition as the model sees it (renamed, description cleaned).
    definition: types.Tool
    key: str
    server_id: str
    kind: str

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
    One of the platform's own servers is taken from the catalogue only.
    """
    if bundle is None:
        return []
    return [entry for server in bundle.servers if (entry := _user_entry(server)) is not None]


def _user_entry(server: McpServerAccess) -> _Server | None:
    """A catalogue or remote bundle entry ready to open, or None (logged)."""
    try:
        if not (server.kind == "catalogue" and is_local_server(server.url)):
            check_mcp_url(server.url or "")
    except McpEgressRefused:
        logger.warning("mcp_server_skipped", "MCP server URL refused by the egress rules",
                       server_id=server.id, server_kind=server.kind, reason="url_refused")
        return None
    return _Server(
        id=server.id, kind=server.kind, url=str(server.url), transport=server.transport,
        prefix=server.prefix or server.id, headers=server.header_values(),
        tools_hash=server.tools_hash, web_search=server.web_search,
        disabled_tools=frozenset(server.disabled_tools),
        read_tools=frozenset(server.read_tools), guarded_tools=frozenset(server.guarded_tools),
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
    ready: asyncio.Future[tuple[_LiveSession, list[types.Tool]]]
    close: asyncio.Event = field(default_factory=asyncio.Event)
    task: asyncio.Task[None] | None = None


def _http_client(server: _Server) -> httpx.AsyncClient:
    """``server``'s own proxied client; one that asks its own questions also gets the headers they need."""
    client = mcp_http_client(headers=server.headers, local=is_local_server(server.url))
    if asks_for_approval(server.url):
        client.event_hooks = {**client.event_hooks, "request": [*client.event_hooks["request"], declare_protocol]}
    return client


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
        _http_client(server) as client,
        streamable_http_client(server.url, http_client=client) as (read_stream, write_stream, _session_id),
    ):
        yield read_stream, write_stream


async def _list_tools(session: mcp.ClientSession | _LiveSession) -> list[types.Tool]:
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


class _LiveSession:
    """An open session's calls, each ended when the session itself ends.

    When a server refuses a request (a 401 once the user's sign-in lapsed, a
    timeout, a dropped connection) the SDK closes the whole session but leaves
    the call waiting for an answer that cannot come, and the run with it. So a
    call waits for its answer or for ``holder``, the task that holds the
    session open, whichever is first.
    """

    def __init__(self, session: mcp.ClientSession, holder: asyncio.Task[Any]) -> None:
        self._session = session
        self._holder = holder

    async def _until_lost(self, call: Awaitable[Any]) -> Any:
        waiting = asyncio.ensure_future(call)
        try:
            await asyncio.wait({waiting, self._holder}, return_when=asyncio.FIRST_COMPLETED)
            if waiting.done():
                return waiting.result()
        finally:
            waiting.cancel()
        raise ConnectionError(
            "the service closed the connection before it answered. It may be unreachable, or the user may need to "
            "sign in to it again in Plugins. Whether the action was done is not known."
        )

    async def call_tool(self, *args: Any, **kwargs: Any) -> Any:
        """``ClientSession.call_tool``, never outliving the session."""
        return await self._until_lost(self._session.call_tool(*args, **kwargs))

    async def send_request(self, *args: Any, **kwargs: Any) -> Any:
        """``ClientSession.send_request``, never outliving the session."""
        return await self._until_lost(self._session.send_request(*args, **kwargs))

    async def list_tools(self, *args: Any, **kwargs: Any) -> Any:
        """``ClientSession.list_tools``, never outliving the session."""
        return await self._until_lost(self._session.list_tools(*args, **kwargs))

    async def send_ping(self) -> Any:
        """``ClientSession.send_ping``, never outliving the session."""
        return await self._until_lost(self._session.send_ping())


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
            holder = asyncio.current_task()
            assert holder is not None  # a coroutine always runs in a task
            held.ready.set_result((_LiveSession(session, holder), served))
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


async def _await_ready(held: _Held) -> tuple[_LiveSession, list[types.Tool]] | str:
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
    session: _LiveSession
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
    if server.disabled_tools:
        switched_off = sum(1 for tool in served if tool.name in server.disabled_tools)
        if switched_off:
            logger.info("mcp_tool_disabled", "MCP tools switched off in Plugins left out of this run",
                        server_id=server.id, server_kind=server.kind, count=switched_off)
    kept: list[types.Tool] = []
    for tool in served:
        if tool.name in server.disabled_tools:
            continue
        reason = drop_reason(tool, own=is_local_server(server.url))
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


def _bind(candidate: _Candidate, name: str, *, can_ask: bool = False, reads: frozenset[str] = frozenset()) -> McpBoundTool:
    """The LangChain tool for one candidate, renamed and tagged.

    The adapter's call closes over the SERVED tool, so the session still calls
    the server by the name it knows. Its ``readOnlyHint`` / ``destructiveHint``
    are kept as the tool's category, for display only: they are the server's
    own claims, so no approval mode relaxes on them (every MCP tool asks in
    "Ask before changes"). Everything else a server put in ``annotations`` /
    ``_meta`` is left out of the metadata. ``reads``: the server's reviewed
    reading tools in this run, which tell the approval card what a call is about.
    """
    server = candidate.server
    definition = sanitized(candidate.served, name=name)
    clean_served = candidate.served.model_copy(update={"description": definition.description})
    # A server that asks the user itself before a sensitive call (Google's) needs its question shown.
    session = ApprovingSession(candidate.session, server.id, can_ask=can_ask) if asks_for_approval(server.url) else candidate.session
    tool = convert_mcp_tool_to_langchain_tool(session, clean_served, server_name=server.id)
    tool.name = name
    if getattr(tool, "coroutine", None) is not None:
        tool.coroutine = _with_readable_result(tool.coroutine)
        # On the function, not in the metadata: that is plain data, copied into traces.
        tool.coroutine.read_item = item_reader(
            candidate.session, server_id=server.id, kind=server.kind, reads=reads, tool=candidate.served.name)
    metadata: dict[str, Any] = {
        META_KEY: f"{server.id}/{candidate.served.name}",
        META_SERVER: server.id,
        META_KIND: server.kind,
        META_WEB_SEARCH: server.web_search,
    }
    # Guarded first: a name in both lists by mistake gets the careful answer.
    if candidate.served.name in server.guarded_tools:
        metadata[META_RULE] = RULE_GUARDED
    elif candidate.served.name in server.read_tools:
        metadata[META_RULE] = RULE_READ
    annotations = candidate.served.annotations
    if annotations is not None:
        for hint in ("readOnlyHint", "destructiveHint"):
            value = getattr(annotations, hint, None)
            if isinstance(value, bool):
                metadata[hint] = value
    tool.metadata = metadata
    return McpBoundTool(
        tool=tool, definition=definition, key=metadata[META_KEY], server_id=server.id,
        kind=server.kind,
    )


def item_reader_of(tool: Any) -> ItemReader | None:
    """What reads the item a call of ``tool`` is about (``utils.mcp_items``), when there is one."""
    return getattr(getattr(tool, "coroutine", None), "read_item", None)


def is_guarded(tool: Any) -> bool:
    """Whether a run's MCP tool always asks first (a reviewed connector's send, share or delete)."""
    metadata = getattr(tool, "metadata", None)
    return isinstance(metadata, dict) and metadata.get(META_RULE) == RULE_GUARDED


def build_run_tools(opened: Sequence[tuple[_Server, _LiveSession, list[types.Tool]]],
                    outcomes: dict[str, str], *, can_ask: bool = False) -> McpRunTools:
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
    reads: dict[str, frozenset[str]] = {
        server.id: frozenset(c.served.name for c in candidates if c.server is server and c.served.name in server.read_tools)
        for server, _, _ in opened
    }
    entries = [
        _bind(candidate, name, can_ask=can_ask, reads=reads[candidate.server.id])
        for candidate, name in zip(candidates, _model_names(candidates))
        if name is not None
    ]
    return McpRunTools(entries=entries, outcomes=outcomes)


# ---------------------------------------------------------------------------
# Warm sessions: the owner's pool
# ---------------------------------------------------------------------------
@dataclass
class _Pooled:
    """One owner's open session in the pool, and who is using it now."""

    held: _Held
    #: Runs using it right now; it is closed only when this is 0.
    users: int = 0
    #: When the last run let go of it (loop time).
    idle_since: float = 0.0
    #: The tool list read again after the approved hash moved (None: the opening one).
    served: list[types.Tool] | None = None
    #: The approved hash the list was last checked against: read again only when
    #: the approval moves, not on every run of a server that changed anyway.
    checked_hash: str | None = None


_pool: dict[str, _Pooled] = {}
_reaper: asyncio.Task[None] | None = None
#: Sessions being closed off the request path; held so the loop keeps them.
_closing: set[asyncio.Task[None]] = set()
#: How often idle sessions are looked for.
_REAP_EVERY_SECONDS = 30.0
#: A session used this recently is trusted without a ping: a server does not
#: expire a session a minute after it last answered, and the ping costs a round
#: trip through the proxy on every turn of a conversation.
_FRESH_SECONDS = 60.0


def _pool_key(owner: str, server: _Server) -> str:
    """The pool slot of ``owner``'s session to ``server``: its exact configuration, hashed.

    The headers (the owner's credential) are in the hash, so a new token is a
    new session; nothing of them is kept in the key itself.
    """
    digest = hashlib.sha256()
    parts = (owner, server.id, server.kind, server.url, server.transport,
             *sorted(f"{name}\0{value}" for name, value in server.headers.items()))
    for part in parts:
        digest.update(part.encode("utf-8"))
        digest.update(b"\0")
    return digest.hexdigest()


def _on_this_loop(task: asyncio.Task[Any] | None) -> bool:
    """Whether ``task`` belongs to the running event loop (a stopped loop's never can be used)."""
    return task is not None and task.get_loop() is asyncio.get_running_loop()


def _alive(held: _Held) -> bool:
    """Whether ``held``'s session is still open (or still opening) on this event loop."""
    if held.task is None or held.task.done() or not _on_this_loop(held.task):
        return False
    return not (held.ready.done() and (held.ready.cancelled() or held.ready.exception() is not None))


def _start(server: _Server) -> _Held:
    """Open ``server``'s session in its own holder task."""
    held = _Held(server=server, ready=asyncio.get_running_loop().create_future())
    held.task = asyncio.create_task(_hold(held), name=f"mcp-session:{server.id}")
    return held


def _close_later(holders: Sequence[_Held]) -> None:
    """Close sessions without making the caller wait for them."""
    if not holders:
        return
    task = asyncio.create_task(_close_all(holders))
    _closing.add(task)
    task.add_done_callback(_closing.discard)


def _evict(key: str) -> None:
    """Take a session out of the pool and close it."""
    pooled = _pool.pop(key, None)
    # A session of a loop that has stopped is only forgotten: it cannot be closed from here.
    if pooled is not None and _on_this_loop(pooled.held.task):
        _close_later([pooled.held])


def _acquire(owner: str, server: _Server) -> tuple[str, _Pooled, bool]:
    """The owner's open session to ``server`` (reused), or a new one; marked in use."""
    key = _pool_key(owner, server)
    pooled = _pool.get(key)
    if pooled is not None and not _alive(pooled.held):
        _evict(key)
        pooled = None
    reused = pooled is not None
    if pooled is None:
        pooled = _Pooled(held=_start(server))
        _pool[key] = pooled
        _ensure_reaper()
    pooled.users += 1
    return key, pooled, reused


def _release(key: str, pooled: _Pooled, *, ok: bool) -> None:
    """A run let go of a pooled session: kept warm if it worked, closed if not."""
    pooled.users = max(0, pooled.users - 1)
    if _pool.get(key) is not pooled:
        return  # already replaced or evicted
    if not ok:
        if pooled.users == 0:
            _evict(key)
        return
    pooled.idle_since = asyncio.get_running_loop().time()


def _ensure_reaper() -> None:
    """Start the task that closes sessions idle past the limit, once."""
    global _reaper
    if _reaper is None or _reaper.done() or not _on_this_loop(_reaper):
        _reaper = asyncio.create_task(_reap(), name="mcp-session-reaper")


async def _reap() -> None:
    """Close sessions nobody used for ``MCP_SESSION_IDLE_SECONDS``; stops when the pool is empty."""
    while _pool:
        await asyncio.sleep(_REAP_EVERY_SECONDS)
        now = asyncio.get_running_loop().time()
        for key, pooled in list(_pool.items()):
            idle = pooled.users == 0 and now - pooled.idle_since >= settings.mcp.session_idle_seconds
            if idle or not _alive(pooled.held):
                if pooled.users == 0:
                    _evict(key)


async def _still_answers(session: _LiveSession) -> bool:
    """Whether a reused session answers a ping (a server may have expired it)."""
    try:
        await asyncio.wait_for(session.send_ping(), settings.mcp.session_ping_seconds)
    except TimeoutError:
        return False
    # Any failure of a third-party server only means "open a new one".
    except Exception:
        return False
    return True


async def _ready_pooled(owner: str, server: _Server) -> tuple[str, _Pooled, tuple[_LiveSession, list[types.Tool]] | str]:
    """The owner's session to ``server``, ready for a run: reused if it still answers, else new."""
    key, pooled, reused = _acquire(owner, server)
    result = await _await_ready(pooled.held)
    fresh = asyncio.get_running_loop().time() - pooled.idle_since < _FRESH_SECONDS
    if reused and not fresh and not isinstance(result, str) and not await _still_answers(result[0]):
        pooled.users -= 1
        _evict(key)
        key, pooled, _ = _acquire(owner, server)
        result = await _await_ready(pooled.held)
    if isinstance(result, str):
        return key, pooled, result
    session, served = result
    served = pooled.served if pooled.served is not None else served
    stale = server.tools_hash is not None and served_tools_hash(served) != server.tools_hash
    if stale and reused and pooled.checked_hash != server.tools_hash:
        # The approved list moved since this session opened (a re-approval):
        # read the tools again rather than drop the server until it closes.
        # Once per approval: a server that changed its tools since the user
        # approved them stays dropped without a re-read on every run.
        pooled.checked_hash = server.tools_hash
        try:
            served = await asyncio.wait_for(_list_tools(session), settings.mcp.connect_timeout_seconds)
            pooled.served = served
        except TimeoutError:
            pass
        # A failed re-read keeps the list it had; the hash check decides.
        except Exception:
            pass
    return key, pooled, (session, served)


async def warm_mcp_sessions(bundle: McpAccessBundle | None, *, owner: str) -> int:
    """Open ``owner``'s sessions ahead of a run, so the run finds them warm.

    Returns how many are open. Nothing is opened with MCP off or pooling off.
    """
    if not settings.mcp.enabled or settings.mcp.session_idle_seconds <= 0:
        return 0
    servers = resolve_servers(bundle)
    results = await asyncio.gather(*(_ready_pooled(owner, server) for server in servers))
    opened = 0
    for key, pooled, result in results:
        ok = not isinstance(result, str)
        opened += ok
        _release(key, pooled, ok=ok)
    logger.info("mcp_sessions_warmed", "MCP sessions opened ahead of a run",
                server_count=len(servers), open_count=opened)
    return opened


async def close_mcp_pool() -> None:
    """Close every pooled session (the service is stopping)."""
    global _reaper
    if _reaper is not None and _on_this_loop(_reaper):
        _reaper.cancel()
    _reaper = None
    holders = [pooled.held for pooled in _pool.values() if _on_this_loop(pooled.held.task)]
    _pool.clear()
    await _close_all(holders)
    closing = [task for task in _closing if _on_this_loop(task)]
    if closing:
        await asyncio.wait(closing, timeout=_CLOSE_TIMEOUT_SECONDS)


# ---------------------------------------------------------------------------
# The run's sessions
# ---------------------------------------------------------------------------
def _report(servers: Sequence[_Server], results: Sequence[tuple[_LiveSession, list[types.Tool]] | str],
            reused: int = 0, *, can_ask: bool = False) -> McpRunTools:
    """The run's tools from each server's session (or why it has none)."""
    outcomes: dict[str, str] = {}
    opened: list[tuple[_Server, _LiveSession, list[types.Tool]]] = []
    for server, result in zip(servers, results):
        if isinstance(result, str):
            outcomes[server.id] = result
            logger.warning("mcp_session_unavailable", "MCP server unavailable; running without its tools",
                           server_id=server.id, server_kind=server.kind, outcome=result)
            continue
        session, served = result
        outcomes[server.id] = "ok"
        opened.append((server, session, served))
    run_tools = build_run_tools(opened, outcomes, can_ask=can_ask)
    logger.info("mcp_sessions_ready", "MCP sessions opened for the run",
                server_count=len(servers), open_count=len(opened), reused_count=reused,
                tool_count=len(run_tools.entries))
    return run_tools


@contextlib.asynccontextmanager
async def open_mcp_sessions(
    bundle: McpAccessBundle | None, *, owner: str | None = None, can_ask: bool = False,
) -> AsyncIterator[McpRunTools]:
    """Open the run's MCP sessions and yield its tools; close (or pool) them on exit.

    MCP off (no ``MCP_GATEWAY_URL``) yields no tools without touching the
    network — there is no direct route to fall back to. Otherwise every server
    of the bundle (none without one) opens in parallel within
    ``MCP_CONNECT_TIMEOUT_SECONDS``; a failed one is logged as
    ``mcp_session_unavailable`` and costs only its tools. With an ``owner``
    the sessions come from (and go back to) the owner's warm pool; without
    one they are opened for this run and closed after it. Anything the
    caller's own work raises inside the block propagates unchanged.

    ``can_ask``: the user is in the chat to answer a server's own question
    (``utils.mcp_approvals``); without them such a call is refused.
    """
    if not settings.mcp.enabled:
        logger.info("mcp_disabled", "MCP egress proxy not configured; running without MCP tools")
        yield McpRunTools()
        return
    servers = resolve_servers(bundle)
    if owner and settings.mcp.session_idle_seconds > 0:
        borrowed = await asyncio.gather(*(_ready_pooled(owner, server) for server in servers))
        try:
            reused = sum(1 for _key, pooled, _result in borrowed if pooled.idle_since > 0)
            yield _report(servers, [result for _key, _pooled, result in borrowed], reused, can_ask=can_ask)
        finally:
            for key, pooled, result in borrowed:
                _release(key, pooled, ok=not isinstance(result, str))
        return
    holders = [_start(server) for server in servers]
    try:
        results = await asyncio.gather(*(_await_ready(held) for held in holders))
        yield _report(servers, results, can_ask=can_ask)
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
    "META_RULE",
    "META_SERVER",
    "META_WEB_SEARCH",
    "RULE_GUARDED",
    "RULE_READ",
    "RESERVED_TOOL_NAMES",
    "McpBoundTool",
    "McpEgressUnavailable",
    "McpRunTools",
    "build_run_tools",
    "close_mcp_pool",
    "is_guarded",
    "open_mcp_sessions",
    "warm_mcp_sessions",
    "resolve_servers",
]
