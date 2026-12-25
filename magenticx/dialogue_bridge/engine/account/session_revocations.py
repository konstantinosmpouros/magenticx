"""The durable half of a logout, and the loop that keeps Redis in step with it.

A stateless session can only be ended by remembering that it ended. Redis holds
that memory where every request can read it cheaply (``LogoutDenylist``,
``SessionRevocation`` in ``core.auth.session``), but Redis may forget: it has no
persistence, and at its memory limit it evicts keys. A forgotten logout looks
exactly like no logout, so nothing fails and nothing is logged — a copy of the
cookies taken before the logout simply works again.

So Postgres is the record and Redis the copy:

* every logout is written to ``revoked_sessions`` as well as to Redis;
* the paths that mint new tokens (refresh, account switch) read the record, so
  an ended session can never be renewed, whatever Redis remembers;
* a background loop rewrites the recent logouts and log-outs-everywhere into
  Redis, so an access token — checked against Redis alone, because that runs on
  every request — is refused again within one pass of Redis losing the entry.

Lives in ``engine`` rather than ``core.auth``: it needs the database, which the
session layer deliberately has no path to.
"""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

from fastapi import Request
from sqlalchemy import ColumnElement, and_, delete, not_, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import logout_denylist, revoke_current_session, session_revocation
from core.database import RevokedSessionTable, SessionLocal, UserSessionTable, UserTable
from core.logging import get_logger
from core.settings import settings

logger = get_logger(__name__)

#: How long an access token can outlive a logout that Redis forgot.
SYNC_INTERVAL_SECONDS = 60
#: Rows copied per pass, newest first — a bound on the query, far above the
#: logouts one access-token lifetime sees.
_SYNC_MAX_ROWS = 10_000


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def usable_session(now: datetime) -> ColumnElement[bool]:
    """Rows of ``user_sessions`` whose tokens can still be valid.

    A session is renewed within the idle lifetime of its last use and the
    absolute one of its sign-in. An access token minted just before that end
    works for its own lifetime past it.
    """
    longest = settings.jwt.refresh_absolute_ttl_seconds + settings.jwt.access_ttl_seconds
    return and_(
        UserSessionTable.last_seen_at > now - timedelta(seconds=settings.jwt.refresh_idle_ttl_seconds),
        UserSessionTable.created_at > now - timedelta(seconds=longest),
    )


async def record_logout(db: AsyncSession, sid: str) -> None:
    """Write one ended session to the durable record, and take it off the user's list of devices.

    A database error is logged and swallowed: the cookies are already cleared
    and Redis already refuses the session, and a logout must never fail in the
    user's face. Logging the same session out twice keeps the first instant.
    """
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    try:
        # A savepoint: a failure here must not roll back, and so expire, what the
        # caller has loaded. A sign-in goes on after ending the session it replaces.
        async with db.begin_nested():
            await db.execute(
                insert(RevokedSessionTable)
                .values(sid=sid, revoked_at=_now())
                .on_conflict_do_nothing(index_elements=["sid"])
            )
            await db.execute(delete(UserSessionTable).where(UserSessionTable.sid == sid))
        await db.commit()
    except SQLAlchemyError as exc:
        logger.error(
            "logout_record_failed",
            "Could not record a logout in the database; only Redis holds it",
            error_type=type(exc).__name__,
        )


async def revoke_session(db: AsyncSession, sid: str) -> None:
    """End one session by id: refused at once (Redis) and for good (Postgres)."""
    await logout_denylist.revoke(sid, settings.jwt.refresh_absolute_ttl_seconds)
    await record_logout(db, sid)


async def end_request_session(db: AsyncSession, request: Request) -> tuple[str, str | None] | None:
    """End the session the request's own tokens belong to.

    Returns what ``revoke_current_session`` does: ``(sid, user_id)``, or
    ``None`` when the request carried no verifiable token.
    """
    revoked = await revoke_current_session(request)
    if revoked:
        await record_logout(db, revoked[0])
    return revoked


async def is_session_revoked(db: AsyncSession, sid: str) -> bool:
    """Whether the durable record says this session was logged out.

    For the paths that mint new tokens. Database errors propagate: a session
    that cannot be checked must not be renewed.
    """
    return await db.get(RevokedSessionTable, sid) is not None


async def sync_revocations() -> int:
    """Copy recent revocations into Redis and drop expired rows. Returns the rows copied.

    Only one access-token lifetime back: older access tokens have expired, and
    the refresh path reads the record itself.
    """
    now = _now()
    refresh_lifetime = timedelta(seconds=settings.jwt.refresh_absolute_ttl_seconds)
    leeway = timedelta(seconds=settings.jwt.leeway_seconds)
    since = now - timedelta(seconds=settings.jwt.access_ttl_seconds) - leeway
    async with SessionLocal() as db:
        sids = (
            await db.execute(
                select(RevokedSessionTable.sid)
                .where(RevokedSessionTable.revoked_at > since)
                .order_by(RevokedSessionTable.revoked_at.desc())
                .limit(_SYNC_MAX_ROWS)
            )
        ).scalars().all()
        users = (
            await db.execute(
                select(UserTable.id, UserTable.sessions_revoked_at)
                .where(UserTable.sessions_revoked_at > since)
                .order_by(UserTable.sessions_revoked_at.desc())
                .limit(_SYNC_MAX_ROWS)
            )
        ).all()
        # Past the longest refresh lifetime every token of the session has expired.
        await db.execute(
            delete(RevokedSessionTable).where(RevokedSessionTable.revoked_at < now - refresh_lifetime - leeway)
        )
        # Unused for too long, or past the longest a sign-in lasts: signed out by itself.
        await db.execute(delete(UserSessionTable).where(not_(usable_session(now - leeway))))
        await db.commit()
    ttl = settings.jwt.refresh_absolute_ttl_seconds
    await logout_denylist.restore(sids, ttl)
    await session_revocation.restore({user_id: at.replace(tzinfo=UTC) for user_id, at in users}, ttl)
    return len(sids) + len(users)


async def run_revocation_sync(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan): :func:`sync_revocations` at boot, then every pass.

    A failed pass is logged and retried on the next one; the loop never dies.
    """
    while not stop_event.is_set():
        try:
            await sync_revocations()
        except (SQLAlchemyError, OSError) as exc:
            logger.warning("revocation_sync_failed", "Could not copy recent logouts into Redis; retrying",
                           error_type=type(exc).__name__)
        except Exception:
            # A loop that dies here would bring the forgotten-logout gap back silently.
            logger.error("revocation_sync_unexpected_error", "Unexpected error copying logouts into Redis", exc_info=True)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=SYNC_INTERVAL_SECONDS)
        except asyncio.TimeoutError:
            pass


__all__ = [
    "SYNC_INTERVAL_SECONDS",
    "end_request_session",
    "is_session_revoked",
    "record_logout",
    "revoke_session",
    "run_revocation_sync",
    "sync_revocations",
    "usable_session",
]
