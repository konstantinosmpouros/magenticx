"""What the bridge discovers about this service: agent manifests, the model catalogue, prebuilt tools.

``GET /catalog/models`` is the model catalogue (plan 47 §3.10): every row, with
``offered`` and the source of each fact; the bridge narrows it to a user's
active providers. ``POST /catalog/models/refresh`` runs the daily refresh now.
Internal-caller only.
"""
from typing import List

from fastapi import APIRouter, Depends, status

from core.logging import get_logger
from core.security.internal_trust import require_internal_caller
from core.settings import settings
from harness.models.catalog import CATALOG, refresh_catalog
from harness.tools.builtins import builtin_tool_catalog
from schema import AgentManifest, BuiltinToolInfo, CatalogModel, CatalogRefreshResult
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
    "/catalog/models",
    response_model=List[CatalogModel],
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def get_model_catalog() -> List[CatalogModel]:
    """Every row of the model catalogue (a few hundred at most: our providers only)."""
    return [CatalogModel.model_validate(facts.to_wire()) for facts in CATALOG.all()]


@router.post(
    "/catalog/models/refresh",
    response_model=CatalogRefreshResult,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def refresh_model_catalog() -> CatalogRefreshResult:
    """Run the catalogue refresh now; a failed one keeps every row (``failed: true``)."""
    result = await refresh_catalog()
    return CatalogRefreshResult(updated=result.updated, skipped=result.skipped, failed=result.failed)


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
