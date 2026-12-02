"""Per-agent DTOs (Agents tab tools, the composer's effort picker), mirroring the agents-service shapes."""
from typing import Annotated, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

from schema.base import EffortLevel


class AgentToolRow(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    key: str
    name: str
    description: str = ""
    kind: Literal["builtin", "mcp"]
    group: str
    # Plan 39: read · change · destructive · execute · ux (the agents service's).
    category: str = "destructive"
    declared: bool = True
    available: bool = True
    unavailableReason: Optional[str] = None
    enabled: bool
    approval: bool = False
    approvalLocked: bool = False
    # Plan 39 B3: whether this MCP tool's server is in the user's Plugins
    # library; None for a builtin. A row shown with ``False`` is one the agent
    # declares itself, which loads regardless (Q6).
    serverInstalled: Optional[bool] = None
    # Plan 46: a tool of a server the user added. ``trusted`` false means its
    # hints are ignored and it always asks (``approvalLocked``), for the
    # reason in ``approvalReason`` ("Asks: server not trusted").
    serverId: Optional[str] = None
    serverKind: Optional[Literal["catalogue", "remote"]] = None
    trusted: Optional[bool] = None
    approvalReason: Optional[str] = None


class AgentToolsResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    agentSlug: str
    tools: list[AgentToolRow] = Field(default_factory=list)


class ToolEnabledRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    toolKey: str
    enabled: bool


#: More tool keys than one MCP server (or one agent) exposes; bounds the body.
TOOLS_ENABLED_MAX_KEYS = 500
#: A tool key is ``<server>/<tool>``; no real one comes near this.
TOOL_KEY_MAX_CHARS = 256


class ToolsEnabledRequest(BaseModel):
    """Switch several MCP tools on or off for one agent in a single request.

    The Tools tab's per-server switch: every tool of one MCP server flips
    together, so one round trip (and one upstream manifest fetch) replaces one
    per tool. All or nothing on the bridge side. Duplicate keys are collapsed,
    first occurrence kept, rather than refused: sending a key twice asks for
    the same state twice, which is harmless, and the count logged stays honest.
    """
    model_config = ConfigDict(populate_by_name=True)

    toolKeys: list[Annotated[str, StringConstraints(min_length=1, max_length=TOOL_KEY_MAX_CHARS)]] = Field(
        ..., min_length=1, max_length=TOOLS_ENABLED_MAX_KEYS
    )
    enabled: bool

    @field_validator("toolKeys")
    @classmethod
    def _dedupe(cls, keys: list[str]) -> list[str]:
        """Drop repeated keys, keeping the order the client sent."""
        return list(dict.fromkeys(keys))


class ToolApprovalRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    toolKey: str
    approval: bool



class ToolApprovalsRequest(BaseModel):
    """Every approval choice for one agent, applied together (the builder's save).

    ``True`` gates the tool, ``False`` clears a gate, ``None`` drops the user's
    choice so the tool follows the agent's own default again.
    """
    model_config = ConfigDict(populate_by_name=True)

    approvals: dict[str, bool | None] = Field(default_factory=dict)


class AgentModelResponse(BaseModel):
    """``GET /v1/agents/{user_id}/{agent_id}/model`` — the agent's model and the
    reasoning efforts it accepts, so the composer offers only levels that work.

    Proxied from the agents service, which alone knows the model and maps each
    level onto the provider's knob. Validated on the way out: an unknown level
    from upstream fails the response instead of reaching the browser. ``efforts``
    is empty and ``defaultEffort`` null for a model with no effort setting.
    """
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    agentSlug: str
    model: str | None = None
    efforts: list[EffortLevel] = Field(default_factory=list)
    defaultEffort: EffortLevel | None = None
