"""Per-agent endpoints (Agents tab tools, the composer's effort picker) — thin proxy to the agents service.

Lists the tools an agent can use with their per-(user, agent) state, switches
MCP tools on or off (one tool, or several at once for the Tools tab's per-server
switch), and sets whether one pauses for human approval (one tool, or every
choice at once for the builder's save). The batch routes are all or nothing. User-scoped (``validate_userId`` ensures
the path user matches the session); every mutating route additionally requires a
CSRF token.

No longer a pure proxy: the *manifest* still comes from the agents service (only
it can see which tools exist), while the user's on/off choices are owned by
``chat_db``. Business logic lives in ``engine.agents.tools`` (``fetch_agent_tools``,
``set_agent_tool_enabled`` / ``set_agent_tools_enabled``, the approval setters)
over ``engine.agents.tool_prefs``.

``GET …/model`` is a pure proxy: the agent's model and the reasoning efforts it
accepts (``engine.agents.catalog.fetch_agent_model``), so the composer offers only levels
the model supports.
"""
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db
from core.logging import get_logger, set_context
from core.auth.session import AuthUser, require_csrf_protection
from schema import AgentModelResponse, AgentToolsResponse, ToolApprovalRequest, ToolApprovalsRequest, ToolEnabledRequest, ToolsEnabledRequest
from engine.agents.approval_modes import publish_gates_to_running
from engine.agents.tools import (
    fetch_agent_model,
    fetch_agent_tools,
    set_agent_tool_approval,
    set_agent_tool_approvals,
    set_agent_tool_enabled,
    set_agent_tools_enabled,
)
from utils.validators import validate_userId

router = APIRouter()
logger = get_logger(__name__)


@router.get(
    "/{user_id}/{agent_id}/tools",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
)
async def get_agent_tools(
    user_id: str,
    agent_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentToolsResponse:
    """The tools this agent can use + their per-(user, agent) state."""
    set_context(user_id=user_id)
    payload = await fetch_agent_tools(db, user_id, agent_id)
    return AgentToolsResponse.model_validate(payload)


@router.get(
    "/{user_id}/{agent_id}/model",
    response_model=AgentModelResponse,
    status_code=status.HTTP_200_OK,
)
async def get_agent_model(
    user_id: str,
    agent_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentModelResponse:
    """The agent's model and the reasoning efforts it accepts (composer picker)."""
    set_context(user_id=user_id)
    return await fetch_agent_model(db, user_id, agent_id)


@router.post(
    "/{user_id}/{agent_id}/tools/enabled",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def set_agent_tool_enabled_state(
    user_id: str,
    agent_id: str,
    body: ToolEnabledRequest,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentToolsResponse:
    """Switch one MCP tool on or off for this (user, agent)."""
    set_context(user_id=user_id)
    payload = await set_agent_tool_enabled(db, user_id, agent_id, body.toolKey, body.enabled)
    logger.info(
        "agent_tool_enabled_set",
        "Set per-agent MCP tool enablement",
        agent_id=agent_id,
        tool_key=body.toolKey,
        enabled=body.enabled,
    )
    return AgentToolsResponse.model_validate(payload)


@router.put(
    "/{user_id}/{agent_id}/tools/enabled",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def set_agent_tools_enabled_state(
    user_id: str,
    agent_id: str,
    body: ToolsEnabledRequest,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentToolsResponse:
    """Switch several MCP tools (one server's) on or off at once; all or nothing."""
    set_context(user_id=user_id)
    payload = await set_agent_tools_enabled(db, user_id, agent_id, body.toolKeys, body.enabled)
    logger.info(
        "agent_tools_enabled_set",
        "Set per-agent MCP tool enablement in one batch",
        agent_id=agent_id,
        tool_count=len(body.toolKeys),
        enabled=body.enabled,
    )
    return AgentToolsResponse.model_validate(payload)


@router.post(
    "/{user_id}/{agent_id}/tools/approval",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def set_agent_tool_approval_gate(
    user_id: str,
    agent_id: str,
    body: ToolApprovalRequest,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentToolsResponse:
    """Gate/ungate one tool behind human approval; returns refreshed rows."""
    set_context(user_id=user_id)
    payload = await set_agent_tool_approval(
        db, user_id, agent_id, body.toolKey, body.approval
    )
    # Plan 39: a running agent picks the new gate up at its next step.
    await publish_gates_to_running(db, user_id, agent_id)
    logger.info(
        "agent_tool_approval_set",
        "Set per-agent tool approval gate",
        agent_id=agent_id,
        tool_key=body.toolKey,
        approval=body.approval,
    )
    return AgentToolsResponse.model_validate(payload)


@router.put(
    "/{user_id}/{agent_id}/tools/approvals",
    response_model=AgentToolsResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def set_agent_tool_approval_gates(
    user_id: str,
    agent_id: str,
    body: ToolApprovalsRequest,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> AgentToolsResponse:
    """Apply every approval choice at once (the builder's save); all or nothing."""
    set_context(user_id=user_id)
    payload = await set_agent_tool_approvals(db, user_id, agent_id, body.approvals)
    await publish_gates_to_running(db, user_id, agent_id)
    logger.info(
        "agent_tool_approvals_set",
        "Set per-agent tool approval gates in one batch",
        agent_id=agent_id,
        tool_count=len(body.approvals),
    )
    return AgentToolsResponse.model_validate(payload)
