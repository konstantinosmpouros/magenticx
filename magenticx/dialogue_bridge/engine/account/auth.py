"""Authentication helpers used by the auth router.

The router keeps only request handling; everything it needs beyond that lives
here — the user lookups, the multi-account guards, and the login finaliser that
mints cookies (and parks the outgoing session on the "add another account" path).

Kept out of ``core/auth/`` on purpose: that package owns the *mechanism* (token
minting and verification, cookies, the parked-session store), while these are the
service's request-shaped helpers that compose it.
"""
from __future__ import annotations

from datetime import UTC, datetime

from fastapi import HTTPException, Request, Response, status
from sqlalchemy import delete, select, update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.vendors.identity.base import AuthIdentity, IdentityError
from core.auth.parked import (
    ParkedAccountLimit,
    ParkedSessionError,
    ParkedSessionUnavailable,
    new_device_id,
    parked_sessions,
)
from core.auth.session import (
    AuthContext,
    get_device_id,
    has_refresh_cookie,
    is_stale,
    session_revocation,
    issue_device_cookie,
    issue_session_cookies,
    mint_login_session,
    refresh_guard,
    require_refresh_session,
    resolve_parked_refresh,
    rotate_session,
)
from core.auth.tokens import IssuedTokens
from core.database import AccountDeletionTable, SessionLocal, UserSessionTable, UserTable
from core.database.models import identity_owner_id
from core.settings import settings
from core.logging import get_logger, set_context
from engine.account.devices import Device, device_of, end_surplus_devices, remember_device
from engine.account.session_revocations import is_session_revoked, revoke_session
from engine.account.status import open_deletion
from schema import AccountSummary

logger = get_logger(__name__)


async def load_user(db: AsyncSession, user_id: str) -> UserTable | None:
    result = await db.execute(select(UserTable).where(UserTable.id == user_id))
    return result.scalar_one_or_none()


async def account_exists(db: AsyncSession, identity: AuthIdentity) -> bool:
    """Whether an account already opens for this identity (its own or a linked one).

    Asked by the OIDC callback just before the upsert: ``False`` means this
    sign-in is about to create the account, so it lands on the first-visit
    welcome. A linked sign-in method counts: it opens its account. Indexed
    lookups only."""
    return await identity_owner_id(db, identity) is not None


async def guard_add_account(request: Request) -> None:
    """Reject an "add another account" attempt that would exceed the cap.

    Checked *before* authenticating: the cap is a security bound on how many live
    credentials one browser may hold, and failing early avoids both a pointless
    credential check and a successful login we would then have to discard.
    """
    if not settings.session.multi_account_enabled:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Multiple accounts are not enabled.",
        )
    device_id = get_device_id(request)
    if not device_id:
        return
    # +1 for the account currently active, which is about to be parked.
    if await parked_sessions.count(device_id) + 1 >= settings.session.max_parked_accounts:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"You can be signed in to at most {settings.session.max_parked_accounts} "
                "accounts. Sign out of one first."
            ),
        )


async def _session_of_browser(request: Request) -> AuthContext | None:
    """The live session a browser holds while it signs in again, if any."""
    if not has_refresh_cookie(request):
        return None
    try:
        return await require_refresh_session(request)
    except HTTPException:
        return None  # expired or already ended


async def _park_session(device_id: str, previous: AuthContext) -> bool:
    """Keep another account's session for the switcher. ``False`` if it could not be kept."""
    try:
        previous_user = await load_user_active(previous.user_id)
        # No pending-deletion marker needed on a parked token:
        # switching back to it re-reads that from the database.
        rotated = await rotate_session(previous, is_active=previous_user)
        await refresh_guard.rotate(
            previous.id,
            previous.jti,
            rotated.refresh_jti,
            settings.jwt.refresh_absolute_ttl_seconds,
            settings.jwt.refresh_reuse_grace_seconds,
        )
        await parked_sessions.park(
            device_id,
            previous.user_id,
            rotated.refresh_token,
            settings.jwt.refresh_idle_ttl_seconds,
        )
    except ParkedAccountLimit as exc:
        # Should be unreachable (guard_add_account ran first), but never
        # silently drop the previous account: tell the caller instead.
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS, detail=str(exc)
        ) from exc
    except (HTTPException, ParkedSessionError):
        logger.warning(
            "account_park_previous_failed",
            "Could not park the previous account; it will need a fresh sign-in",
            failure_reason="park_previous_failed",
        )
        return False
    logger.info(
        "account_parked",
        "Parked the previous account while adding another",
        previous_user_id=previous.user_id,
    )
    return True


async def end_parked_session(db: AsyncSession, device_id: str, user_id: str) -> bool:
    """Forget an account parked on this browser and end its session. ``False`` if none could be ended.

    Discarding the stored copy alone would leave an exfiltrated one usable until
    it expired, and the device on the account's list. So when it cannot be read
    right now (:class:`ParkedSessionUnavailable`) it is kept, and the caller decides.
    """
    try:
        token = await parked_sessions.take(device_id, user_id)
    except ParkedSessionUnavailable:
        raise
    except ParkedSessionError:
        # Absent, or unreadable for good: forget it.
        await parked_sessions.drop(device_id, user_id)
        return False
    try:
        parked = await resolve_parked_refresh(token)
    except Exception:
        # Expired, already ended, or its key is gone. The entry is deleted, and a
        # sign-in in progress must not fail over an old session.
        logger.info("parked_session_unverifiable", "Dropped an unusable parked session")
        return False
    await revoke_session(db, parked.id)
    return True


async def forget_parked_session(db: AsyncSession, device_id: str, user_id: str) -> bool:
    """:func:`end_parked_session` for a caller that cannot wait: a sign-in, or leaving every account.

    While KMS is away the entry is dropped with its session still alive, until it
    expires or the account signs that device out from its list.
    """
    try:
        return await end_parked_session(db, device_id, user_id)
    except ParkedSessionUnavailable:
        await parked_sessions.drop(device_id, user_id)
        logger.warning("parked_session_left_alive", "Forgot a parked session that could not be ended")
        return False


async def finalize_login(
    db: AsyncSession,
    request: Request,
    response: Response,
    user: UserTable,
    *,
    park_previous: bool,
    pending_deletion: bool = False,
) -> "object":
    """Mint the session cookies for a successful login.

    A browser holds one session. The one it already has is ended here, or its
    tokens would live on for days with nobody holding them, and every sign-in
    would add a device. The exception is ``park_previous`` (the "add another
    account" path): another account's session is rotated and parked instead, so
    the user keeps both. The outgoing session is read from the request, which
    still carries the old cookies at this point.

    A device cookie is (re)issued whenever multi-account is enabled, so the very
    first login establishes the browser's parked-session index.

    ``pending_deletion`` (read by the caller, which holds the database session)
    marks the new session as frozen: signing in during a deletion's grace period
    is how a user cancels it, and that is all the session may do (plan 32).
    """
    previous = await _session_of_browser(request)
    # Before anything is ended: a sign-in that fails here signs nobody out.
    issued = await start_session(
        db, user, device=device_of(request, "web"), pending_deletion=pending_deletion
    )

    parked = False
    if settings.session.multi_account_enabled:
        device_id = get_device_id(request) or new_device_id()
        if park_previous and previous is not None and previous.user_id != user.id:
            parked = await _park_session(device_id, previous)
        # The account just signed into may also be parked here: end that session
        # too, so it is never listed as both active and switchable.
        await forget_parked_session(db, device_id, user.id)
        issue_device_cookie(response, device_id)

    if previous is not None and not parked:
        await revoke_session(db, previous.id)
    await end_surplus_devices(db, user_id=user.id, keep=issued.session_id)

    set_context(user_id=user.id, session_id=issued.session_id)
    # Reading the previous session left its owner here, and the access log believes this first.
    request.state.user_id, request.state.session_id = user.id, issued.session_id
    issue_session_cookies(response, issued)
    return issued


async def start_session(
    db: AsyncSession, user: UserTable, *, device: Device, pending_deletion: bool
) -> IssuedTokens:
    """A brand-new session, known to the refresh guard and listed among the user's devices.

    Where its tokens go is the caller's matter.
    """
    issued = await mint_login_session(user, pending_deletion=pending_deletion)
    await refresh_guard.register(
        issued.session_id, issued.refresh_jti, settings.jwt.refresh_absolute_ttl_seconds
    )
    await remember_device(db, user_id=user.id, sid=issued.session_id, device=device)
    return issued


async def renew_session(
    db: AsyncSession, ctx: AuthContext, device: Device
) -> tuple[UserTable, IssuedTokens, AccountDeletionTable | None]:
    """A new token pair for a verified refresh token: one set of rules for the web and the app.

    Returns the account, the pair, and the account's open deletion if it has one.
    Raises 401 for a token that was replayed, or a session or account that ended.
    """
    # Refresh-token reuse detection FIRST — a replayed old refresh token never
    # reaches the account. An old jti presented past the grace window means the
    # token was stolen/replayed → revoke the whole session so neither the
    # attacker's nor the victim's copy survives; both are forced to re-authenticate.
    if await refresh_guard.status(ctx.id, ctx.jti) == "reuse":
        await revoke_session(db, ctx.id)
        logger.warning(
            "refresh_token_reuse_detected",
            "Refresh token reuse detected — session revoked",
            failure_reason="refresh_token_reuse",
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    user = await load_user(db, ctx.user_id)
    if user is None or not user.is_active:
        logger.warning("refresh_user_invalid", "Refresh belongs to a missing or inactive user")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    # Revoke-all, read from the DURABLE column rather than the cache. The row is
    # already loaded, so this costs nothing — and it is what makes a Redis outage
    # bound a stolen token to its remaining access lifetime instead of letting it
    # renew indefinitely. The access path is fail-open by necessity (no DB
    # session on that hot path); this one is not.
    if ctx.issued_at is not None and is_stale(
        {"iat": ctx.issued_at}, revocation_watermark(user)
    ):
        logger.info(
            "refresh_revoked_by_logout_all",
            "Refresh rejected: the session predates a log-out-everywhere",
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    # The same strictness for a plain logout: Redis may have forgotten it (it was
    # restarted, or evicted the entry when full), and a renewed token would
    # outlive the logout by weeks.
    if await is_session_revoked(db, ctx.id):
        logger.info("refresh_revoked_by_logout", "Refresh rejected: the session was logged out")
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required.")

    # Re-read on every rotation: a deletion requested or cancelled since the
    # last refresh adds or drops the session's pending-deletion marker here.
    deletion = await open_deletion(db, user.id)
    issued = await rotate_session(ctx, is_active=user.is_active, pending_deletion=deletion is not None)
    # Advance the tracked jti to the freshly-minted one and grace the old jti, so a
    # legitimate concurrent/retried refresh in flight isn't misread as reuse.
    await refresh_guard.rotate(
        ctx.id, ctx.jti, issued.refresh_jti,
        settings.jwt.refresh_absolute_ttl_seconds,
        settings.jwt.refresh_reuse_grace_seconds,
    )
    await remember_device(db, user_id=user.id, sid=ctx.id, device=device, login_at=ctx.login_at)
    return user, issued, deletion


async def load_user_active(user_id: str) -> bool:
    """Whether a user is still active, without holding a request-scoped session.

    Used on the park path, where the outgoing account's row is not otherwise
    loaded; a deactivated account must not be parked as though it were usable.
    """
    try:
        async with SessionLocal() as db:
            user = await load_user(db, user_id)
            return bool(user and user.is_active)
    except SQLAlchemyError:
        logger.warning("park_user_lookup_failed", "Could not confirm the outgoing user is active")
        return False


def require_multi_account() -> None:
    """Fail closed when the feature is disabled, so it cannot even be probed."""
    if not settings.session.multi_account_enabled:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Multiple accounts are not enabled.",
        )


def account_summary(user: UserTable, *, current: bool) -> AccountSummary:
    return AccountSummary(
        id=user.id,
        username=user.username,
        email=user.email,
        display_name=getattr(user, "shown_name", None),
        avatar_url=getattr(user, "avatar_url", None),
        avatar_updated_at=getattr(user, "avatar_updated_at", None),
        is_active=user.is_active,
        current=current,
    )


def oidc_redirect_uri(request: Request, provider: str | None = None) -> str:
    """The browser-facing callback URL registered at the identity provider.

    One callback serves every IdP. Prefer the provider's explicit config (it must
    match what is registered there exactly), then the default provider's; fall
    back to the forwarded origin behind nginx for local convenience."""
    ident = settings.identity
    configured = ident.provider_settings(provider).redirect_uri if provider else None
    if configured or ident.redirect_uri:
        return configured or ident.redirect_uri
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    if not host:
        raise IdentityError("Cannot determine the redirect URI; set the provider's *_REDIRECT_URI.")
    return f"{proto}://{host}/api/v1/auth/oidc/callback"


__all__ = [
    "account_summary",
    "finalize_login",
    "guard_add_account",
    "load_user",
    "load_user_active",
    "oidc_redirect_uri",
    "renew_session",
    "require_multi_account",
    "start_session",
]


async def revoke_all_sessions(db: AsyncSession, user_id: str) -> datetime:
    """End every session this user holds. Returns the watermark that was set.

    Durable half first, cache second, and the order is not arbitrary: a crash
    between them leaves the revocation **applied** (the row is authoritative and
    the refresh path reads it) rather than silently lost. Reversed, a crash would
    leave the cache rejecting sessions the database has no record of — which
    evaporates on the next Redis flush.

    The instant comes from the database clock so it cannot disagree with the
    ``updated_at`` written in the same statement.
    """
    at = datetime.now(UTC).replace(tzinfo=None)
    await db.execute(
        update(UserTable).where(UserTable.id == user_id).values(sessions_revoked_at=at)
    )
    await db.execute(delete(UserSessionTable).where(UserSessionTable.user_id == user_id))
    await db.commit()
    await session_revocation.revoke_all(user_id, at.replace(tzinfo=UTC))
    return at


def revocation_watermark(user: UserTable | None) -> int | None:
    """A loaded user row's watermark as an epoch int, or ``None``.

    Reads the durable column rather than the cache, for the paths that already
    hold the row — the refresh handler loads it anyway, so the strict check there
    costs no extra round trip.
    """
    at = getattr(user, "sessions_revoked_at", None) if user is not None else None
    if at is None:
        return None
    if at.tzinfo is None:
        at = at.replace(tzinfo=UTC)
    return int(at.timestamp())
