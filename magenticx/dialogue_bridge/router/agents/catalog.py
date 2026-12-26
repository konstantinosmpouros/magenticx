from fastapi import APIRouter, Depends, Query, status
from core.logging import get_logger, set_context
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from schema import AgentPublic, BuiltinToolInfo, ModelChoice
from engine.agents.catalog import (
    fetch_builtin_tools_from_agents_service,
    get_cached_agents,
    is_hidden_agent,
    get_usable_agent,
    list_user_agents,
    sync_agents_with_service,
)
from engine.agents import model_availability
from engine.conversations.suggestions import (
    generate_conversation_suggestions,
    recent_conversations_for_suggestions,
)
from utils.validators import validate_userId
from core.auth.session import require_current_user, AuthUser
from core.security.rate_limit import suggestions_rate_limit


router = APIRouter()
logger = get_logger(__name__)


@router.get("/agents", response_model=list[AgentPublic], status_code=status.HTTP_200_OK)
async def get_available_agents(user: AuthUser = Depends(require_current_user), db: AsyncSession = Depends(get_db)):
    """
    Return the agents this caller may use: every active platform agent, plus the
    agents they authored themselves.

    Platform agents come from the in-memory cache (refreshed from the agents
    service only when empty). User-authored agents are read per-request and
    scoped to the caller — they are deliberately absent from the cache, which is
    process-global and would otherwise expose one user's agents to everyone.
    Each item carries ``kind`` ("platform" / "custom", from ``owner_user_id``).
    A hidden platform agent (the Workflow builder, plan 50 R10) is left out: it
    runs only through its agent command, never from the picker.
    """
    agents = get_cached_agents()
    if agents:
        logger.info("agents_cache_hit", "Served agents from cache", count=len(agents))
    if not agents:
        logger.info("agents_cache_miss", "Agent cache empty; synchronizing with agents service")
        agents = await sync_agents_with_service(db)

    owned = await list_user_agents(db, user.id)
    if owned:
        logger.info("user_agents_listed", "Included user-authored agents", count=len(owned))
    return [AgentPublic.model_validate(a) for a in [*agents, *owned] if not is_hidden_agent(a)]


@router.get("/models", response_model=list[ModelChoice], status_code=status.HTTP_200_OK)
async def get_available_models(user: AuthUser = Depends(require_current_user), db: AsyncSession = Depends(get_db)):
    """The models the caller can run, as one flat list of ``{id, label, default, provider}``:
    plan 47's picker rule — the offered models of their active providers, newest first per
    provider, the user's default model marked (Claude when Anthropic is on). No UI screen reads it (the pickers group by
    provider from ``/v1/providers/{uid}/models``); it stays for API clients."""
    payload = await model_availability.builder_model_choices(db, user.id)
    logger.info("models_fetched", "Listed the caller's offered models", count=len(payload))
    return [ModelChoice.model_validate(item) for item in payload]


@router.get("/builtin-tools", response_model=list[BuiltinToolInfo], status_code=status.HTTP_200_OK)
async def get_builtin_tools(_: AuthUser = Depends(require_current_user)):
    """The built-in tools a draft agent can be given, with their approval rules.

    A draft has no slug yet, so the per-agent tools route cannot answer for it.
    """
    payload = await fetch_builtin_tools_from_agents_service()
    logger.info("builtin_tools_fetched", "Fetched built-in tools from agents service", count=len(payload))
    return [BuiltinToolInfo.model_validate(item) for item in payload]


@router.get(
    "/{user_id}/suggestions",
    response_model=dict[str, list[str]],
    status_code=status.HTTP_200_OK,
    summary="Generate personalized starter suggestions for a new chat",
)
async def getSuggestions(
    user_id: str,
    agentId: str | None = Query(None),
    current_user: AuthUser = Depends(validate_userId),
    # Proxies an LLM generation call on the agents service — per-user ceiling.
    # After auth + CSRF on purpose: the bucket is keyed on the path's {user_id},
    # so it must only ever count requests that user actually made.
    _rate_limited: None = Depends(suggestions_rate_limit),
    db: AsyncSession = Depends(get_db),
):
    """Generate starter suggestions from recent non-private user context."""
    set_context(user_id=user_id)
    # Owner-checked: the agent's name and description go into the prompt, and
    # a bare id lookup would hand them over for anyone's private agent.
    agent = await get_usable_agent(db, current_user.id, agentId) if agentId else None

    recent_conversations = await recent_conversations_for_suggestions(db, current_user.id)
    suggestions = await generate_conversation_suggestions(
        user_id=current_user.id,
        # Written by the agent's own main model (plan 47 §3.6); no agent → none.
        model=await model_availability.side_call_model(db, current_user.id, agent),
        agent_name=agent.name if agent else None,
        agent_description=agent.description if agent else None,
        recent_conversations=recent_conversations,
    )
    logger.info(
        "suggestions_fetched",
        "Suggestions fetched",
        candidate_count=len(suggestions),
        recent_conversation_count=len(recent_conversations),
    )
    return {"suggestions": suggestions}
