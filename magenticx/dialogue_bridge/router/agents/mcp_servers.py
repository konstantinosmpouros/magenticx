"""The Plugins page's MCP servers (plan 39 B2/B3): list, install, remove.

Mounted at ``/v1/plugins``. Every route is user-scoped (``validate_userId``
binds the path user to the session); install and remove additionally require a
CSRF token. ``server_id`` is checked against the server-id pattern before
anything else runs. Thin: the catalog merge, the fail-closed install and the
idempotent writes (and their ``mcp_server_installed`` /
``mcp_server_removed`` logs, written once the change is committed) live in
``engine.agents.mcp_servers``.
"""
from typing import Annotated

from fastapi import APIRouter, Depends, Path, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.logging import set_context
from engine.agents.mcp_servers import install_mcp_server, list_mcp_servers, remove_mcp_server
from schema import MCP_SERVER_ID_PATTERN, McpServersResponse
from utils.validators import validate_userId

router = APIRouter()

ServerId = Annotated[str, Path(pattern=MCP_SERVER_ID_PATTERN, max_length=64)]


@router.get(
    "/{user_id}/mcp-servers",
    response_model=McpServersResponse,
    status_code=status.HTTP_200_OK,
)
async def get_mcp_servers(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> McpServersResponse:
    """The platform's MCP servers, each with whether you installed it."""
    set_context(user_id=user_id)
    return await list_mcp_servers(db, user_id)


@router.put(
    "/{user_id}/mcp-servers/{server_id}",
    response_model=McpServersResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def put_mcp_server(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> McpServersResponse:
    """Install one server into your library (idempotent); returns the refreshed list."""
    set_context(user_id=user_id)
    return await install_mcp_server(db, user_id, server_id)


@router.delete(
    "/{user_id}/mcp-servers/{server_id}",
    response_model=McpServersResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_csrf_protection)],
)
async def delete_mcp_server(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    db: AsyncSession = Depends(get_db),
) -> McpServersResponse:
    """Remove one server from your library (idempotent); your tool choices are kept."""
    set_context(user_id=user_id)
    return await remove_mcp_server(db, user_id, server_id)
