from typing import List

from fastapi import APIRouter, Depends, status

from core.logging import get_logger
from core.security.internal_trust import require_internal_caller
from core.settings import settings
from harness.abstractions.user_agents import agent_model_options
from harness.tools.builtins import builtin_tool_catalog
from schema import AgentManifest, AgentModelOption, BuiltinToolInfo
from utils.agents import AGENT_REGISTRY

logger = get_logger(__name__)

router = APIRouter()


@router.get(
    "/agents",
    response_model=List[AgentManifest],
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_available_agents() -> List[AgentManifest]:
    """Return the discovered LangGraph agent manifests for downstream services."""
    manifests = [definition.manifest for definition in AGENT_REGISTRY.values()]
    manifests.sort(key=lambda item: item.get("name", ""))
    logger.info("agents_manifest_listed", "Served available agents", count=len(manifests))
    return [AgentManifest.model_validate(item) for item in manifests]


@router.get(
    "/models",
    response_model=List[AgentModelOption],
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_agent_models() -> List[AgentModelOption]:
    """The models a user-authored agent may run on (the builder's model picker),
    with the one it preselects."""
    return [AgentModelOption.model_validate(item) for item in agent_model_options()]


@router.get(
    "/builtin-tools",
    response_model=List[BuiltinToolInfo],
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_builtin_tools() -> List[BuiltinToolInfo]:
    """Every prebuilt tool an agent has, with how its approval behaves — for the
    builder, before the agent exists (the per-agent tool rows need a saved one)."""
    return [BuiltinToolInfo.model_validate(item) for item in builtin_tool_catalog(
        sandbox_enabled=settings.filesystem.sandbox_execution_active,
    )]
