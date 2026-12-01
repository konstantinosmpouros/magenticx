"""Fresh sign-in ("step-up") before managing secrets (plan 46 Part A, layer 7).

Adding, replacing or removing a stored secret — and seeing its hint, dates and
use counts — needs a **fresh Microsoft sign-in** in the last 10 minutes. A
stolen session cookie or an XSS script can use the app as the user, but cannot
complete a Microsoft credential prompt, so it cannot change secrets silently.

The fresh sign-in is plan 32's re-authentication (``GET /v1/auth/oidc/login?
reauth=true``, ``prompt=login``, the callback accepts only the same account)
with ``purpose=secrets``. Its callback mints a new session as usual and then
grants **that session** a window: a Redis marker keyed by a hash of the session
id, with a TTL. It is never a cookie flag or a token claim the browser could
set or replay elsewhere — another session, even the same user's in another
browser, has no window; a logged-out session is refused before this is read.

Redis down: no window (fail closed) — secret routes answer ``403
step_up_required`` and the user can retry once Redis is back. The per-user cap
on starting a fresh sign-in fails open like every other rate limit.

A holder with a lazily opened client, so tests point it at their in-process
Redis (``tests/dialogue_bridge/conftest.py`` ``_REDIS_HOLDERS``).
"""
from __future__ import annotations

import asyncio
import hashlib
import time

from fastapi import Depends, HTTPException, status
from redis import asyncio as aioredis
from redis.exceptions import RedisError

from core.auth.session import AuthContext, require_session
from core.cache import create_redis_client
from core.logging import get_logger, hash_identifier
from core.settings import settings

logger = get_logger(__name__)

#: The re-authentication purpose that opens the window (``?purpose=secrets``).
SECRETS_PURPOSE = "secrets"
STEP_UP_REQUIRED = {
    "code": "step_up_required",
    "message": "Please sign in again to manage your keys.",
}


class StepUpUnavailableError(Exception):
    """The window could not be recorded (Redis unreachable)."""


def _session_digest(session_id: str) -> str:
    """The key part for a session: its hash, so Redis holds no raw session id."""
    return hashlib.sha256(session_id.encode("utf-8")).hexdigest()


class StepUpStore:
    """The ``stepup:secrets:<sha256(sid)>`` windows and the per-user start counters."""

    _WINDOW_PREFIX = "stepup:secrets:"
    _STARTS_PREFIX = "stepup:starts:"

    def __init__(self) -> None:
        self._client: aioredis.Redis | None = None
        self._lock = asyncio.Lock()

    async def _get_client(self) -> aioredis.Redis:
        if self._client is not None:
            return self._client
        async with self._lock:
            if self._client is None:
                self._client = create_redis_client()
        return self._client

    async def grant(self, session_id: str) -> None:
        """Open (or restart) the session's window for ``USER_SECRETS_STEP_UP_WINDOW_SECONDS``."""
        if not session_id:
            raise StepUpUnavailableError("A window needs a session.")
        try:
            client = await self._get_client()
            await client.set(
                f"{self._WINDOW_PREFIX}{_session_digest(session_id)}", "1",
                ex=settings.user_secrets.step_up_window_seconds,
            )
        except RedisError as exc:
            raise StepUpUnavailableError("The window could not be recorded.") from exc

    async def has(self, session_id: str) -> bool:
        """Whether the session is inside its window. Fails closed on a Redis error."""
        if not session_id:
            return False
        try:
            client = await self._get_client()
            return bool(await client.exists(f"{self._WINDOW_PREFIX}{_session_digest(session_id)}"))
        except RedisError:
            logger.warning("step_up_window_unavailable", "Could not read a secrets window; treating it as closed")
            return False

    async def allow_start(self, user_id: str) -> bool:
        """Count one fresh sign-in started for secrets; False past the hourly cap.

        Fails open (like every rate limit here): the start only sends the
        browser to Microsoft, which is the real gate.
        """
        hour = int(time.time() // 3600)
        key = f"{self._STARTS_PREFIX}{hashlib.sha256(user_id.encode('utf-8')).hexdigest()[:24]}:{hour}"
        try:
            client = await self._get_client()
            pipe = client.pipeline(transaction=False)
            pipe.incr(key)
            pipe.expire(key, 3700)
            count, _ = await pipe.execute()
        except RedisError:
            logger.warning("step_up_start_limit_unavailable", "Could not count a fresh sign-in start; allowing it")
            return True
        return int(count) <= settings.user_secrets.step_up_starts_per_hour


step_up_store = StepUpStore()


async def grant_secrets_window(session_id: str) -> None:
    """Give a session that just signed in again its secret-management window."""
    await step_up_store.grant(session_id)
    logger.info("step_up_granted", "A fresh sign-in opened the secrets window",
                session_ref=hash_identifier(session_id))


async def has_secrets_window(session_id: str) -> bool:
    """Whether hints, dates and secret changes are allowed for this session now."""
    return await step_up_store.has(session_id)


async def require_secrets_window(ctx: AuthContext = Depends(require_session)) -> AuthContext:
    """FastAPI dependency for every secret write and hint read: 403 without the window.

    The body is ``{"detail": {"code": "step_up_required", ...}}``; the UI reads
    the code and starts the fresh sign-in (``useStepUp``).
    """
    if not await has_secrets_window(ctx.id):
        logger.info("step_up_required", "A secret action needs a fresh sign-in",
                    user_ref=hash_identifier(ctx.user_id))
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=dict(STEP_UP_REQUIRED))
    return ctx


__all__ = [
    "SECRETS_PURPOSE",
    "STEP_UP_REQUIRED",
    "StepUpStore",
    "StepUpUnavailableError",
    "grant_secrets_window",
    "has_secrets_window",
    "require_secrets_window",
    "step_up_store",
]
