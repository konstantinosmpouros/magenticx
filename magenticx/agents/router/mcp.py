"""MCP sessions opened ahead of a run (warm sessions).

``POST /mcp/warm`` — the bridge's, when a user starts voice mode: it opens the
user's MCP sessions now (``utils.mcp_sessions.warm_mcp_sessions``) so their
first spoken turn does not wait seconds for the connections. The sessions
stay in the user's pool for their next runs. Internal callers only.
"""
from fastapi import APIRouter, Depends, status

from core.security.internal_trust import require_internal_caller
from schema import McpWarmRequest, McpWarmResponse
from utils.mcp_sessions import warm_mcp_sessions

router = APIRouter()


@router.post(
    "/mcp/warm",
    response_model=McpWarmResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_internal_caller)],
)
async def warm_sessions(req: McpWarmRequest) -> McpWarmResponse:
    """Open the user's MCP sessions now; their next run finds them open."""
    return McpWarmResponse(opened=await warm_mcp_sessions(req.mcp_access, owner=req.user_id))
