"""Slash-command catalog (plan 35): the commands the composer's ``/`` menu offers.

Thin: the commands, their availability and the checks live in
``harness.commands``. Internal-caller only — the bridge proxies it, adding the
user's preference flags (which decide whether the memory commands can run).
An ``agent`` command is listed with the agent that answers it; when that agent
is not registered here (disabled), the command is listed as unavailable.
"""
from fastapi import APIRouter, Depends, HTTPException, status

from core.logging import set_context
from core.security.internal_trust import require_internal_caller
from harness.commands import AgentFacts, CommandSpec, list_commands, missing_requirement
from schema import CommandListResponse, CommandOut
from utils.agents import AGENT_REGISTRY, resolve_agent_definition

_AGENT_GONE = "This command is unavailable right now."

router = APIRouter()


@router.get(
    "/commands/{user_id}/{agent_slug}",
    response_model=CommandListResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_commands(
    user_id: str,
    agent_slug: str,
    agent_owner_id: str | None = None,
    use_memory: bool = True,
    search_past_convs: bool = False,
    web_search: bool = False,
) -> CommandListResponse:
    """Every command, each marked runnable or not for this agent and user.

    ``web_search`` is the bridge's word that the user has a web search MCP
    server a run could open (plan 06: ``/research`` needs one); the run checks
    it again against its own access bundle."""
    set_context(user_id=user_id, agent_slug=agent_slug)
    definition = await resolve_agent_definition(agent_slug, agent_owner_id)
    if definition is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown agent.")
    facts = AgentFacts.for_run(
        definition.manifest.get("type"), {"use_memory": use_memory, "search_past_convs": search_past_convs},
        web_search=web_search,
    )
    return CommandListResponse(
        agentSlug=agent_slug,
        commands=[_command_out(spec, reason, facts) for spec, reason in list_commands(facts)],
    )


def _command_out(spec: CommandSpec, reason: str | None, facts: AgentFacts) -> CommandOut:
    """One catalog row; an agent command carries its agent, or is unavailable without it.

    ``unavailableCode`` names the missing requirement a client can act on
    (``web_search``: connect a server in Plugins), so it never parses the text."""
    agent_name = None
    if spec.kind == "agent":
        target = AGENT_REGISTRY.get(spec.agent)
        if target is None:
            reason = reason or _AGENT_GONE
        else:
            agent_name = str(target.manifest.get("name") or spec.agent)
    return CommandOut(
        name=spec.name,
        kind=spec.kind,
        description=spec.description,
        argumentHint=spec.argument_hint,
        readOnly=spec.read_only,
        source=spec.source,
        available=reason is None,
        unavailableReason=reason,
        agent=spec.agent or None,
        agentName=agent_name,
        unavailableCode=missing_requirement(spec, facts) if reason is not None else None,
        runsPerHour=spec.runs_per_hour,
        pauseSeconds=spec.pause_minutes * 60 if spec.pause_minutes else None,
        countsOn=spec.counts_on,
    )
