"""The mobile app's session: a one-time code for tokens, and tokens for new ones.

The browser's half of an app sign-in is the ordinary ``/oidc/login`` and
``/oidc/callback`` (``router.account.auth``). These two routes are the app's
half. They answer with the tokens in the body and never touch a cookie, and
they take nothing from one either, so neither needs a CSRF token.
"""
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.app_sign_in import AppCodeError, redeem_app_code
from core.auth.session import AuthContext, is_stale, require_bearer_refresh_session
from core.auth.tokens import IssuedTokens
from core.database import UserTable, get_db
from core.logging import get_logger, set_context
from core.security.rate_limit import auth_rate_limit, refresh_rate_limit
from engine.account.auth import load_user, renew_session, revocation_watermark, start_session
from engine.account.devices import device_of, end_surplus_devices
from engine.account.status import open_deletion, pending_deletion_summary
from schema import AppSessionResponse, AppTokenRequest

router = APIRouter()
logger = get_logger(__name__)


def _app_session(response: Response, user: UserTable, issued: IssuedTokens, deletion) -> AppSessionResponse:
    # A response with tokens must not be kept by anything on its way (RFC 6749 § 5.1).
    response.headers["Cache-Control"] = "no-store"
    return AppSessionResponse(
        access_token=issued.access_token,
        refresh_token=issued.refresh_token,
        expires_in=issued.access_ttl,
        refresh_expires_in=issued.refresh_ttl,
        user=user,
        pendingDeletion=pending_deletion_summary(deletion),
    )


@router.post(
    "/token",
    response_model=AppSessionResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(auth_rate_limit)],
)
async def app_token(
    payload: AppTokenRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> AppSessionResponse:
    """Trade the code the browser brought to the app, and its verifier, for a new session."""
    refused = HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="The sign-in could not be completed.")
    try:
        redeemed = await redeem_app_code(payload.code, payload.verifier)
    except AppCodeError as exc:
        logger.warning("app_code_rejected", "An app sign-in code was refused",
                       failure_reason="app_code_rejected", reason=str(exc))
        raise refused from exc

    user = await load_user(db, redeemed.user_id)
    # Deactivated, or signed out everywhere, in the minute since the code was issued.
    if user is None or not user.is_active or is_stale({"iat": redeemed.issued_at}, revocation_watermark(user)):
        logger.warning("app_code_user_invalid", "An app sign-in code belongs to an account that may not sign in",
                       failure_reason="app_code_user_invalid")
        raise refused

    deletion = await open_deletion(db, user.id)
    issued = await start_session(
        db, user, device=device_of(request, "app"), pending_deletion=deletion is not None
    )
    await end_surplus_devices(db, user_id=user.id, keep=issued.session_id)
    set_context(user_id=user.id, session_id=issued.session_id)
    logger.info("app_login_succeeded", "User signed in to the mobile app")
    return _app_session(response, user, issued, deletion)


@router.post(
    "/refresh",
    response_model=AppSessionResponse,
    status_code=status.HTTP_200_OK,
    # Token mint calls the cloud HSM — per-IP ceiling on the pre-auth path.
    dependencies=[Depends(refresh_rate_limit)],
)
async def app_refresh(
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(require_bearer_refresh_session),
    db: AsyncSession = Depends(get_db),
) -> AppSessionResponse:
    """A new pair for the refresh token in the ``Authorization`` header, under the web's own rules."""
    user, issued, deletion = await renew_session(db, ctx, device_of(request, "app"))
    set_context(user_id=user.id, session_id=issued.session_id)
    logger.info("app_session_refresh_succeeded", "Mobile app session refresh succeeded")
    return _app_session(response, user, issued, deletion)
