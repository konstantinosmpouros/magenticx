"""Settings → Security → Sign-in methods: the IdP identities that open this account.

Mounted at ``/v1/auth``. Every route needs a session; the two writes need the
CSRF token and the sign-in rate limit. Linking is a sign-in at the other IdP
(fresh credentials), finished by the shared ``/oidc/callback``, which adds the
identity only to the account that started it (``engine.account.sign_in_methods``).
Thin: the logic is in that engine module.
"""
from __future__ import annotations

import secrets
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.oidc import OIDC_FLOW_TTL_SECONDS, begin_login
from core.auth.session import (
    AuthContext,
    get_oidc_binding,
    issue_oidc_binding_cookie,
    require_csrf_protection,
    require_session,
)
from core.database import get_db
from core.logging import get_logger
from core.security.rate_limit import auth_rate_limit
from core.vendors.identity.base import IdentityError
from engine.account import sign_in_methods
from engine.account.auth import load_user, oidc_redirect_uri
from schema import SIGN_IN_METHOD_ID_PATTERN, LinkStart, LinkStartOut, SignInMethodsResponse

router = APIRouter()
logger = get_logger(__name__)

MethodId = Annotated[str, Path(pattern=SIGN_IN_METHOD_ID_PATTERN)]

_LINK_REFUSALS = {
    "unknown_provider": (status.HTTP_404_NOT_FOUND, "Unknown sign-in provider."),
    "already_linked": (status.HTTP_409_CONFLICT, "That sign-in method is already linked to your account."),
    "limit": (status.HTTP_409_CONFLICT, "No more sign-in methods can be linked to this account."),
}


@router.get("/identities", response_model=SignInMethodsResponse)
async def list_sign_in_methods(
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> SignInMethodsResponse:
    """The account's sign-in methods (its own first) and the IdPs it could still link."""
    user = await load_user(db, ctx.user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in.")
    return await sign_in_methods.list_methods(db, user)


@router.post(
    "/identities/link",
    response_model=LinkStartOut,
    dependencies=[Depends(require_csrf_protection), Depends(auth_rate_limit)],
)
async def start_link(
    body: LinkStart,
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> LinkStartOut:
    """Start linking another IdP: the SPA navigates to the returned URL.

    The flow is bound to this browser like every sign-in (the binding cookie is
    set on this response) and carries the account id server-side, so the
    callback can only add the identity to this account.
    """
    user = await load_user(db, ctx.user_id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not signed in.")
    try:
        await sign_in_methods.check_can_link(db, user, body.provider)
    except sign_in_methods.LinkRefused as exc:
        code, detail = _LINK_REFUSALS[exc.code]
        raise HTTPException(status_code=code, detail=detail) from exc
    binding = get_oidc_binding(request) or secrets.token_urlsafe(32)
    try:
        url = await begin_login(
            oidc_redirect_uri(request, body.provider),
            binding=binding,
            provider=body.provider,
            link_user_id=user.id,
        )
    except IdentityError as exc:
        logger.error("sign_in_link_start_failed", "Could not start linking a sign-in method",
                     failure_reason="link_start_failed")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail="Could not start the sign-in. Please try again."
        ) from exc
    issue_oidc_binding_cookie(response, binding, OIDC_FLOW_TTL_SECONDS)
    return LinkStartOut(url=url)


@router.delete(
    "/identities/{method_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf_protection), Depends(auth_rate_limit)],
)
async def remove_sign_in_method(
    method_id: MethodId,
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove a linked method. The account's own sign-in method is not removable."""
    if not await sign_in_methods.unlink(db, ctx.user_id, method_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such sign-in method.")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
