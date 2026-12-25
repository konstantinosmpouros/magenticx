import secrets
from datetime import datetime, timezone
from typing import Literal
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import RedirectResponse
from core.logging import get_logger, set_context
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import get_db, upsert_user_from_identity, IdentityConflictError
from core.database.models import identity_owner_id
from schema import (
    SIGN_IN_PROVIDER_PATTERN,
    AccountListResponse,
    AuthResponse,
    SwitchAccountRequest,
)
from core.security.rate_limit import auth_rate_limit, refresh_rate_limit
from core.settings import settings
from core.auth.session import (
    AuthContext,
    clear_device_cookie,
    clear_oidc_binding_cookie,
    get_device_id,
    get_oidc_binding,
    issue_device_cookie,
    issue_oidc_binding_cookie,
    resolve_parked_refresh,
    access_ttl_for_session,
    build_auth_response,
    clear_session_cookies,
    issue_session_cookies,
    is_stale,
    refresh_guard,
    require_csrf_protection,
    require_refresh_session,
    require_session,
    rotate_session,
)
from core.auth.parked import (
    ParkedSessionError,
    ParkedSessionUnavailable,
    parked_sessions,
)
from engine.account.devices import device_of, remember_device
from engine.account.session_revocations import end_request_session, is_session_revoked, revoke_session
from engine.account.status import open_deletion, pending_deletion_summary
from engine.account.auth import (
    account_exists,
    revocation_watermark,
    revoke_all_sessions,
    account_summary,
    end_parked_session,
    finalize_login,
    forget_parked_session,
    guard_add_account,
    load_user,
    oidc_redirect_uri,
    renew_session,
    require_multi_account,
)
from core.auth.app_sign_in import AppCodeError, issue_app_code
from core.auth.oidc import (
    OIDC_FLOW_TTL_SECONDS,
    AppLogin,
    CompletedLogin,
    LinkRedeemError,
    ReauthPurpose,
    begin_login,
    complete_login,
    consume_app_login,
    consume_login_binding,
    consume_park_intent,
    consume_reauth_intent,
    consume_reauth_purpose,
    is_link_flow,
)
from core.vendors.identity.base import IdentityAccessDeniedError, IdentityError
from engine.account import sign_in_methods
from engine.account.step_up import (
    SECRETS_PURPOSE,
    StepUpUnavailableError,
    grant_secrets_window,
    step_up_store,
)


router = APIRouter()
logger = get_logger(__name__)


@router.get("/session", response_model=AuthResponse, status_code=status.HTTP_200_OK)
async def session_me(
    request: Request,
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> AuthResponse:
    user = await load_user(db, ctx.user_id)
    if user is None or not user.is_active:
        logger.warning("session_me_user_invalid", "Session belongs to a missing or inactive user")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")
    set_context(user_id=ctx.user_id, session_id=ctx.id)
    await remember_device(
        db, user_id=ctx.user_id, sid=ctx.id, device=device_of(request), login_at=ctx.login_at
    )
    logger.debug("session_me", "Session introspection succeeded")
    deletion = pending_deletion_summary(await open_deletion(db, user.id))
    return AuthResponse(**build_auth_response(user, access_ttl_for_session(ctx), deletion))


@router.post(
    "/session/refresh",
    response_model=AuthResponse,
    status_code=status.HTTP_200_OK,
    # Token mint calls OCI KMS — per-IP ceiling on the pre-auth path.
    dependencies=[Depends(refresh_rate_limit)],
)
async def refresh_session(
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    ctx: AuthContext = Depends(require_refresh_session),
    db: AsyncSession = Depends(get_db),
) -> AuthResponse:
    try:
        user, issued, deletion = await renew_session(db, ctx, device_of(request, "web"))
    except HTTPException:
        clear_session_cookies(response)
        raise
    set_context(user_id=user.id, session_id=issued.session_id)
    issue_session_cookies(response, issued)
    logger.info("session_refresh_succeeded", "Session refresh succeeded")
    return AuthResponse(**build_auth_response(user, issued.access_ttl, pending_deletion_summary(deletion)))


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    db: AsyncSession = Depends(get_db),
) -> Response:
    revoked = await end_request_session(db, request)
    sid, revoked_user_id = revoked if revoked else (None, None)
    clear_session_cookies(response)
    # Logging out of the active account must also forget it as a *parked* one, or
    # it would reappear in the switcher as something to switch back into. The id
    # comes from the revoked token rather than a fresh require_session, so this
    # still works when the access token has already expired.
    device_id = get_device_id(request)
    if device_id and revoked_user_id:
        await parked_sessions.drop(device_id, revoked_user_id)
    logger.info("logout_completed", "Logout completed", had_session=sid is not None)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.post("/sessions/revoke-all", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_all_sessions_endpoint(
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """End every session this user holds, on every device, including this one.

    Not to be confused with ``/accounts/logout-all`` just below, which is the
    orthogonal one: that ends every *account* on this *browser*, this ends every
    *browser* for this *account*. The names are deliberately different shapes so
    a caller cannot reach for the wrong one by autocomplete.

    Sessions are stateless JWTs, so there is nothing to delete — a watermark on
    the user makes every token issued before now unacceptable
    (``engine.account.auth.revoke_all_sessions``).

    **This device is included, deliberately.** "Everywhere" that quietly spared
    the browser you pressed it in is a surprise, and the button is usually
    pressed because the user believes they are compromised — which is exactly
    when a surviving session is worst.

    This user's parked entry on this device is dropped too — parked accounts are
    the one other place a session survives, and leaving it would let the account
    switcher restore what was just ended. Other users parked on the same device
    are untouched; the watermark is keyed on the user, not the browser.
    """
    await revoke_all_sessions(db, ctx.user_id)

    # This user's parked entry only. A device can hold several accounts parked,
    # and revoking one user's sessions must not sign the others out — their
    # tokens are untouched by a watermark keyed on somebody else.
    device_id = get_device_id(request)
    if device_id:
        await parked_sessions.drop(device_id, ctx.user_id)
    clear_session_cookies(response)

    logger.info(
        "logout_all_completed",
        "All sessions revoked for the user",
        had_device=device_id is not None,
    )
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


# ---------------------------------------------------------------------------
# Multi-account: several signed-in accounts per browser, one active at a time.
#
# The active account always uses the normal session cookies; the others are
# "parked" server-side (core/auth/parked.py). Every endpoint here requires a
# valid ACTIVE session on top of the device cookie - the device cookie alone must
# never be enough, or one stolen cookie would escalate to every parked account.
# ---------------------------------------------------------------------------
@router.get(
    "/accounts",
    response_model=AccountListResponse,
    status_code=status.HTTP_200_OK,
    # Deliberately NOT on auth_rate_limit: that is the per-IP *credential* bucket
    # for login/refresh. An authenticated UI read sharing it means any chatty
    # client burns the budget that protects sign-in — which is exactly what a
    # render loop here did once. The global per-identity budget middleware still
    # covers this route.
)
async def list_accounts(
    request: Request,
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> AccountListResponse:
    """The accounts this browser can switch between, the active one first.

    Identities are read from Postgres rather than stored beside the parked token,
    so a Redis dump cannot also leak who is signed in on which browser.
    """
    require_multi_account()
    set_context(user_id=ctx.user_id, session_id=ctx.id)

    active = await load_user(db, ctx.user_id)
    if active is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    accounts = [account_summary(active, current=True)]
    device_id = get_device_id(request)
    if device_id:
        for user_id in await parked_sessions.list_user_ids(device_id):
            if user_id == ctx.user_id:
                continue
            parked_user = await load_user(db, user_id)
            if parked_user is None:
                # The account was deleted while parked - drop the dangling entry.
                await parked_sessions.drop(device_id, user_id)
                continue
            accounts.append(account_summary(parked_user, current=False))

    max_accounts = settings.session.max_parked_accounts
    return AccountListResponse(
        accounts=accounts,
        canAddAccount=len(accounts) < max_accounts,
        maxAccounts=max_accounts,
    )


@router.post(
    "/accounts/switch",
    response_model=AuthResponse,
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(refresh_rate_limit)],
)
async def switch_account(
    payload: SwitchAccountRequest,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> AuthResponse:
    """Promote a parked account to active, parking the outgoing one.

    Three factors are required - a valid active session, the device cookie and a
    CSRF token - so neither a stolen device cookie nor a cross-site request can
    move a browser between identities.

    Every cookie is replaced in this single response, and both directions rotate
    their refresh token, so a captured parked token is single-use and its replay
    trips the refresh guard.
    """
    require_multi_account()
    device_id = get_device_id(request)
    if not device_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This browser has no other accounts signed in.",
        )
    if payload.user_id == ctx.user_id:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="That account is already active.")

    # Take the parked token first: if this fails nothing has changed yet, so the
    # caller simply stays signed in as whoever they already were.
    try:
        parked_token = await parked_sessions.take(device_id, payload.user_id)
    except ParkedSessionError as exc:
        logger.warning(
            "account_switch_unavailable",
            "Could not take the parked session",
            failure_reason="parked_session_unavailable",
        )
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc

    try:
        parked_ctx = await resolve_parked_refresh(parked_token)
    except Exception as exc:
        logger.warning(
            "account_switch_rejected",
            "Parked refresh token did not verify",
            failure_reason="parked_refresh_invalid",
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="That session has expired. Please sign in again.",
        ) from exc

    if parked_ctx.user_id != payload.user_id:
        # The stored blob is AAD-bound to (device, user), so this should be
        # unreachable; treat a mismatch as tampering rather than a mistake.
        logger.error(
            "account_switch_identity_mismatch",
            "Parked token subject does not match the requested account",
            failure_reason="parked_identity_mismatch",
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    target = await load_user(db, payload.user_id)
    if target is None or not target.is_active:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="User access has been disabled.")

    # A parked session is renewed here just as in a refresh, so it answers to the
    # same durable records: logged out, or ended by "log out of all devices".
    if await is_session_revoked(db, parked_ctx.id) or is_stale(
        {"iat": parked_ctx.issued_at}, revocation_watermark(target)
    ):
        logger.info("account_switch_revoked", "Switch rejected: the parked session was logged out")
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="That session has expired. Please sign in again.",
        )

    # Mint the incoming session, preserving its sid so the denylist and the
    # absolute refresh cap keep applying to the original login.
    target_deletion = await open_deletion(db, target.id)
    issued = await rotate_session(
        parked_ctx,
        is_active=target.is_active,
        pending_deletion=target_deletion is not None,
    )
    await refresh_guard.rotate(
        parked_ctx.id,
        parked_ctx.jti,
        issued.refresh_jti,
        settings.jwt.refresh_absolute_ttl_seconds,
        settings.jwt.refresh_reuse_grace_seconds,
    )

    await remember_device(
        db, user_id=target.id, sid=issued.session_id, device=device_of(request, "web"),
        login_at=parked_ctx.login_at,
    )

    # Park the outgoing account with a rotated token of its own.
    outgoing = await load_user(db, ctx.user_id)
    if outgoing is not None:
        try:
            outgoing_refresh = await require_refresh_session(request)
            outgoing_issued = await rotate_session(
                outgoing_refresh,
                is_active=outgoing.is_active,
                pending_deletion=await open_deletion(db, outgoing.id) is not None,
            )
            await refresh_guard.rotate(
                outgoing_refresh.id,
                outgoing_refresh.jti,
                outgoing_issued.refresh_jti,
                settings.jwt.refresh_absolute_ttl_seconds,
                settings.jwt.refresh_reuse_grace_seconds,
            )
            await parked_sessions.park(
                device_id,
                outgoing.id,
                outgoing_issued.refresh_token,
                settings.jwt.refresh_idle_ttl_seconds,
            )
        except (HTTPException, ParkedSessionError):
            # The switch already succeeded; failing to park the outgoing account
            # only drops it out of the switcher, which is far better than
            # refusing a switch whose new tokens have already been minted.
            logger.warning(
                "account_park_outgoing_failed",
                "Switched accounts but could not park the previous one",
                failure_reason="park_outgoing_failed",
            )
            # Its cookies are about to be replaced: nobody holds this session any more.
            await revoke_session(db, ctx.id)

    set_context(user_id=target.id, session_id=issued.session_id)
    issue_session_cookies(response, issued)
    issue_device_cookie(response, device_id)
    logger.info("account_switch_succeeded", "Switched the active account")
    return AuthResponse(**build_auth_response(target, issued.access_ttl, pending_deletion_summary(target_deletion)))


@router.post("/accounts/{target_user_id}/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout_account(
    target_user_id: str,
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Sign out of one specific account on this browser.

    Two cases, both ending with that account gone from the switcher:

    * **The active account** — identical to a plain logout: revoke its ``sid`` and
      clear the session cookies. The client is expected to have already switched
      away if it wants to stay signed in as someone else, because a switch needs a
      live session to authorise it.
    * **A parked account** — take its token, denylist the ``sid`` inside it, and
      drop the entry. Denylisting matters: discarding the stored copy alone would
      leave an exfiltrated copy usable until it expired.

    Same three factors as the rest of this group (active session + device cookie +
    CSRF), so one stolen cookie cannot sign a browser out of its other accounts.
    """
    require_multi_account()
    device_id = get_device_id(request)

    if target_user_id == ctx.user_id:
        revoked = await end_request_session(db, request)
        clear_session_cookies(response)
        if device_id:
            await parked_sessions.drop(device_id, target_user_id)
        logger.info(
            "account_logout_active",
            "Signed out of the active account",
            had_session=revoked is not None,
        )
        response.status_code = status.HTTP_204_NO_CONTENT
        return response

    if not device_id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="That account is not signed in on this browser.",
        )

    try:
        ended = await end_parked_session(db, device_id, target_user_id)
    except ParkedSessionUnavailable as exc:
        # Still parked, so still signed in: say so, and let them try again.
        logger.warning("account_logout_unavailable", "Could not end a parked session; it was kept")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="That account could not be signed out right now. Please try again.",
        ) from exc
    if not ended:
        # Already gone, or expired: a logout of something absent is a success.
        logger.info("account_logout_absent", "Parked account was already signed out")
        response.status_code = status.HTTP_204_NO_CONTENT
        return response

    logger.info(
        "account_logout_parked",
        "Signed out of a parked account",
        target_user_id=target_user_id,
    )
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


@router.post("/accounts/logout-all", status_code=status.HTTP_204_NO_CONTENT)
async def logout_all_accounts(
    request: Request,
    response: Response,
    _: None = Depends(require_csrf_protection),
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Sign out of every account on this browser.

    Exists so a shared machine is not left holding dormant logins: a plain logout
    ends only the active session, leaving the others switchable.
    """
    require_multi_account()
    device_id = get_device_id(request)
    removed = 0
    if device_id:
        # Each session is ended, not only forgotten: its tokens would outlive the
        # entry, and the device would stay on the account's list.
        for user_id in await parked_sessions.list_user_ids(device_id):
            removed += await forget_parked_session(db, device_id, user_id)
        await parked_sessions.clear(device_id)
    await end_request_session(db, request)
    clear_session_cookies(response)
    clear_device_cookie(response)
    logger.info(
        "logout_all_accounts_completed",
        "Signed out of every account on this device",
        parked_removed=removed,
        user_id=ctx.user_id,
    )
    response.status_code = status.HTTP_204_NO_CONTENT
    return response


# ---------------------------------------------------------------------------
# Sign-in through the configured identity provider (OIDC) — the only way in
# ---------------------------------------------------------------------------
@router.get("/config", status_code=status.HTTP_200_OK)
async def auth_config() -> dict:
    """Public: which login methods the SPA should offer. No secrets.

    The identity provider is the only method and settings refuse to boot without
    it, so ``oidcEnabled`` is always ``true``. It stays for one reason: a browser
    still running the previous SPA — a tab left open across the deploy, or the
    window where the bridge has rolled and the UI has not — reads it to decide
    whether to show the sign-in button. Removing it would hide the only way in
    from exactly those users. ``providers`` lists every configured IdP in
    button order (id, label, kind); ``identityProvider`` is the first one's id,
    for a SPA from before several IdPs could be configured.
    """
    return {
        "oidcEnabled": settings.identity.enabled,
        "identityProvider": settings.identity.default_provider,
        "providers": [p.model_dump() for p in sign_in_methods.configured_providers()],
    }


def _with_query(base: str, query: dict) -> str:
    """Append a query string to a configured redirect, whether or not it has one."""
    return f"{base}{'&' if '?' in base else '?'}{urlencode(query)}"


#: Where a fresh sign-in for secrets lands (plan 46). Fixed paths on our own
#: origin, never taken from the request: no open redirect. The popup page is a
#: static file of the UI (no inline script — the CSP forbids it) that tells the
#: opening tab how it went and closes itself.
STEP_UP_DONE_PATH = "/plugins?tab=installed&reauth=done"
STEP_UP_FAILED_PATH = "/plugins?tab=installed&reauth=failed"
STEP_UP_POPUP_PATH = "/step-up-done.html"


def _step_up_landing(purpose: ReauthPurpose, *, ok: bool, reason: str | None = None) -> str:
    """The fixed landing page of a fresh sign-in for secrets, popup or not.

    ``reason`` is one of the callback's own fixed refusal codes, never input.
    """
    if purpose.popup:
        # `popup=1` tells the page to close itself rather than navigate back
        # to Plugins: COOP has usually severed `window.opener` by now.
        query = {"ok": "1", "popup": "1"} if ok else {"ok": "0", "reason": reason or "failed", "popup": "1"}
        return _with_query(STEP_UP_POPUP_PATH, query)
    if ok:
        return STEP_UP_DONE_PATH
    return _with_query(STEP_UP_FAILED_PATH, {"reason": reason or "failed"})


@router.get("/oidc/login", dependencies=[Depends(auth_rate_limit)])
async def oidc_login(
    request: Request,
    park: bool = False,
    reauth: bool = False,
    purpose: Literal["secrets"] | None = None,
    popup: bool = False,
    provider: str | None = Query(None, pattern=SIGN_IN_PROVIDER_PATTERN),
    app: str | None = Query(None, pattern=r"^[a-z][a-z0-9-]{0,31}$"),
    challenge: str | None = Query(None, pattern=r"^[A-Za-z0-9_-]{43}$"),
    db: AsyncSession = Depends(get_db),
) -> RedirectResponse:
    """Begin the auth-code flow — 302 the browser to the identity provider.

    ``?provider=<id>`` picks one of the configured IdPs (``IDENTITY_PROVIDERS``;
    the first when omitted). A re-authentication without one goes to the IdP of
    the account's own identity, so it never asks someone for an IdP they lack.

    ``?park=true`` is the "add another account" path. The intent cannot ride along
    with the redirect, so it is stored against the flow's single-use state and
    read back in the callback.

    ``?reauth=true`` asks the *signed-in* user to prove it is still them (plan 32:
    deleting the account needs a recent sign-in). The IdP is told to ask for the
    credentials again, and the callback accepts only the same account.

    ``?reauth=true&purpose=secrets`` is the fresh sign-in before managing stored
    secrets (plan 46): on success the new session gets a 10-minute window
    (``engine.account.step_up``). ``&popup=1`` ends it on a page that tells the
    opening tab and closes; without it the browser lands back on Plugins → MCP.
    At most ``USER_SECRETS_STEP_UP_STARTS_PER_HOUR`` such starts per user.

    ``?app=<name>&challenge=<S256>`` is a sign-in the mobile app opened in the
    phone's browser: it ends on that app's configured address with a one-time
    code instead of cookies (``core.auth.app_sign_in``).

    Every sign-in is bound to this browser (login-CSRF defence): a random binding
    goes in an httpOnly cookie, its hash with the flow. A browser that already
    holds one (a second tab signing in) reuses it, so both tabs' callbacks match.
    """
    if not settings.identity.enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SSO is not enabled.")
    if purpose is not None and not reauth:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="A purpose needs reauth=true.")
    if provider is not None and provider not in settings.identity.provider_ids:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown sign-in provider.")
    app_login: AppLogin | None = None
    if app is not None or challenge is not None:
        if app is None or challenge is None or park or reauth:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="An app sign-in needs app and challenge, and nothing else."
            )
        if app not in settings.identity.app_returns:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown app.")
        app_login = AppLogin(app=app, challenge=challenge)
    reauth_user_id: str | None = None
    reauth_purpose: ReauthPurpose | None = None
    if reauth:
        reauth_user_id = (await require_session(request)).user_id
        if provider is None:
            account = await load_user(db, reauth_user_id)
            provider = sign_in_methods.primary_provider(account) if account is not None else None
        if purpose == SECRETS_PURPOSE:
            if not await step_up_store.allow_start(reauth_user_id):
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail="Too many sign-in requests. Please try again later.",
                )
            reauth_purpose = ReauthPurpose(purpose=purpose, popup=popup)
    elif park:
        await guard_add_account(request)
    binding = get_oidc_binding(request) or secrets.token_urlsafe(32)
    try:
        auth_uri = await begin_login(
            oidc_redirect_uri(request, provider),
            binding=binding,
            provider=provider,
            park=park and not reauth,
            reauth_user_id=reauth_user_id,
            reauth_purpose=reauth_purpose,
            app_login=app_login,
        )
    except IdentityError as exc:
        logger.error(
            "oidc_login_start_failed",
            "Failed to start the sign-in",
            failure_reason="oidc_login_start_failed",
        )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="Could not start the sign-in. Please try again.",
        ) from exc
    # deepcode ignore OR: the identity provider's URL on its configured authority
    redirect = RedirectResponse(auth_uri, status_code=status.HTTP_302_FOUND)
    issue_oidc_binding_cookie(redirect, binding, OIDC_FLOW_TTL_SECONDS)
    return redirect


@router.get("/oidc/callback")
async def oidc_callback(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> RedirectResponse:
    """The IdP's redirect target: validate the id_token, resolve the user by
    (issuer, subject), mint
    the session cookies, and land the browser in the SPA. The only sign-in path.

    On any failure we redirect back to the login screen with an ``sso`` reason
    query rather than leaking an error page — no session cookies are set. The
    browser's sign-in binding is spent either way: its cookie is cleared."""
    response = await _complete_oidc_callback(request, db)
    clear_oidc_binding_cookie(response)
    return response


async def _complete_oidc_callback(request: Request, db: AsyncSession) -> RedirectResponse:
    if not settings.identity.enabled:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="SSO is not enabled.")

    # Read "add another account" first, not just on success. A refusal during
    # an add-account sign-in must land back on the add-account screen: without
    # ?add=1 the login page sees the first account's still-valid session,
    # restores it and reloads into the app — taking the error message with it,
    # so the user sees nothing happen and never learns why. Single use: the
    # intent is consumed here either way, and the flow's own state is validated
    # (and consumed) by complete_login below.
    park_previous = await consume_park_intent(request.query_params.get("state"))
    reauth_user_id = await consume_reauth_intent(request.query_params.get("state"))
    # Consumed either way (single use); it counts only for a re-authentication.
    reauth_purpose = await consume_reauth_purpose(request.query_params.get("state"))
    if reauth_user_id is None:
        reauth_purpose = None
    app_login = await consume_app_login(request.query_params.get("state"))

    def _deny(reason: str) -> RedirectResponse:
        if app_login is not None:
            return _app_landing(app_login, {"error": reason})
        if reauth_purpose is not None:
            return RedirectResponse(
                _step_up_landing(reauth_purpose, ok=False, reason=reason), status_code=status.HTTP_302_FOUND
            )
        if reauth_user_id is not None:
            # A failed re-authentication leaves the existing session untouched, so
            # the user is still signed in: land back in the app, not on login.
            return RedirectResponse(
                _with_query(settings.identity.post_login_redirect, {"reauth": "failed", "reason": reason}),
                status_code=status.HTTP_302_FOUND,
            )
        query = {"sso": reason}
        if park_previous:
            query["add"] = "1"
        base = settings.identity.login_error_redirect
        separator = "&" if "?" in base else "?"
        return RedirectResponse(f"{base}{separator}{urlencode(query)}", status_code=status.HTTP_302_FOUND)

    # Login CSRF: the state must have been started by *this* browser (its binding
    # cookie), checked before the code is redeemed. A link someone else started —
    # say an attacker's own half-finished sign-in — is refused here.
    if not await consume_login_binding(request.query_params.get("state"), get_oidc_binding(request)):
        logger.warning(
            "oidc_login_binding_mismatch",
            "A sign-in callback came from a browser that did not start it",
            failure_reason="login_binding_mismatch",
        )
        if await is_link_flow(request.query_params.get("state")):
            # The person is still signed in: say so in the app, not on the login page.
            return _link_landing("failed", "failed")
        return _deny("failed")

    try:
        completed = await complete_login(dict(request.query_params))
    except LinkRedeemError as exc:
        # The reason is one of the provider's own fixed messages (never a token): what an operator needs.
        logger.warning(
            "sign_in_link_rejected", "A sign-in method could not be linked",
            failure_reason="link_rejected", reason=str(exc)[:160],
        )
        return _link_landing("failed", "denied" if exc.denied else "failed")
    except IdentityAccessDeniedError:
        # Authenticated fine, but not authorized (not in an allowed group) — a
        # deliberate access decision, not a transient failure.
        logger.warning("oidc_access_denied", "The user is not authorized to sign in", failure_reason="oidc_access_denied")
        return _deny("denied")
    except IdentityError as exc:
        logger.warning(
            "oidc_callback_rejected", "The sign-in was rejected",
            failure_reason="oidc_callback_rejected", reason=str(exc)[:160],
        )
        return _deny("failed")

    identity = completed.identity
    if completed.link_user_id is not None:
        return await _finish_link(request, db, completed)

    if reauth_user_id is not None:
        # Checked BEFORE the user table is touched: a re-authentication as some
        # other account must neither switch accounts nor create one. Any of the
        # account's sign-in methods proves it is still them.
        expected = await load_user(db, reauth_user_id)
        if expected is None or await identity_owner_id(db, identity) != reauth_user_id:
            logger.warning("oidc_reauth_mismatch", "Re-authentication used a different account", failure_reason="reauth_mismatch")
            return _deny("mismatch")

    # First visit = this sign-in creates the account (plan 49): asked before the
    # upsert, which is what would create the row.
    is_new_account = not await account_exists(db, identity)
    login_time = datetime.now(timezone.utc).replace(tzinfo=None)
    display_name = (identity.claims or {}).get("name")
    try:
        user = await upsert_user_from_identity(
            db,
            identity=identity,
            metadata={
                "last_login_at": login_time,
                "full_name": display_name,
                "display_name": display_name,
            },
        )
    except IdentityConflictError:
        # A first-time sign-in whose username or email already belongs to another
        # account. Refused rather than merged: resolving by (issuer, subject) only is what stops
        # a matching email from ever handing over someone else's account.
        logger.warning("oidc_identity_conflict", "A new identity collides with an existing account", failure_reason="oidc_identity_conflict")
        return _deny("conflict")

    if not user.is_active:
        logger.warning("oidc_user_inactive", "The signed-in user is inactive", user_id=user.id, failure_reason="inactive_user")
        return _deny("disabled")

    user.last_login_at = login_time
    await db.commit()
    await db.refresh(user)

    if app_login is not None:
        # The session is minted when the app collects it, and this browser keeps
        # whatever session it already had: no cookie is set or replaced here.
        try:
            code = await issue_app_code(user.id, app_login)
        except AppCodeError:
            return _deny("failed")
        logger.info("oidc_app_login_ready", "Sign-in done in the browser, handing it to the app",
                    new_account=is_new_account)
        return _app_landing(app_login, {"code": code})

    # Honour "add another account" (read above) so the session already in the
    # browser is parked instead of replaced. The shared finaliser owns the
    # cookies, the device cookie and the refresh-guard registration, so the
    # account switcher sees the same thing either way.
    target = settings.identity.post_login_redirect
    if reauth_purpose is not None:
        target = _step_up_landing(reauth_purpose, ok=True)
    elif reauth_user_id is not None:
        # The SPA reopens the action that asked for the re-authentication.
        target = _with_query(target, {"reauth": "done"})
    elif is_new_account and not park_previous:
        # A brand-new account opens on the welcome. Fixed config, never from the
        # request. An added (parked) account keeps the usual landing.
        target = settings.identity.welcome_redirect
    redirect = RedirectResponse(target, status_code=status.HTTP_302_FOUND)
    issued = await finalize_login(
        db,
        request,
        redirect,
        user,
        park_previous=park_previous and reauth_user_id is None,
        pending_deletion=await open_deletion(db, user.id) is not None,
    )
    if reauth_purpose is not None:
        # The window belongs to the session just minted — the one the browser
        # now holds — never to the one that asked.
        try:
            await grant_secrets_window(issued.session_id)
        except StepUpUnavailableError:
            logger.warning("step_up_grant_failed", "Could not open the secrets window after a fresh sign-in",
                           failure_reason="step_up_unavailable")
            redirect.headers["location"] = _step_up_landing(reauth_purpose, ok=False, reason="unavailable")
    logger.info(
        "oidc_login_succeeded",
        "User signed in through the identity provider",
        added_account=park_previous,
        new_account=is_new_account,
    )
    return redirect


def _app_landing(app_login: AppLogin, query: dict) -> RedirectResponse:
    """Open the app that started the sign-in, on its configured address, with a code or an error.

    The app is unknown only if its entry was removed while the person was
    signing in; then the browser is left on our own login page.
    """
    address = settings.identity.app_returns.get(app_login.app)
    if address is None:
        return RedirectResponse(settings.identity.login_error_redirect, status_code=status.HTTP_302_FOUND)
    # deepcode ignore OR: an address of APP_SIGN_IN_RETURNS, never one from the request
    return RedirectResponse(
        _with_query(address, query), status_code=status.HTTP_302_FOUND, headers={"Cache-Control": "no-store"}
    )


def _link_landing(outcome: str, reason: str | None = None) -> RedirectResponse:
    """Back into the app after a link (Settings → Security picks up ``?link=``).

    The person is still signed in either way: a link never touches the session.
    ``reason`` is one of the callback's fixed codes, never input.
    """
    query = {"link": "done"} if outcome == "done" else {"link": "failed", "reason": reason or "failed"}
    return RedirectResponse(_with_query(settings.identity.post_login_redirect, query), status_code=status.HTTP_302_FOUND)


async def _finish_link(request: Request, db: AsyncSession, completed: CompletedLogin) -> RedirectResponse:
    """Add the verified identity to the account that started the link.

    The browser must still hold a session of that same account: a link started
    by one account and finished after a switch (or a sign-out) is refused, so an
    identity is only ever added to the account that asked for it.
    """
    try:
        current = await require_session(request)
    except HTTPException:
        return _link_landing("failed", "mismatch")
    if current.user_id != completed.link_user_id:
        logger.warning("sign_in_link_mismatch", "A link finished in another account's session", failure_reason="link_mismatch")
        return _link_landing("failed", "mismatch")
    outcome = await sign_in_methods.complete_link(db, current.user_id, completed.identity, completed.provider)
    return _link_landing("done") if outcome == "done" else _link_landing("failed", outcome)
