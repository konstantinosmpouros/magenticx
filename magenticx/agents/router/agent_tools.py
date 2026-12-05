"""Per-agent tool endpoints (Agents tab).

Thin handlers over ``utils.agent_tools``: list the tools an agent can use with
their baseline state, its main model's efforts and its model slots. Internal-caller only (the bridge proxies these). The MCP
servers a user can switch on are the bridge's (each user's own registry); this
service lists only what the agent declares.
"""
from typing import List

from fastapi import APIRouter, Depends, HTTPException, status

from core.security.internal_trust import require_internal_caller
from schema import AgentModelResponse, AgentToolsResponse, ModelSlotOut
from utils.agent_tools import agent_model_info, agent_model_slots, list_agent_tools

router = APIRouter()


@router.get(
    "/agents/{user_id}/{agent_slug}/tools",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_agent_tools(
    user_id: str,
    agent_slug: str,
    use_memory: bool = True,
    search_past_convs: bool = False,
) -> AgentToolsResponse:
    """Every tool this agent can have, with the baseline this service knows.

    The two preference flags are passed by the bridge, which owns them: they
    decide whether the memory builtins are present for this user.
    """
    rows = await list_agent_tools(
        user_id,
        agent_slug,
        use_memory=use_memory,
        search_past_convs=search_past_convs,
    )
    if rows is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown agent.")
    return AgentToolsResponse(agentSlug=agent_slug, tools=rows)


@router.get(
    "/agents/{user_id}/{agent_slug}/model",
    response_model=AgentModelResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_agent_model(user_id: str, agent_slug: str) -> AgentModelResponse:
    """The agent's main model and the reasoning efforts the composer may offer for it."""
    info = await agent_model_info(user_id, agent_slug)
    if info is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown agent.")
    return info


@router.get(
    "/agents/{user_id}/{agent_slug}/model-slots",
    response_model=List[ModelSlotOut],
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_agent_model_slots(user_id: str, agent_slug: str) -> List[ModelSlotOut]:
    """Every model slot of the agent tree (``main``, each sub-agent path) with its default spec,
    before any user override (plan 47 §5). The bridge stores and applies the overrides."""
    slots = await agent_model_slots(user_id, agent_slug)
    if slots is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown agent.")
    return [ModelSlotOut(**slot.to_wire()) for slot in slots]

