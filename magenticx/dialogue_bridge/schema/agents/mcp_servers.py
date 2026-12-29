"""Plugins → MCP servers (plan 46 Part D): the registry, the catalogue, tests, OAuth and ``mcp.json``.

Wire shapes of ``/v1/plugins/{user_id}/mcp-servers[...]`` (snake_case; the UI
maps them in ``shared/lib/api/plugins.ts``) and of the internal credentials
route. Secret inputs (an authorization token, a custom header's value, the
JSON view's variables) are ``SecretStr``: they never appear in a ``repr``, and
a validation error never echoes them (the bridge's 422 handler drops inputs).
No response model has a field that could carry a secret value.
"""
from __future__ import annotations

from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictBool,
    field_validator,
    model_validator,
)

from schema.base import UTCDateTime

#: A server id: a catalogue id (``github``, ``notion``) or ``r-<slug>``.
MCP_SERVER_ID_PATTERN = r"^[a-z0-9][a-z0-9_-]{0,63}$"
#: A custom header's name (the value is a secret).
MCP_HEADER_NAME_PATTERN = r"^[A-Za-z0-9-]{1,64}$"
#: Plan 51: the most tool names one server can switch off (a server has at most 100 tools).
MAX_DISABLED_TOOLS = 100
#: Plan 51: the longest tool name ``disabled_tools`` accepts.
MAX_TOOL_NAME_CHARS = 128

McpHealth = Literal["unknown", "ok", "auth_required", "unreachable", "blocked", "changed"]
McpTransport = Literal["streamable_http", "sse"]
McpTestErrorCode = Literal[
    "unreachable", "address_not_allowed", "sign_in_failed", "oauth_required",
    "not_mcp", "too_many_tools", "bad_tool_names", "timeout",
]


# ---------------------------------------------------------------------------
# The list
# ---------------------------------------------------------------------------
class McpToolOut(BaseModel):
    """One tool of a server: the server's own name and description (sanitised) and access."""

    name: str
    description: str = ""
    read_only: bool = False
    destructive: bool = True
    #: A reviewed connector's rule for it: ``read`` (runs without asking), ``write`` (asks by the
    #: approval mode), ``guarded`` (always asks). None where we reviewed nothing.
    rule: Literal["read", "write", "guarded"] | None = None


class McpSecretOut(BaseModel):
    """A server's saved key: its state always; hint, dates and use count only in the fresh-sign-in window."""

    state: Literal["saved", "missing"]
    hint: str | None = None
    created_at: str | None = None
    last_used_at: str | None = None
    uses_today: int | None = None


class McpOAuthOut(BaseModel):
    """An OAuth server's connection state."""

    state: Literal["connected", "connect_needed", "reconnect_needed"]
    #: Who signed in, as the provider named them; None when it does not say.
    account: str | None = None
    #: The access the user gave a connector with levels; None where there are none.
    access: Literal["read", "write"] | None = None


class McpPendingToolChange(BaseModel):
    """What changed in a server's tool list since the user approved it."""

    added: list[str] = Field(default_factory=list)
    removed: list[str] = Field(default_factory=list)
    changed: list[str] = Field(default_factory=list)


class McpKeyOut(BaseModel):
    """How a catalogue server takes the user's own key (never the key itself).

    ``header`` is where it goes (``None`` = ``Authorization: Bearer``);
    ``optional`` marks a server that also runs without one, at the vendor's
    free limits; ``url`` is the vendor's page for getting a key.
    """

    header: str | None = None
    optional: bool = False
    url: str | None = None


class McpReplacedOut(BaseModel):
    """What a catalogue add with ``replace_server_id`` did with the custom server it replaced.

    ``key_carried``: its stored key now belongs to the catalogue server.
    ``key_required``: it held a key that could not be carried (another header
    than the entry's, or an OAuth sign-in), so the user enters the key again.
    """

    server_id: str
    key_carried: bool = False
    key_required: bool = False
    prefs_moved: int = 0


class McpServerOut(BaseModel):
    """One of the user's servers (contract §4 ``McpServer``).

    ``web_search``: the server searches the web, so its tool results get
    source citations in answers — a catalogue server's entry flag (read-only),
    a remote server's user choice. ``key``: a catalogue server that takes the
    user's key (its entry's description), so the page can offer Add key even
    while the server runs keyless; ``None`` for every other server.
    ``logo_host``: the site whose icon is the server's logo (its catalogue
    entry's vendor site, else its URL's registrable domain), served by the
    bridge's icon proxy.
    """

    id: str
    kind: Literal["catalogue", "remote"]
    catalogue_id: str | None = None
    name: str
    url: str | None = None
    transport: McpTransport | None = None
    auth_type: Literal["none", "token", "header", "oauth"] = "none"
    auth_header: str | None = None
    enabled: bool
    #: Kept (column + API) but unused for approvals: the approval mode alone decides.
    trusted: bool
    web_search: bool = False
    health: McpHealth = "unknown"
    last_checked_at: str | None = None
    last_error_code: str | None = None
    tools: list[McpToolOut] = Field(default_factory=list)
    secret: McpSecretOut | None = None
    oauth: McpOAuthOut | None = None
    pending_tool_change: McpPendingToolChange | None = None
    key: McpKeyOut | None = None
    logo_host: str | None = None
    #: Plan 51: the server's own tool names switched off for every agent.
    disabled_tools: list[str] = Field(default_factory=list)
    #: Plan 51: the last successful test's or re-list's time, in ms.
    last_latency_ms: int | None = None
    #: Set only on the answer to a catalogue add that replaced a custom server.
    replaced: McpReplacedOut | None = None


#: The catalogue filter's kinds (``ck_mcp_catalogue_entries_category``, migration 0076).
McpCatalogueCategory = Literal[
    "docs", "search", "dev", "data", "observability", "productivity", "comms", "content",
    "image", "video", "audio", "3d", "finance", "automation", "maps",
]


class McpCatalogueEntryOut(BaseModel):
    """One server the platform offers to add (contract §4 ``McpCatalogueEntry``)."""

    id: str
    kind: Literal["vendor_remote"]
    name: str
    description: str = ""
    logo: str | None = None
    url: str | None = None
    auth_type: Literal["none", "token", "oauth"] = "none"
    tools_hint: list[str] = Field(default_factory=list)
    #: Plan 51: the tools as the vendor's own docs list them (curated by migrations, never a user's list).
    tools_preview: list[McpToolOut] = Field(default_factory=list)
    #: A web search server: its results get source citations (set by migrations).
    web_search: bool = False
    #: A ``token`` entry's key: where it goes, whether it is optional, where to get one.
    key: McpKeyOut | None = None
    #: The vendor's site, whose icon (via the bridge's icon proxy) is the logo.
    logo_host: str | None = None
    #: The catalogue filter's kind: what the server is for (migration 0076).
    category: McpCatalogueCategory = "dev"
    added: bool = False
    #: The user's server at this entry's address: the entry itself, or a custom server added by URL.
    added_server_id: str | None = None
    #: ``added`` because a custom server lives at the entry's URL ("Added by URL").
    added_by_url: bool = False
    #: Plan 53: the access levels a connector offers; empty for every other server.
    access_levels: list[Literal["read", "write"]] = Field(default_factory=list)
    #: Whether changing the access is a new sign-in (the provider grants it) or ours alone.
    access_by_sign_in: bool = False
    #: Whether we reviewed its tools: our own rules say which run, ask or always ask.
    reviewed: bool = False
    #: The provider's page where the user picks the repositories it may reach (GitHub).
    repositories_url: str | None = None
    #: Disconnecting cancels the access at the provider too; false where it gives apps no way to (Microsoft).
    ends_at_provider: bool = True
    #: False while it needs the platform's own app at the provider and none is configured.
    available: bool = True


class McpServersResponse(BaseModel):
    """``GET /v1/plugins/{user_id}/mcp-servers``."""

    servers: list[McpServerOut] = Field(default_factory=list)
    catalogue: list[McpCatalogueEntryOut] = Field(default_factory=list)
    secrets_window: bool = False


# ---------------------------------------------------------------------------
# Writes
# ---------------------------------------------------------------------------
class McpCustomHeader(BaseModel):
    """A custom header for a server that wants its key outside ``Authorization``."""
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., pattern=MCP_HEADER_NAME_PATTERN)
    value: SecretStr = Field(..., min_length=1, max_length=8192)


class McpAddBody(BaseModel):
    """``POST /mcp-servers`` (and the body of a test of an unsaved server).

    Either ``catalogue_id`` alone, or the Claude API's MCP connector fields:
    ``name``, ``url``, an optional ``authorization_token`` and, under
    Advanced, one ``custom_header`` — plus our own ``web_search`` ("Searches
    the web": its results get source citations). ``web_search`` is a strict
    bool: ``"true"`` or ``1`` is a 422, not a silent yes.
    """
    model_config = ConfigDict(extra="forbid")

    catalogue_id: str | None = Field(None, pattern=MCP_SERVER_ID_PATTERN)
    name: str | None = Field(None, min_length=1, max_length=80)
    url: str | None = Field(None, min_length=1, max_length=2048)
    authorization_token: SecretStr | None = Field(None, min_length=1, max_length=8192)
    custom_header: McpCustomHeader | None = None
    web_search: StrictBool = False
    #: With ``catalogue_id``: the user's custom server at the same address that
    #: the catalogue server replaces (its key and tool choices move over).
    replace_server_id: str | None = Field(None, pattern=MCP_SERVER_ID_PATTERN, max_length=64)

    @model_validator(mode="after")
    def _one_shape(self) -> "McpAddBody":
        if self.replace_server_id is not None and self.catalogue_id is None:
            raise ValueError("Only a catalogue add can replace a server.")
        if self.catalogue_id is not None:
            # A catalogue entry's web search flag is the entry's, never the user's.
            if self.web_search or any(
                v is not None for v in (self.name, self.url, self.authorization_token, self.custom_header)
            ):
                raise ValueError("A catalogue add carries the catalogue id only.")
            return self
        if not self.name or not self.url:
            raise ValueError("A custom server needs a name and a URL.")
        if not self.name.strip():
            raise ValueError("A custom server needs a name.")
        return self


class McpPatchBody(BaseModel):
    """``PATCH /mcp-servers/{server_id}``. A field left out is unchanged;
    ``authorization_token: null`` / ``custom_header: null`` clear that secret.
    ``web_search`` (strict bool) applies to a remote server only."""
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(None, min_length=1, max_length=80)
    url: str | None = Field(None, min_length=1, max_length=2048)
    authorization_token: SecretStr | None = Field(None, min_length=1, max_length=8192)
    custom_header: McpCustomHeader | None = None
    enabled: bool | None = None
    #: Still stored, but nothing reads it for approvals (the UI no longer offers it).
    trusted: bool | None = None
    web_search: StrictBool | None = None
    accept_tool_change: Literal[True] | None = None
    #: Plan 53: a connector whose access is ours to keep; one the provider grants takes a sign-in.
    access: Literal["read", "write"] | None = None
    #: Plan 51: the server's own tool names to switch off for every agent (``[]`` = all on).
    #: Each must be in the approved tool list; checked in the engine.
    disabled_tools: list[Annotated[str, Field(min_length=1, max_length=MAX_TOOL_NAME_CHARS)]] | None = Field(
        None, max_length=MAX_DISABLED_TOOLS)

    @field_validator("disabled_tools")
    @classmethod
    def _dedupe(cls, value: list[str] | None) -> list[str] | None:
        """The names once each, in the order given."""
        return None if value is None else list(dict.fromkeys(value))


#: What a credential-less test says about a server's sign-in (plan 51): it ran
#: with nothing, it asked for OAuth, or it refused without OAuth metadata (a key).
McpAuthHint = Literal["none", "oauth", "key"]


class McpTestResult(BaseModel):
    """``POST /mcp-servers/test`` and ``/{server_id}/test``.

    ``latency_ms``: the probe's wall time (connect + handshake + tools/list).
    ``auth_hint``: only on a test of an unsaved server sent with no credential.
    """

    ok: bool
    error_code: McpTestErrorCode | None = None
    transport: McpTransport | None = None
    tools: list[McpToolOut] = Field(default_factory=list)
    latency_ms: int | None = None
    auth_hint: McpAuthHint | None = None


# ---------------------------------------------------------------------------
# The JSON view (mcp.json)
# ---------------------------------------------------------------------------
class McpConfigVariable(BaseModel):
    """One ``${VARIABLE}`` of the JSON view: hint and last use only in the fresh-sign-in window."""

    name: str
    server_id: str
    state: Literal["saved", "missing"]
    hint: str | None = None
    last_used_at: str | None = None


class McpConfigView(BaseModel):
    """``GET /mcp-servers/config``: the universal ``mcp.json`` (values as ``${VAR}``) and its variables."""

    json_text: str = Field(..., serialization_alias="json")
    variables: list[McpConfigVariable] = Field(default_factory=list)


#: The largest ``mcp.json`` the review accepts (20 servers fit in a few KB).
MAX_CONFIG_JSON_CHARS = 256 * 1024


class McpConfigPreviewBody(BaseModel):
    """``POST /mcp-servers/config/preview``."""
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    json_text: str = Field(..., alias="json", max_length=MAX_CONFIG_JSON_CHARS)


class McpConfigChange(BaseModel):
    """One server the edit adds, changes or removes, and what that does."""

    server: str
    action: Literal["add", "change", "remove"]
    notes: list[str] = Field(default_factory=list)


class McpConfigError(BaseModel):
    """A problem in the edited JSON, with its line when known. Never quotes a value."""

    line: int | None = None
    message: str


class McpConfigPreview(BaseModel):
    """The review of an edited ``mcp.json``; nothing is stored."""

    changes: list[McpConfigChange] = Field(default_factory=list)
    errors: list[McpConfigError] = Field(default_factory=list)
    needs_variables: list[str] = Field(default_factory=list)
    needs_step_up: bool = False


class McpConfigApplyBody(BaseModel):
    """``PUT /mcp-servers/config``: the JSON and the values of the variables the review asked for."""
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    json_text: str = Field(..., alias="json", max_length=MAX_CONFIG_JSON_CHARS)
    variables: dict[str, SecretStr] = Field(default_factory=dict, max_length=64)


class McpOAuthStartOut(BaseModel):
    """``POST /mcp-servers/{server_id}/oauth/start``: where to send the browser."""

    authorize_url: str


class ConnectorActivityItem(BaseModel):
    """One thing the agents did with a connector: a tool, in one answer or background task."""

    id: str
    #: The server's own name of the tool.
    tool: str
    calls: int
    errors: int
    at: UTCDateTime
    #: Where it happened; both null for a private chat.
    conversation_id: str | None = None
    conversation_title: str | None = None


class ConnectorActivityResponse(BaseModel):
    """``GET /mcp-servers/{server_id}/activity``: the newest first."""

    items: list[ConnectorActivityItem]


# ---------------------------------------------------------------------------
# Internal: POST /v1/internal/credentials (the bundle itself is built and
# serialised by engine.agents.mcp_access, so its header values are never
# masked into "**********" nor kept in a model longer than one request)
# ---------------------------------------------------------------------------
class CredentialsRequest(BaseModel):
    """``POST /v1/internal/credentials``: whose background run asks, and which run."""
    model_config = ConfigDict(extra="forbid")

    user_id: str = Field(..., min_length=1, max_length=128)
    task_id: str | None = Field(None, min_length=1, max_length=128)
    workflow_run_id: str | None = Field(None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def _exactly_one_run(self) -> "CredentialsRequest":
        if (self.task_id is None) == (self.workflow_run_id is None):
            raise ValueError("Name exactly one of task_id and workflow_run_id.")
        return self


class McpWarmOut(BaseModel):
    """Whether the user's MCP sessions are being opened ahead of their next run."""
    warming: bool
