"""Catalog DTOs: what the bridge discovers about this service — agent manifests,
the model catalogue, a key check, an agent's model slots, the prebuilt tools the builder offers, and the in-process registry
entry an agent slug resolves to. MCP servers are not here: every one is a
server a user added in the bridge, so this service has no catalogue of them."""
from typing import Any, Callable, Dict, List, Literal, Optional, Type
from dataclasses import dataclass
from pydantic import BaseModel, ConfigDict, Field

from core.settings import EffortLevel


class AgentManifest(BaseModel):
    """One agent as advertised to the bridge's GET /agents discovery sync."""
    id: str
    slug: str
    name: str
    version: Optional[str] = None
    type: str
    description: str
    icon: str
    # Reached only through a slash command's turn, never the agent picker (plan 50 §3.8).
    hidden: bool = False


class CatalogPrice(BaseModel):
    """USD per million tokens, an estimate only (plan 47 decision 7)."""

    input: float
    output: float


class CatalogModel(BaseModel):
    """One row of the model catalogue (GET /catalog/models, plan 47 §5)."""

    model_config = ConfigDict(extra="forbid")

    spec: str
    provider: str
    model: str
    name: str
    context_window: Optional[int] = None
    max_output: Optional[int] = None
    reasoning: Optional[bool] = None
    effort_levels: List[EffortLevel] = Field(default_factory=list)
    default_effort: Optional[EffortLevel] = None
    tool_calling: Optional[bool] = None
    inputs: List[Literal["text", "image", "pdf"]] = Field(default_factory=list)
    release_date: Optional[str] = None
    price: Optional[CatalogPrice] = None
    #: chat models feed the chat pickers, embedding models the embedding-model options (plan 47 phase 4).
    kind: Literal["chat", "embedding", "other"] = "chat"
    #: An embedding model's vector length, when known.
    dimensions: Optional[int] = None
    #: Offered in its kind's picker: a chat model with a known window and tool
    #: calling, or an embedding model; never when hidden.
    offered: bool
    #: fact -> where it came from.
    sources: Dict[str, Literal["provider", "models.dev", "langchain", "override"]] = Field(default_factory=dict)
    fetched_at: Optional[str] = None


class CatalogRefreshResult(BaseModel):
    """POST /catalog/models/refresh: rows updated, entries skipped, whether the fetch failed."""

    updated: int
    skipped: int
    failed: bool


class ModelSlotOut(BaseModel):
    """One model slot of an agent tree (GET /agents/{user_id}/{slug}/model-slots)."""

    slot: str
    label: str
    default_spec: str


class ProviderValidation(BaseModel):
    """POST /providers/{provider_id}/validate: whether the key works and the ids it lists, unfiltered.

    ``reason``: ``ok``; ``auth`` (401/403, the key rejected); ``refused`` (the
    provider refused the request for a reason it states: 400/402/404/409/422,
    e.g. an Anthropic key that must name a workspace); ``unreachable`` (429,
    5xx, network, an unreadable answer). ``message`` is the provider's text for
    ``auth`` / ``refused`` only.

    ``facts`` only for a user's custom server (plan 47 §3.12), ``{}`` otherwise:
    per listed model (≤ 200) ``context_window`` + ``context_source``
    (``server`` | ``models.dev`` | null) and whatever else a models.dev match
    knows (``name``, ``max_output``, ``reasoning``, ``effort_levels``,
    ``tool_calling``, ``inputs``, ``kind``, ``dimensions``). The bridge stores
    them on the user's server row; this service stores nothing about it.
    """

    valid: bool
    reason: Literal["ok", "auth", "refused", "unreachable"]
    models: List[str] = Field(default_factory=list)
    facts: Dict[str, Dict[str, Any]] = Field(default_factory=dict)
    # The provider's own words for ``auth`` / ``refused`` (key scrubbed, ≤ 300 chars); null otherwise.
    message: Optional[str] = None


class BuiltinToolInfo(BaseModel):
    """A prebuilt tool as the agent builder lists it (GET /builtin-tools).

    Every deep agent has these; the builder shows them and lets the user choose
    which ask for approval. Mirrors ``harness.tools.builtins.BuiltinTool``.
    """

    name: str
    description: str = ""
    group: str
    hitlDefault: bool = False
    #: Approval cannot be turned off (``execute``).
    locked: bool = False
    #: Approval can never be turned on (``ask_user``: the call is itself a pause).
    gateable: bool = True
    #: Only the main agent has it; sub-agents never do.
    mainOnly: bool = False


@dataclass(frozen=True)
class AgentDefinition:
    """A registered agent template. ``cls`` is set for Python-class agents,
    ``factory`` for declarative (YAML) agents; ``build()`` picks whichever is
    present, so callers never branch on the kind."""

    slug: str
    manifest: Dict[str, Any]
    cls: Optional[Type[Any]] = None
    factory: Optional[Callable[..., Any]] = None
    # The parsed AgentSpec for declarative (YAML) agents; None for Python-class
    # agents. Kept opaque (Any) so this DTO module stays decoupled from
    # harness.abstractions. Used to compute the agent's declared tool set for the
    # per-agent tools endpoint.
    spec: Optional[Any] = None

    def build(self, config: Optional[Dict[str, Any]] = None) -> Any:
        """Instantiate the agent for a run — ``factory(config)`` (YAML) or
        ``cls(config=config)`` (Python class)."""
        if self.factory is not None:
            return self.factory(config)
        if self.cls is not None:
            return self.cls(config=config)
        raise ValueError(f"AgentDefinition {self.slug!r} has neither factory nor cls.")
