"""What the steps of a user's workflow may use: tools, agents and models.

Read when a build first needs them, never sent with a run: most answers build
nothing. The tools are the native allowlist and the user's connectors' tools,
listed from the run's open servers, whether or not this agent has them itself.
The agents and models are the bridge's to say, so it is asked.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from core.logging import get_logger
from harness.tools.approval_policy import mcp_category
from harness.tools.builtins import ToolCategory
from harness.tools.conversations.client import ConversationCaller, ConversationCallError
from harness.workflows.catalog import mcp_listing_entry, tool_catalog
from utils.mcp_sessions import META_RULE, META_SERVER, RULE_READ
from utils.mcp_tool_names import full_name, tools_named

logger = get_logger(__name__)

#: Most of the user's MCP tools listed (the builder page's cap).
MAX_LISTED_MCP_TOOLS = 500


class OwnerAgent(BaseModel):
    """One agent a workflow step may run (the bridge's id; non-hidden platform agents + the owner's own)."""

    model_config = ConfigDict(extra="ignore")

    id: str = Field(min_length=1, max_length=128)
    name: str = Field(default="", max_length=200)
    description: str = Field(default="", max_length=2000)
    kind: str = Field(default="", max_length=32)
    #: The agent of this conversation; the bridge lists it first.
    current: bool = False
    #: The connectors (server ids) it has a tool of, and the tool keys of them that are off for it.
    connectors: list[str] = Field(default_factory=list)
    tools_off: list[str] = Field(default_factory=list)


class OwnerModel(BaseModel):
    """One model an ``llm`` step may name (the owner's picker), and whether it is their default."""

    model_config = ConfigDict(extra="ignore")

    spec: str = Field(min_length=1, max_length=128)
    name: str = Field(default="", max_length=200)
    provider: str = Field(default="", max_length=64)
    default: bool = False


class OwnerCatalog(BaseModel):
    """The agents and models the bridge says the owner's workflows may use."""

    model_config = ConfigDict(extra="ignore")

    agents: list[OwnerAgent] = Field(default_factory=list, max_length=100)
    models: list[OwnerModel] = Field(default_factory=list, max_length=100)

    @property
    def default_model(self) -> str | None:
        """The owner's default model, which an ``llm`` step with none of its own is given."""
        return next((model.spec for model in self.models if model.default), None)


def _input_schema(tool: Any) -> dict[str, Any] | None:
    """The tool's JSON input schema, from ``args_schema`` or its call schema model."""
    schema = getattr(tool, "args_schema", None)
    if isinstance(schema, dict):
        return schema
    model = getattr(tool, "tool_call_schema", None)
    return model.model_json_schema() if hasattr(model, "model_json_schema") else None


def mcp_tool_listing(live_tools: Sequence[Any]) -> list[dict[str, Any]]:
    """Catalogue entries for the user's MCP tools, those that always ask in a chat too:
    a Tool step never asks, choosing the tool is the permission."""
    listing = []
    for tool in live_tools[:MAX_LISTED_MCP_TOOLS]:
        metadata = getattr(tool, "metadata", None)
        server_id = metadata.get(META_SERVER) if isinstance(metadata, Mapping) else None
        listing.append(mcp_listing_entry(
            tool, server_id=server_id, description=getattr(tool, "description", ""), schema=_input_schema(tool),
        ))
    return listing


class StepOptions:
    """One run's view of them; ``live_tools`` gives the run's open connectors' tools."""

    def __init__(self, caller: ConversationCaller, live_tools: Callable[[], Sequence[Any]]) -> None:
        self.caller = caller
        self._live_tools = live_tools
        self._owned: OwnerCatalog | None = None

    def tools(self) -> list[dict[str, Any]]:
        """Every tool a ``tool`` step may call."""
        return [*tool_catalog()["tools"], *mcp_tool_listing(self._live_tools())]

    def mcp_names(self, name: str, server: str = "") -> list[str]:
        """The full names of the connectors' tools that ``name`` can mean."""
        return [full_name(tool) for tool in tools_named(self._live_tools(), name, server)]

    def read_only(self) -> frozenset[str]:
        """The connectors' tools that only read, as the platform reviewed or their server marks
        them. It decides which steps the approval lists and which tests ask first."""
        return frozenset(
            name for tool in self._live_tools() for name in (full_name(tool), tool.name)
            if (getattr(tool, "metadata", None) or {}).get(META_RULE) == RULE_READ or mcp_category(tool) is ToolCategory.READ
        )

    async def owned(self) -> OwnerCatalog | None:
        """The owner's agents and models, asked once per run; None when they cannot be had now."""
        if self._owned is None:
            try:
                self._owned = OwnerCatalog.model_validate(await self.caller.post("workflow-options", {}))
            except (ConversationCallError, ValidationError) as exc:
                logger.warning("workflow_options_unavailable", "Could not read what the owner's workflows may use",
                               error_type=type(exc).__name__)
        return self._owned


__all__ = ["MAX_LISTED_MCP_TOOLS", "OwnerCatalog", "StepOptions", "mcp_tool_listing"]
