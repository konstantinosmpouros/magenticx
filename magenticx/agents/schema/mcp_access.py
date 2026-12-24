"""The MCP access bundle: which MCP servers one run may open, and how (plan 46 §2).

The bridge builds it per run from the run owner's registry and secrets and
sends it beside the run config (``mcp_access`` on the stream / resume body, or
the answer of ``POST /v1/internal/credentials`` for background work). It holds
live credentials, so it is held in memory for the run and nothing else: never
copied into the LangGraph ``configurable`` / ``context`` (checkpointed), Redis,
a task row, a log line or a trace. Header values are ``SecretStr``, so a
``repr`` or a ``model_dump()`` of the bundle shows ``**********``; the values
are read only when a session's httpx client is built.
"""
from __future__ import annotations

import re
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

#: A server id: a catalogue id (``github``, ``notion``) or ``r-<slug>``.
SERVER_ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,63}$"
#: The id prefix of a server a user added themselves (never declarable in an agent).
USER_SERVER_PREFIX = "r-"
#: The model-facing prefix of a user's remote server's tools.
PREFIX_PATTERN = r"^[A-Za-z0-9_-]{1,40}$"
#: Most servers one run may carry (the bridge's per-user registry cap).
MAX_SERVERS = 20
#: Most headers one server may carry, and the longest value.
MAX_HEADERS = 8
MAX_HEADER_VALUE_CHARS = 8192
#: Most tool names one server may switch off (plan 51; a server serves at most 100 tools).
MAX_DISABLED_TOOLS = 100

_HEADER_NAME = re.compile(r"^[A-Za-z0-9-]{1,64}$")
#: Headers our client sets itself, which a bundle may never override.
_RESERVED_HEADERS = frozenset({
    "host", "content-length", "transfer-encoding", "connection", "proxy-authorization",
    "proxy-connection", "upgrade", "te", "trailer", "accept", "content-type",
    "mcp-session-id", "mcp-protocol-version", "cookie",
})


class McpServerAccess(BaseModel):
    """One server a run may open: a server the run's owner added to their own
    registry in the bridge — a ``catalogue`` vendor pick or a ``remote`` custom
    server. There are no built-in servers: every entry carries its URL and its
    own headers (credentials included), and only that server's session ever
    sees them. ``trusted`` is accepted and ignored: approvals no longer
    depend on it (the mode alone decides), and a bridge mid-rollout may still
    send it. ``tools_hash`` is the
    snapshot the user approved; a live list that differs drops the server's
    tools for the run. ``web_search=True`` marks a server that searches or
    fetches the web: its tools' results are read for citable sources
    (``[src:ID]``, plan 42); no other server's results ever are.
    """

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(pattern=SERVER_ID_PATTERN)
    kind: Literal["catalogue", "remote"]
    url: str | None = Field(default=None, max_length=2048)
    transport: Literal["streamable_http", "sse"] = "streamable_http"
    prefix: str | None = Field(default=None, pattern=PREFIX_PATTERN)
    headers: dict[str, SecretStr] = Field(default_factory=dict)
    #: Ignored (see the class doc); kept only so a bundle that still carries it validates.
    trusted: bool = False
    tools_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    #: The server searches / fetches the web: its tools' results are cited.
    #: Default False keeps a bundle from a bridge that predates the flag valid.
    web_search: bool = False
    #: Plan 51: the server's own tool names the user switched off in Plugins for
    #: every agent; never bound. Default empty keeps an older bridge's bundle valid.
    disabled_tools: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list, max_length=MAX_DISABLED_TOOLS)
    #: Plan 53: tools of a connector the platform reviewed. ``read_tools`` run without asking in
    #: "Ask before changes"; ``guarded_tools`` (send, share, delete) ask in every mode. By the
    #: server's own names; both empty for every server nobody reviewed.
    read_tools: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list, max_length=MAX_DISABLED_TOOLS)
    guarded_tools: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list, max_length=MAX_DISABLED_TOOLS)

    @field_validator("headers")
    @classmethod
    def _check_headers(cls, value: dict[str, SecretStr]) -> dict[str, SecretStr]:
        """Header names a client may send, values without line breaks, sizes capped.

        The error messages name the header, never its value.
        """
        if len(value) > MAX_HEADERS:
            raise ValueError(f"at most {MAX_HEADERS} headers per server")
        for name, secret in value.items():
            if not _HEADER_NAME.match(name) or name.lower() in _RESERVED_HEADERS:
                raise ValueError(f"header {name[:64]!r} is not allowed")
            raw = secret.get_secret_value()
            if len(raw) > MAX_HEADER_VALUE_CHARS or any(ch in raw for ch in "\r\n\x00"):
                raise ValueError(f"header {name!r} has an invalid value")
        return value

    def header_values(self) -> dict[str, str]:
        """The plaintext headers, for building this server's own httpx client only."""
        return {name: secret.get_secret_value() for name, secret in self.headers.items()}


class McpAccessBundle(BaseModel):
    """The servers one run may open (``servers`` ids unique)."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    servers: list[McpServerAccess] = Field(default_factory=list, max_length=MAX_SERVERS)

    @field_validator("servers")
    @classmethod
    def _unique_ids(cls, value: list[McpServerAccess]) -> list[McpServerAccess]:
        ids = [server.id for server in value]
        if len(ids) != len(set(ids)):
            raise ValueError("server ids must be unique")
        return value


class CredentialsResponse(BaseModel):
    """The bridge's answer to ``POST /v1/internal/credentials``."""

    model_config = ConfigDict(extra="ignore")

    mcp_access: McpAccessBundle | None = None


class McpWarmRequest(BaseModel):
    """``POST /mcp/warm``: open a user's MCP sessions ahead of their next run."""

    model_config = ConfigDict(extra="forbid")

    user_id: str = Field(min_length=1, max_length=64)
    mcp_access: McpAccessBundle | None = Field(default=None, repr=False)


class McpWarmResponse(BaseModel):
    """How many of the user's sessions are open and warm."""

    opened: int


__all__ = [
    "MAX_SERVERS",
    "USER_SERVER_PREFIX",
    "CredentialsResponse",
    "McpAccessBundle",
    "McpServerAccess",
    "McpWarmRequest",
    "McpWarmResponse",
]
