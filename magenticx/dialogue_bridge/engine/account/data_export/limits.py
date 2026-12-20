"""What protects the service from exports: the durable cooldown, the slots and the pace.

* a durable **cooldown** on ``users.last_export_at``, claimed atomically when
  the download starts and handed back if it fails;
* at most ``EXPORT_MAX_CONCURRENT`` exports at once, one per user (process-local leases);
* a byte-rate cap per export (:func:`_pace`).

Also the export status and the token issue, which check the cooldown first.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from fastapi import HTTPException, status
from sqlalchemy import select, update

from core.database import (
    SessionLocal,
    UserTable,
)
from core.logging import get_logger
from core.settings import settings
from engine.account.data_export.formats import _json_default
from engine.account.data_export.tokens import mint_export_token

logger = get_logger(__name__)


def _utcnow() -> datetime:
    """Naive UTC, matching the ``timestamp without time zone`` columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _available_at(last_export_at: Optional[datetime]) -> Optional[datetime]:
    if last_export_at is None:
        return None
    ready = last_export_at + timedelta(minutes=settings.export.cooldown_minutes)
    return ready if ready > _utcnow() else None


@dataclass(frozen=True)
class ExportClaim:
    """The cooldown slot a running export took, and what to put back on failure."""

    user_id: str
    claimed_at: datetime
    previous: Optional[datetime]


async def claim_export(user_id: str) -> Optional[ExportClaim]:
    """Take the user's cooldown slot atomically, or ``None`` if it is not free.

    Optimistic: the UPDATE only lands if ``last_export_at`` still holds the value
    just read, so two downloads racing for the same slot cannot both win — and
    neither needs a lock held across the check.
    """
    now = _utcnow()
    async with SessionLocal() as session:
        previous = (await session.execute(
            select(UserTable.last_export_at).where(UserTable.id == user_id)
        )).scalar_one_or_none()
        if _available_at(previous) is not None:
            return None
        unchanged = UserTable.last_export_at.is_(None) if previous is None else UserTable.last_export_at == previous
        result = await session.execute(
            update(UserTable)
            .where(UserTable.id == user_id, unchanged)
            # Keep updated_at: starting an export is not a profile change.
            .values(last_export_at=now, updated_at=UserTable.updated_at)
        )
        await session.commit()
    return ExportClaim(user_id, now, previous) if result.rowcount == 1 else None


async def release_claim(claim: ExportClaim) -> None:
    """Give the cooldown slot back after an export that did not finish."""
    async with SessionLocal() as session:
        await session.execute(
            update(UserTable)
            .where(UserTable.id == claim.user_id, UserTable.last_export_at == claim.claimed_at)
            .values(last_export_at=claim.previous, updated_at=UserTable.updated_at)
        )
        await session.commit()


class _ExportSlots:
    """At most ``EXPORT_MAX_CONCURRENT`` exports at once, one per user.

    Leases rather than a semaphore, renewed while data flows (:meth:`touch`): a
    lease whose stream never started — the client left before the first byte,
    so no ``finally`` ran — or stopped moving expires a stall timeout later,
    instead of leaking a slot for as long as an export may legitimately run.
    Process-local, which matches the bridge's single worker and replica.
    """

    def __init__(self) -> None:
        self._leases: dict[str, float] = {}

    def try_acquire(self, user_id: str) -> bool:
        now = time.monotonic()
        horizon = settings.export.stall_seconds + 60
        self._leases = {uid: t for uid, t in self._leases.items() if now - t < horizon}
        if user_id in self._leases or len(self._leases) >= settings.export.max_concurrent:
            return False
        self._leases[user_id] = now
        return True

    def touch(self, user_id: str) -> None:
        """Renew a running export's lease — it is still moving."""
        if user_id in self._leases:
            self._leases[user_id] = time.monotonic()

    def release(self, user_id: str) -> None:
        self._leases.pop(user_id, None)


SLOTS = _ExportSlots()

async def export_status(user_id: str) -> dict[str, Any]:
    """Whether exports are on, and when this user may start the next one."""
    async with SessionLocal() as session:
        last = (await session.execute(
            select(UserTable.last_export_at).where(UserTable.id == user_id)
        )).scalar_one_or_none()
    ready = _available_at(last)
    return {
        "enabled": settings.export.enabled,
        "availableAt": _json_default(ready) if ready else None,
        "cooldownMinutes": settings.export.cooldown_minutes,
    }


def _retry_after_seconds(ready: Optional[datetime]) -> int:
    if ready is None:
        return 60
    return max(1, int((ready - _utcnow()).total_seconds()) + 1)


def _require_enabled() -> None:
    if not settings.export.enabled:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                            detail="Data export is turned off right now.")

async def issue_export_token(user_id: str, include_attachments: bool) -> dict[str, Any]:
    """Mint a download token — after checking the user could start an export now,
    so the browser is only sent to the download when it will succeed."""
    _require_enabled()
    async with SessionLocal() as session:
        last = (await session.execute(
            select(UserTable.last_export_at).where(UserTable.id == user_id)
        )).scalar_one_or_none()
    ready = _available_at(last)
    if ready is not None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="You exported your data recently. Please try again later.",
            headers={"Retry-After": str(_retry_after_seconds(ready))},
        )
    logger.info("export_token_issued", "Issued a data export download token",
                user_id=user_id, include_attachments=include_attachments)
    return {
        "token": mint_export_token(user_id, include_attachments),
        "expiresInSeconds": settings.export.token_ttl_seconds,
    }

async def _pace(bytes_out: int, started: float) -> None:
    """Hold one export to ``EXPORT_MAX_BYTES_PER_SECOND`` on average.

    Waits only when the export is ahead of the cap — a slow client is already
    slower, and backpressure has throttled it.
    """
    owed = bytes_out / settings.export.max_bytes_per_second - (time.monotonic() - started)
    if owed > 0:
        await asyncio.sleep(owed)

