"""Plugins → MCP servers (plan 46 Part D): the user's servers, tests, OAuth start and ``mcp.json``.

Mounted at ``/v1/plugins``. Every route is user-scoped (``validate_userId``
binds the path user to the session; another user's server id is a 404, as is
any id the user does not have) and rate-limited per plan §6 (each limit an
endpoint parameter after the auth check, so an anonymous or cross-site caller
cannot drain a user's budget); every write requires the CSRF token. Secret writes — and removing a server that holds a
secret, and starting an OAuth connection — need the fresh-sign-in window
(``403 step_up_required``); which PATCH needs it is decided by the engine
from the fields sent. ``/config`` and ``/test`` are declared before
``/{server_id}`` so a path word is never read as a server id (and those words
can never be server ids). Thin: the logic is in ``engine.agents.mcp_servers``
and ``engine.agents.mcp_config_json``.
"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext, AuthUser, require_csrf_protection, require_session
from core.database import get_db
from core.logging import set_context
from core.security.rate_limit import (
    mcp_add_rate_limit,
    mcp_apply_rate_limit,
    mcp_oauth_start_rate_limit,
    mcp_preview_rate_limit,
    mcp_read_rate_limit,
    mcp_remove_rate_limit,
    mcp_test_hourly_rate_limit,
    mcp_test_rate_limit,
    mcp_update_rate_limit,
)
from engine.account.step_up import require_secrets_window
from engine.agents import mcp_config_json
from engine.agents.connector_activity import list_activity
from engine.agents.mcp_servers import (
    add_server,
    install_catalogue_server,
    list_mcp_servers,
    remove_server,
    start_server_oauth,
    test_new_server,
    test_saved_server,
    update_server,
)
from schema import (
    MCP_SERVER_ID_PATTERN,
    ConnectorActivityResponse,
    McpAddBody,
    McpConfigApplyBody,
    McpConfigPreview,
    McpConfigPreviewBody,
    McpConfigView,
    McpOAuthStartOut,
    McpPatchBody,
    McpServerOut,
    McpServersResponse,
    McpTestResult,
)
from utils.validators import validate_userId

router = APIRouter()

ServerId = Annotated[str, Path(pattern=MCP_SERVER_ID_PATTERN, max_length=64)]


@router.get("/{user_id}/mcp-servers", response_model=McpServersResponse)
async def get_mcp_servers(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_read_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpServersResponse:
    """Your servers, the catalogue, and whether the fresh-sign-in window is open."""
    set_context(user_id=user_id)
    return await list_mcp_servers(db, user_id, ctx.id)


@router.post("/{user_id}/mcp-servers", response_model=McpServerOut, status_code=status.HTTP_201_CREATED,
             dependencies=[Depends(require_csrf_protection)])
async def post_mcp_server(
    user_id: str,
    body: McpAddBody,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_add_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpServerOut:
    """Add a catalogue server, or your own (name, URL, optional token or header). It arrives
    enabled and tested, its tools on for every agent."""
    set_context(user_id=user_id)
    return await add_server(db, user_id, ctx, body)


@router.post("/{user_id}/mcp-servers/test", response_model=McpTestResult,
             dependencies=[Depends(require_csrf_protection)])
async def post_mcp_server_test(
    user_id: str,
    body: McpAddBody,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_test_rate_limit),
    _rl1: None = Depends(mcp_test_hourly_rate_limit),
) -> McpTestResult:
    """Test a server before adding it. Nothing is stored."""
    set_context(user_id=user_id)
    return await test_new_server(body)


@router.get("/{user_id}/mcp-servers/config", response_model=McpConfigView, response_model_by_alias=True)
async def get_mcp_config(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_read_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpConfigView:
    """Your servers as the universal ``mcp.json`` (keys as ``${VARIABLE}``), and its variables."""
    set_context(user_id=user_id)
    return await mcp_config_json.render(db, user_id, ctx.id)


@router.post("/{user_id}/mcp-servers/config/preview", response_model=McpConfigPreview,
             dependencies=[Depends(require_csrf_protection)])
async def post_mcp_config_preview(
    user_id: str,
    body: McpConfigPreviewBody,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_preview_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> McpConfigPreview:
    """Review an edited ``mcp.json``: per server, what changes; errors by line. Stores nothing."""
    set_context(user_id=user_id)
    return await mcp_config_json.preview(db, user_id, body.json_text)


@router.put("/{user_id}/mcp-servers/config", response_model=McpConfigView, response_model_by_alias=True,
            dependencies=[Depends(require_csrf_protection)])
async def put_mcp_config(
    user_id: str,
    body: McpConfigApplyBody,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_apply_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpConfigView:
    """Apply an edited ``mcp.json`` in one transaction."""
    set_context(user_id=user_id)
    variables = {name: value.get_secret_value() for name, value in body.variables.items()}
    return await mcp_config_json.apply(db, user_id, ctx, body.json_text, variables)


@router.patch("/{user_id}/mcp-servers/{server_id}", response_model=McpServerOut,
              dependencies=[Depends(require_csrf_protection)])
async def patch_mcp_server(
    user_id: str,
    server_id: ServerId,
    body: McpPatchBody,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_update_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpServerOut:
    """Change a server: name, URL (tested again), key, on/off, Trusted, or accept a tool change."""
    set_context(user_id=user_id)
    return await update_server(db, user_id, ctx, server_id, body)


@router.put("/{user_id}/mcp-servers/{server_id}", response_model=McpServersResponse,
            dependencies=[Depends(require_csrf_protection)])
async def put_mcp_server(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_add_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> McpServersResponse:
    """Add a catalogue server that needs no key (plan 39's shortcut; idempotent)."""
    set_context(user_id=user_id)
    return await install_catalogue_server(db, user_id, server_id, ctx.id)


@router.delete("/{user_id}/mcp-servers/{server_id}", status_code=status.HTTP_204_NO_CONTENT,
               dependencies=[Depends(require_csrf_protection)])
async def delete_mcp_server(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_remove_rate_limit),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove a server with its keys (OAuth tokens revoked) and its per-agent choices."""
    set_context(user_id=user_id)
    await remove_server(db, user_id, ctx, server_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{user_id}/mcp-servers/{server_id}/activity", response_model=ConnectorActivityResponse)
async def get_mcp_server_activity(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> ConnectorActivityResponse:
    """What the agents last did with this connector, and in which chat (never what they sent or read)."""
    set_context(user_id=user_id)
    return await list_activity(db, user_id, server_id)


@router.post("/{user_id}/mcp-servers/{server_id}/test", response_model=McpTestResult,
             dependencies=[Depends(require_csrf_protection)])
async def post_saved_mcp_server_test(
    user_id: str,
    server_id: ServerId,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_test_rate_limit),
    _rl1: None = Depends(mcp_test_hourly_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> McpTestResult:
    """Test a saved server with its saved keys; the outcome is recorded."""
    set_context(user_id=user_id)
    return await test_saved_server(db, user_id, server_id)


@router.post("/{user_id}/mcp-servers/{server_id}/oauth/start", response_model=McpOAuthStartOut,
             dependencies=[Depends(require_csrf_protection)])
async def post_mcp_oauth_start(
    user_id: str,
    server_id: ServerId,
    popup: Annotated[int, Query(ge=0, le=1)] = 0,
    access: Annotated[Literal["read", "write"] | None, Query()] = None,
    switch_account: Annotated[bool, Query()] = False,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(mcp_oauth_start_rate_limit),
    ctx: AuthContext = Depends(require_secrets_window),
    db: AsyncSession = Depends(get_db),
) -> McpOAuthStartOut:
    """Start connecting a server with your account there: the provider's sign-in URL.

    ``access`` is the level to connect a connector with levels at (plan 53);
    starting again with another level changes it once that sign-in completes.
    A connected server must be signed in to as the same account, unless
    ``switch_account`` says that another one is what the user wants.
    """
    set_context(user_id=user_id)
    return McpOAuthStartOut(authorize_url=await start_server_oauth(
        db, user_id, ctx, server_id, popup=bool(popup), access=access, switch_account=switch_account))
