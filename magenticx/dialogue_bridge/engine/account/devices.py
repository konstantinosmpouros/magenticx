"""Where an account is signed in: Settings → Security → Your devices.

Sessions are stateless JWTs, so nothing else knows which ones a person holds.
Each sign-in writes one ``user_sessions`` row, every renewal moves its
``last_seen_at``, and a logout deletes it (``session_revocations``). The table is
a list to look at, never an authority: a request is accepted or refused by the
token, the denylist and ``revoked_sessions`` alone, and a failure to write here
never stops a sign-in.

An account holds at most ``settings.session.max_devices`` of them. A sign-in past
that signs out the device unused the longest (``end_surplus_devices``), so the
table cannot be filled and the list always shows every live session.

Only what the list shows is kept: the browser's and the system's name, or the
phone's model. Never the User-Agent itself, never an address.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import Request
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext, access_token_from_cookie
from core.database import RevokedSessionTable, UserSessionTable, gen_uuid
from core.logging import get_logger
from core.settings import settings
from engine.account.session_revocations import revoke_session, usable_session
from schema import DeviceOut, DevicesResponse

logger = get_logger(__name__)

DeviceKind = Literal["web", "app"]

#: A device seen again within this is not written again: opening the app twice is one visit.
_SEEN_EVERY = timedelta(minutes=5)
_NAME_LENGTH = 64

#: What the mobile app sends: ``magenticX/1.0.0 (Android 16; Pixel 8)``.
_APP_AGENT = re.compile(r"^magenticX/[\w.+-]{1,32} \(([^;()]*)(?:;([^()]*))?")
#: First match wins: every Chromium browser also says "Chrome", and Chrome says "Safari".
_BROWSERS = (
    (re.compile(r"\bEdg(?:A|iOS)?/"), "Edge"),
    (re.compile(r"\b(?:OPR|OPiOS|OPT)/"), "Opera"),
    (re.compile(r"\bSamsungBrowser/"), "Samsung Internet"),
    (re.compile(r"\b(?:Firefox|FxiOS)/"), "Firefox"),
    (re.compile(r"\b(?:Chrome|CriOS)/"), "Chrome"),
    (re.compile(r"\bVersion/[\d.]+.*\bSafari/"), "Safari"),
)
_SYSTEMS = (
    (re.compile(r"\biPhone\b"), "iPhone"),
    (re.compile(r"\biPad\b"), "iPad"),
    (re.compile(r"\bAndroid\b"), "Android"),
    (re.compile(r"\bWindows\b"), "Windows"),
    (re.compile(r"\bCrOS\b"), "ChromeOS"),
    (re.compile(r"\bMacintosh\b"), "macOS"),
    (re.compile(r"\bLinux\b"), "Linux"),
)


@dataclass(frozen=True, slots=True)
class Device:
    """What a request says about where it comes from. Shown to its own user, trusted for nothing."""

    kind: DeviceKind
    device: str | None = None
    system: str | None = None
    browser: str | None = None


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def _name(raw: str | None) -> str | None:
    """A name as one short printable line, or ``None``."""
    printable = "".join(ch if ch.isprintable() else " " for ch in raw or "")
    return " ".join(printable.split())[:_NAME_LENGTH].strip() or None


def _first(rules: tuple[tuple[re.Pattern[str], str], ...], agent: str) -> str | None:
    return next((name for pattern, name in rules if pattern.search(agent)), None)


def device_of(request: Request, kind: DeviceKind | None = None) -> Device:
    """The device a request comes from. Without ``kind``: the web holds a cookie, the app does not."""
    agent = request.headers.get("user-agent", "")[:512]
    if kind is None:
        kind = "web" if access_token_from_cookie(request) else "app"
    if kind == "web":
        return Device(kind, system=_first(_SYSTEMS, agent), browser=_first(_BROWSERS, agent))
    said = _APP_AGENT.match(agent)
    return Device(kind, system=_name(said[1]), device=_name(said[2])) if said else Device(kind)


async def remember_device(
    db: AsyncSession, *, user_id: str, sid: str, device: Device, login_at: int | None = None
) -> None:
    """Note that this session is in use, now, on this device.

    One row per session. A session that began before the table existed gets its
    row the first time it is seen, dated by its token's ``login_at``. A name the request does not carry leaves the
    one already known. Errors are logged and swallowed.
    """
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    now = _now()
    began = datetime.fromtimestamp(login_at, tz=UTC).replace(tzinfo=None) if login_at else now
    names = {"device": device.device, "system": device.system, "browser": device.browser}
    row = insert(UserSessionTable).values(
        id=gen_uuid(), sid=sid, user_id=user_id, kind=device.kind, **names, created_at=began, last_seen_at=now
    )
    row = row.on_conflict_do_update(
        index_elements=["sid"],
        set_={"last_seen_at": now, **{name: value for name, value in names.items() if value}},
        where=UserSessionTable.last_seen_at < now - _SEEN_EVERY,
    )
    try:
        # A savepoint: a failure here must not spoil the caller's own transaction.
        async with db.begin_nested():
            await db.execute(row)
        await db.commit()
    except SQLAlchemyError as exc:
        logger.error("device_record_failed", "Could not note the device of a session",
                     error_type=type(exc).__name__)


async def list_devices(db: AsyncSession, ctx: AuthContext) -> DevicesResponse:
    """The sessions that can still be used: this one first, then the most recently active."""
    rows = (
        await db.execute(
            select(UserSessionTable)
            .outerjoin(RevokedSessionTable, RevokedSessionTable.sid == UserSessionTable.sid)
            .where(
                UserSessionTable.user_id == ctx.user_id,
                usable_session(_now()),
                RevokedSessionTable.sid.is_(None),
            )
            .order_by((UserSessionTable.sid == ctx.id).desc(), UserSessionTable.last_seen_at.desc())
        )
    ).scalars()
    return DevicesResponse(
        sessions=[
            DeviceOut(
                id=row.id, kind=row.kind, device=row.device, system=row.system, browser=row.browser,
                current=row.sid == ctx.id, created_at=row.created_at, last_seen_at=row.last_seen_at,
            )
            for row in rows
        ]
    )


async def end_surplus_devices(db: AsyncSession, *, user_id: str, keep: str) -> int:
    """Sign out the devices past the account's limit, the longest unused first. Returns how many.

    Called after a sign-in, once its row is written; ``keep`` is that new
    session. They are ended for real, not only taken off the list. Two sign-ins
    at the same moment need no lock: whichever looks last sees both rows. Errors
    are logged and swallowed, and the next sign-in tidies up.
    """
    try:
        surplus = (
            await db.execute(
                select(UserSessionTable.sid)
                .outerjoin(RevokedSessionTable, RevokedSessionTable.sid == UserSessionTable.sid)
                .where(
                    UserSessionTable.user_id == user_id,
                    UserSessionTable.sid != keep,
                    usable_session(_now()),
                    RevokedSessionTable.sid.is_(None),
                )
                .order_by(UserSessionTable.last_seen_at.desc(), UserSessionTable.created_at.desc())
                .offset(settings.session.max_devices - 1)
            )
        ).scalars().all()
    except SQLAlchemyError as exc:
        logger.error("device_limit_check_failed", "Could not check how many devices an account holds",
                     error_type=type(exc).__name__)
        return 0
    for sid in surplus:
        await revoke_session(db, sid)
    if surplus:
        logger.info("devices_over_limit_signed_out", "Signed out the longest unused devices of an account",
                    count=len(surplus), limit=settings.session.max_devices)
    return len(surplus)


async def end_device(db: AsyncSession, ctx: AuthContext, device_id: str) -> Literal["ended", "missing", "current"]:
    """Sign one other device of this account out: refused at once, and never renewed again."""
    sid = await db.scalar(
        select(UserSessionTable.sid).where(
            UserSessionTable.id == device_id, UserSessionTable.user_id == ctx.user_id
        )
    )
    if sid is None:
        return "missing"
    if sid == ctx.id:
        return "current"
    await revoke_session(db, sid)
    return "ended"


__all__ = ["Device", "device_of", "end_device", "end_surplus_devices", "list_devices", "remember_device"]
