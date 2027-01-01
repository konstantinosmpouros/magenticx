"""The phones a person is told on, and their choices in Settings → Notifications.

A phone's address belongs to its signed-in session (``push_devices``), so there
is nothing to clean up here: signing out takes it along.
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext
from core.database import PushDeviceTable, RevokedSessionTable, UserPreferencesTable, UserSessionTable
from core.settings import settings
from engine.account.session_revocations import usable_session
from schema import NotificationSettingsIn, NotificationSettingsOut, PhoneOut, PushAddressIn


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def _session_row(db: AsyncSession, ctx: AuthContext) -> str | None:
    return await db.scalar(
        select(UserSessionTable.id).where(UserSessionTable.sid == ctx.id, UserSessionTable.user_id == ctx.user_id)
    )


async def keep_address(db: AsyncSession, ctx: AuthContext, address: PushAddressIn) -> bool:
    """Tie this phone's address to its session, taking it from whoever used the phone before.

    ``False`` when the session has no row to hang it on. Not committed: the route commits.
    """
    session_id = await _session_row(db, ctx)
    if session_id is None:
        return False
    await db.execute(
        delete(PushDeviceTable).where(PushDeviceTable.token == address.token, PushDeviceTable.session_id != session_id)
    )
    insert = sqlite_insert if db.get_bind().dialect.name == "sqlite" else postgres_insert
    values = {"token": address.token, "language": address.language, "withdraws": address.withdraws,
              "updated_at": _now()}
    await db.execute(
        insert(PushDeviceTable)
        .values(session_id=session_id, user_id=ctx.user_id, **values)
        .on_conflict_do_update(index_elements=["session_id"], set_=values)
    )
    return True


async def forget_address(db: AsyncSession, ctx: AuthContext) -> None:
    """Stop telling this phone. Not committed: the route commits."""
    session_id = await _session_row(db, ctx)
    if session_id is not None:
        await db.execute(delete(PushDeviceTable).where(PushDeviceTable.session_id == session_id))


async def load_settings(db: AsyncSession, user_id: str) -> NotificationSettingsOut:
    """The choices, and the phones that get the notifications."""
    chosen = (
        await db.execute(
            select(
                UserPreferencesTable.notify_answers,
                UserPreferencesTable.notify_questions,
                UserPreferencesTable.notify_schedules,
                UserPreferencesTable.notify_workflows,
                UserPreferencesTable.notify_agents,
            ).where(UserPreferencesTable.user_id == user_id)
        )
    ).first()
    answers, questions, schedules, workflows, agents = chosen or (True, True, True, True, True)
    phones = await db.execute(
        select(UserSessionTable.device, UserSessionTable.system)
        .join(PushDeviceTable, PushDeviceTable.session_id == UserSessionTable.id)
        .outerjoin(RevokedSessionTable, RevokedSessionTable.sid == UserSessionTable.sid)
        .where(PushDeviceTable.user_id == user_id, usable_session(_now()), RevokedSessionTable.sid.is_(None))
        .order_by(UserSessionTable.last_seen_at.desc())
    )
    return NotificationSettingsOut(
        available=settings.push.enabled,
        answers=answers,
        questions=questions,
        schedules=schedules,
        workflows=workflows,
        agents=agents,
        phones=[PhoneOut(device=device, system=system) for device, system in phones],
    )


async def save_settings(db: AsyncSession, user_id: str, changes: NotificationSettingsIn) -> None:
    """Stage what was given, every other preference at its default when none was ever saved."""
    values = {f"notify_{name}": value for name, value in changes.model_dump(exclude_none=True).items()}
    row = await db.scalar(select(UserPreferencesTable).where(UserPreferencesTable.user_id == user_id))
    if row is None:
        db.add(UserPreferencesTable(user_id=user_id, **values))
    else:
        for name, value in values.items():
            setattr(row, name, value)
