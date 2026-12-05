"""An agent's model slots and the user's per-slot choice (plan 47 §3.5, §5).

Mounted at ``/v1/agents``. ``GET`` answers the contract's ``{slots, runnable}``
and, on the same object, the composer's effort fields for the effective main
model (``agentSlug``, ``model``, ``efforts``, ``defaultEffort``) — so the
composer's effort picker and the agent page's model choice read one route.
``PUT`` sets or clears (null = back to default) some slots or all of them; a
model outside the user's active providers is ``422 model_provider_inactive``.
User-scoped, CSRF on the write, rate-limited after the auth check. Thin: the
logic is in ``engine.agents.model_availability``.
"""
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.logging import set_context
from core.security.rate_limit import model_slots_read_rate_limit, model_slots_write_rate_limit
from engine.agents import model_availability
from schema import AgentModelChoiceOut, AgentModelChoiceWrite
from utils.validators import validate_userId

router = APIRouter()


@router.get("/{user_id}/{agent_id}/model", response_model=AgentModelChoiceOut)
async def get_agent_model_choice(
    user_id: str,
    agent_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(model_slots_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> AgentModelChoiceOut:
    """The agent's model slots with your choices, whether it can run now, and the main model's efforts."""
    set_context(user_id=user_id)
    return await model_availability.get_model_choice(db, user_id, agent_id)


@router.put("/{user_id}/{agent_id}/model", response_model=AgentModelChoiceOut,
            dependencies=[Depends(require_csrf_protection)])
async def put_agent_model_choice(
    user_id: str,
    agent_id: str,
    body: AgentModelChoiceWrite,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(model_slots_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> AgentModelChoiceOut:
    """Change the agent's model for you: some slots, or all; null goes back to the default."""
    set_context(user_id=user_id)
    return await model_availability.put_model_choice(db, user_id, agent_id, body)
