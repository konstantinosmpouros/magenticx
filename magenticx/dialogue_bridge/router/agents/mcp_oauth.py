"""The two public OAuth routes of the MCP client (plan 46 §4.4): the callback and our CIMD document.

Mounted at ``/v1/plugins`` (browser path ``/api/v1/plugins/oauth/…``).

* ``GET /oauth/callback`` — where an MCP authorization server sends the
  browser back. No CSRF token: the single-use ``state`` (bound to the user,
  the server and this session) is the check, with PKCE and the ``iss``
  parameter. It never answers HTML (the CSP allows no inline script): it
  redirects to the UI's static ``/mcp-oauth-done.html`` (popup) or to the
  Plugins page (full-page sign-in). Rate-limited per client IP.
* ``GET /oauth/client-metadata.json`` — our Client ID Metadata Document
  (client name, redirect URI, grant types): public, no session, cacheable;
  under CIMD its URL is our client id. Rate-limited per client IP.
"""
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import require_session
from core.database import get_db
from core.security.rate_limit import mcp_client_metadata_rate_limit, mcp_oauth_callback_rate_limit
from engine.agents.mcp_oauth import client_metadata_document, complete

router = APIRouter()

_PARAMS = ("state", "code", "iss", "error")


@router.get("/oauth/callback", dependencies=[Depends(mcp_oauth_callback_rate_limit)], include_in_schema=False)
async def mcp_oauth_callback(request: Request, db: AsyncSession = Depends(get_db)) -> RedirectResponse:
    """Finish an MCP server's OAuth connection and send the browser to the page that reports it."""
    try:
        ctx = await require_session(request)
        session = (ctx.id, ctx.user_id)
    except HTTPException:
        session = None  # the state check then fails closed
    params = {name: value for name in _PARAMS if (value := request.query_params.get(name)) is not None}
    outcome = await complete(db, params=params, session=session)
    return RedirectResponse(outcome.location(), status_code=303, headers={"Cache-Control": "no-store"})


@router.get("/oauth/client-metadata.json", dependencies=[Depends(mcp_client_metadata_rate_limit)])
async def mcp_oauth_client_metadata() -> JSONResponse:
    """Our OAuth client's public metadata (a Client ID Metadata Document)."""
    return JSONResponse(client_metadata_document(), headers={"Cache-Control": "public, max-age=3600"})
