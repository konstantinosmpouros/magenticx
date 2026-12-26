"""The ``agent`` step's agents, resolved for one workflow run (plan 50 R9).

A workflow's ``agent`` node names one of the owner's agents by its bridge id
(``AgentPublic.id``: a platform agent or the owner's own custom agent). The
engine knows nothing about bridge ids, so before every leg the bridge resolves
each one, scoped to the run's owner, into what the agents service needs to
build it headless — and nothing more:

* ``slug`` / ``kind`` (``platform`` | ``custom``) / ``name``;
* ``tool_config``: the owner's per-agent tool choices (enabled / disabled /
  approvals), filtered to the servers in their Plugins library and with "Ask
  first" on by default for their own servers' tools — exactly what a chat run
  of that agent gets;
* ``model_overrides``: the owner's model per slot.

The providers of the agents' effective models join the run's provider check
and its per-leg ``X-Provider-Credentials`` (plan 47). An id the owner may not
use (someone else's agent, a deleted one) is left out: its step fails closed
with ``agent_unavailable`` — never another user's agent. Publish refuses one
outright (:func:`agent_issues`).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_logger
from engine.agents import model_availability
from engine.agents import tool_prefs as agent_tool_prefs
from engine.agents.catalog import get_usable_agent
from engine.agents import connectors
from engine.agents.mcp_access import ask_first_tool_keys, default_ask_first
from engine.agents.mcp_servers import filter_tool_config, installed_server_ids

logger = get_logger(__name__)

#: The engine's step kind that runs an agent.
AGENT_STEP_KIND = "agent"
#: The most distinct agents one workflow resolves (the engine's ``MAX_AGENT_STEPS``).
MAX_AGENT_STEPS = 50


@dataclass(frozen=True)
class AgentSteps:
    """A spec's agents as one run uses them: wire targets, models and providers."""

    targets: dict[str, dict[str, Any]] = field(default_factory=dict)
    specs: tuple[str, ...] = ()
    missing: tuple[str, ...] = ()

    @property
    def providers(self) -> list[str]:
        """The providers the agents' effective models need."""
        return model_availability.specs_providers(self.specs)


def agent_nodes(spec: dict[str, Any] | None) -> list[tuple[int, str, str]]:
    """``(index, node id, agent id)`` of every ``agent`` node of a spec."""
    nodes = spec.get("nodes") if isinstance(spec, dict) else None
    found: list[tuple[int, str, str]] = []
    for index, node in enumerate(nodes if isinstance(nodes, list) else []):
        if not isinstance(node, dict) or node.get("kind") != AGENT_STEP_KIND:
            continue
        config = node.get("config") if isinstance(node.get("config"), dict) else {}
        agent_id = config.get("agent_id")
        if isinstance(agent_id, str) and agent_id:
            found.append((index, str(node.get("id") or ""), agent_id))
    return found


def agent_ids(spec: dict[str, Any] | None) -> list[str]:
    """The distinct agent ids a spec's ``agent`` nodes name, in order."""
    return list(dict.fromkeys(agent_id for _, _, agent_id in agent_nodes(spec)))[:MAX_AGENT_STEPS]


async def _tool_config(db: AsyncSession, user_id: str, slug: str) -> dict[str, Any]:
    """The owner's tool choices for this agent, as a chat run of it gets them."""
    config = await agent_tool_prefs.read_config(db, user_id, slug)
    config = filter_tool_config(config, await installed_server_ids(db, user_id))
    config = connectors.switch_on(config, await connectors.connector_tool_keys(db, user_id))
    return default_ask_first(config, await ask_first_tool_keys(db, user_id))


async def resolve_agent_steps(db: AsyncSession, user_id: str, spec: dict[str, Any] | None) -> AgentSteps:
    """Resolve every agent a spec names for ``user_id`` (see the module doc).

    No agent node → no database or upstream call. Raises ``HTTPException(503)``
    when the agents service cannot list an agent's model slots (the run's
    providers are then unknown: fail closed).
    """
    ids = agent_ids(spec)
    if not ids:
        return AgentSteps()
    targets: dict[str, dict[str, Any]] = {}
    specs: list[str] = []
    missing: list[str] = []
    for agent_id in ids:
        try:
            agent = await get_usable_agent(db, user_id, agent_id)
        except HTTPException as exc:
            if exc.status_code != status.HTTP_404_NOT_FOUND:
                raise
            missing.append(agent_id)
            continue
        slots, overrides = await model_availability.slots_with_overrides(db, user_id, agent)
        specs.extend(s for s in model_availability.effective_specs(slots, overrides).values() if s)
        targets[agent_id] = {
            "slug": agent.slug,
            "kind": "platform" if agent.owner_user_id is None else "custom",
            "name": str(agent.name or agent.slug)[:200],
            "tool_config": await _tool_config(db, user_id, agent.slug),
            "model_overrides": model_availability.run_overrides(slots, overrides),
        }
    if missing:
        logger.info("workflow_agents_unavailable", "A workflow names agents its owner can't use",
                    count=len(missing))
    return AgentSteps(targets=targets, specs=tuple(dict.fromkeys(specs)), missing=tuple(missing))


def agent_issues(spec: dict[str, Any] | None, missing: tuple[str, ...]) -> list[dict[str, Any]]:
    """Publish's issues for agent steps naming an agent the owner can't use."""
    gone = set(missing)
    return [
        {"nodeId": node_id or None, "path": f"nodes[{index}].config.agent_id",
         "message": "This agent isn't available. Pick one of your agents.", "severity": "error"}
        for index, node_id, agent_id in agent_nodes(spec) if agent_id in gone
    ]


__all__ = ["AGENT_STEP_KIND", "AgentSteps", "agent_ids", "agent_issues", "agent_nodes", "resolve_agent_steps"]
