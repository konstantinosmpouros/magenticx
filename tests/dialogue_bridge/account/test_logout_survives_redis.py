"""A logout holds even when Redis forgets it.

Redis has no persistence and evicts keys when its memory is full, so a logout
kept only there could vanish — and a copy of the cookies taken before the logout
would work again, silently. These replay exactly that copy.
"""
from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.exc import OperationalError

import engine.account.session_revocations as revocations
from core.auth.session import logout_denylist, session_revocation
from core.auth.tokens import REFRESH_TYPE, verify
from core.database import RevokedSessionTable, UserTable
from core.settings import settings


@pytest.fixture(autouse=True)
def _same_database(monkeypatch, session_factory):
    """The loop opens its own sessions; point it at the test's database."""
    monkeypatch.setattr(revocations, "SessionLocal", session_factory)


async def _redis_forgets() -> None:
    await (await logout_denylist._get_client()).flushall()


def _steal(client) -> dict[str, str]:
    return {cookie.name: cookie.value for cookie in client.cookies.jar}


def _replay(client, stolen: dict[str, str]) -> None:
    client.cookies.clear()
    for name, value in stolen.items():
        client.cookies.set(name, value)


async def _logged_out_copy(client, sso_login) -> dict[str, str]:
    await sso_login("alice")
    stolen = _steal(client)
    assert (await client.post("/v1/auth/logout")).status_code == 204
    return stolen


async def test_a_logged_out_session_cannot_be_refreshed_after_redis_forgets(client, sso_login):
    stolen = await _logged_out_copy(client, sso_login)
    await _redis_forgets()
    _replay(client, stolen)

    assert (await client.post("/v1/auth/session/refresh")).status_code == 401


async def test_the_sync_makes_the_access_token_refused_again(client, sso_login):
    stolen = await _logged_out_copy(client, sso_login)
    await _redis_forgets()
    _replay(client, stolen)
    # The gap one pass closes: this check reads Redis alone.
    assert (await client.get("/v1/auth/session")).status_code == 200

    await revocations.sync_revocations()

    assert (await client.get("/v1/auth/session")).status_code == 401


async def test_the_sync_restores_log_out_of_all_devices(client, sso_login, session_factory):
    await sso_login("alice")
    stolen = _steal(client)
    async with session_factory() as db:
        user = (await db.execute(select(UserTable).where(UserTable.username == "alice"))).scalar_one()
        user.sessions_revoked_at = datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=5)
        await db.commit()
    await _redis_forgets()
    _replay(client, stolen)
    assert (await client.get("/v1/auth/session")).status_code == 200

    await revocations.sync_revocations()

    assert (await client.get("/v1/auth/session")).status_code == 401


async def test_the_sync_never_moves_a_newer_watermark_back():
    # A revoke-all landing while the loop reads Postgres writes the newer one.
    now = datetime.now(UTC)
    await session_revocation.revoke_all("u1", now)

    await session_revocation.restore({"u1": now - timedelta(hours=1)}, 60)

    assert await session_revocation.revoked_at("u1") == int(now.timestamp())


@pytest.mark.parametrize("ended_by", ["logout", "all_devices"])
async def test_a_revoked_parked_session_cannot_be_switched_back_into(
    client, sso_login, session_factory, monkeypatch, ended_by
):
    monkeypatch.setattr(settings.session, "multi_account_enabled", True)
    await sso_login("alice")
    alice = (await client.get("/v1/auth/session")).json()["user_id"]
    sid = (await verify(client.cookies.get(settings.session.refresh_cookie_name), REFRESH_TYPE))["sid"]
    await sso_login("bob", park=True)
    # Only the durable record knows: Redis lost its half.
    async with session_factory() as db:
        if ended_by == "logout":
            await revocations.record_logout(db, sid)
        else:
            (await db.get(UserTable, alice)).sessions_revoked_at = (
                datetime.now(UTC).replace(tzinfo=None) + timedelta(seconds=5)
            )
            await db.commit()

    response = await client.post("/v1/auth/accounts/switch", json={"user_id": alice})

    assert response.status_code == 401


async def test_logging_out_twice_keeps_one_record(session_factory):
    async with session_factory() as db:
        await revocations.record_logout(db, "s1")
        await revocations.record_logout(db, "s1")
        assert len((await db.execute(select(RevokedSessionTable))).scalars().all()) == 1


async def test_only_records_whose_tokens_all_expired_are_pruned(session_factory):
    now = datetime.now(UTC).replace(tzinfo=None)
    lifetime = timedelta(seconds=settings.jwt.refresh_absolute_ttl_seconds)
    async with session_factory() as db:
        db.add_all([
            RevokedSessionTable(sid="live", revoked_at=now - lifetime + timedelta(hours=1)),
            RevokedSessionTable(sid="expired", revoked_at=now - lifetime - timedelta(hours=1)),
        ])
        await db.commit()

    await revocations.sync_revocations()

    async with session_factory() as db:
        assert (await db.execute(select(RevokedSessionTable.sid))).scalars().all() == ["live"]


async def test_a_logout_succeeds_when_the_database_is_down(client, sso_login, monkeypatch):
    await sso_login("alice")
    stolen = _steal(client)

    def broken(_table):
        raise OperationalError("insert", {}, Exception("down"))

    monkeypatch.setattr(revocations, "sqlite_insert", broken)

    assert (await client.post("/v1/auth/logout")).status_code == 204
    _replay(client, stolen)
    assert (await client.get("/v1/auth/session")).status_code == 401


async def test_the_loop_survives_a_failed_pass(monkeypatch):
    passes = 0
    stop = asyncio.Event()

    async def flaky():
        nonlocal passes
        passes += 1
        if passes == 1:
            raise OperationalError("select", {}, Exception("down"))
        stop.set()

    monkeypatch.setattr(revocations, "sync_revocations", flaky)
    monkeypatch.setattr(revocations, "SYNC_INTERVAL_SECONDS", 0.01)

    await asyncio.wait_for(revocations.run_revocation_sync(stop), timeout=5)

    assert passes == 2
