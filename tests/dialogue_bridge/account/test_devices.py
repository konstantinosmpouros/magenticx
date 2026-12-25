"""Settings → Security → Your devices: what is listed, for whom, and signing one out.

What must hold: a person sees only their own sessions, the session id never
leaves the server, and a device signed out here is out for good.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, text, update
from starlette.requests import Request

import core.auth.parked as parked_module
import engine.account.session_revocations as revocations
from core.auth.session import CSRF_HEADER_NAME, logout_denylist, require_csrf_protection
from core.auth.parked import ParkedSessionUnavailable
from core.auth.tokens import REFRESH_TYPE, verify
from core.database import RevokedSessionTable, UserSessionTable
from core.settings import settings
from engine.account.devices import Device, device_of
from router.account import auth as auth_router

CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
SAFARI_PHONE = (
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
    "Version/18.5 Mobile/15E148 Safari/604.1"
)


def _request(agent: str) -> Request:
    return Request({"type": "http", "method": "GET", "path": "/", "headers": [(b"user-agent", agent.encode("latin-1"))]})


def _jar(client) -> dict[str, str]:
    return {cookie.name: cookie.value for cookie in client.cookies.jar}


def _use(client, jar: dict[str, str]) -> None:
    client.cookies.clear()
    for name, value in jar.items():
        client.cookies.set(name, value)


async def _sid(client) -> str:
    return (await verify(client.cookies.get(settings.session.refresh_cookie_name), REFRESH_TYPE))["sid"]


async def _sign_in(client, sso_login, agent: str, username: str = "alice") -> dict[str, str]:
    """A browser of its own: signing in on it leaves the others signed in."""
    client.cookies.clear()
    client.headers["user-agent"] = agent
    await sso_login(username)
    return _jar(client)


async def _devices(client) -> list[dict]:
    response = await client.get("/v1/auth/sessions")
    assert response.status_code == 200, response.text
    return response.json()["sessions"]


# --- reading a device's name ------------------------------------------------
@pytest.mark.parametrize(
    ("agent", "expected"),
    [
        (CHROME, Device("web", system="Windows", browser="Chrome")),
        (f"{CHROME} Edg/142.0.0.0", Device("web", system="Windows", browser="Edge")),
        (SAFARI_PHONE, Device("web", system="iPhone", browser="Safari")),
        ("Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
         Device("web", system="Linux", browser="Firefox")),
        ("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 "
         "Chrome/130.0.0.0 Mobile Safari/537.36", Device("web", system="Android", browser="Samsung Internet")),
        ("curl/8.9", Device("web")),
        ("", Device("web")),
    ],
)
def test_a_browser_is_named(agent, expected):
    assert device_of(_request(agent), "web") == expected


@pytest.mark.parametrize(
    ("agent", "expected"),
    [
        ("magenticX/1.0.0 (Android 16; Pixel 8)", Device("app", system="Android 16", device="Pixel 8")),
        ("magenticX/1.0.0 (iOS 19)", Device("app", system="iOS 19")),
        (f"magenticX/1.0.0 (Android 16; {'x' * 300})", Device("app", system="Android 16", device="x" * 64)),
        ("magenticX/1.0.0 (Android\t16;  a\x7fb )", Device("app", system="Android 16", device="a b")),
        ("okhttp/4.12.0", Device("app")),
    ],
)
def test_the_app_names_its_phone_and_nothing_more_is_kept(agent, expected):
    assert device_of(_request(agent), "app") == expected


# --- the list ---------------------------------------------------------------
async def test_each_sign_in_is_listed_with_this_one_first(client, sso_login):
    first = await _sign_in(client, sso_login, CHROME)
    await _sign_in(client, sso_login, SAFARI_PHONE)

    phone, computer = await _devices(client)
    assert (phone["current"], phone["system"], phone["browser"]) == (True, "iPhone", "Safari")
    assert (computer["current"], computer["system"], computer["browser"]) == (False, "Windows", "Chrome")

    _use(client, first)
    assert [d["current"] for d in await _devices(client)] == [True, False]


async def test_the_session_id_never_leaves_the_server(client, sso_login):
    await _sign_in(client, sso_login, CHROME)
    response = await client.get("/v1/auth/sessions")
    assert await _sid(client) not in response.text
    assert set(response.json()["sessions"][0]) == {
        "id", "kind", "device", "system", "browser", "current", "createdAt", "lastSeenAt",
    }


async def test_nobody_sees_or_ends_anothers_device(client, sso_login):
    alice = await _sign_in(client, sso_login, CHROME)
    [device] = await _devices(client)
    await _sign_in(client, sso_login, SAFARI_PHONE, "bob")

    assert device["id"] not in [d["id"] for d in await _devices(client)]
    assert (await client.delete(f"/v1/auth/sessions/{device['id']}")).status_code == 404
    _use(client, alice)
    assert (await client.get("/v1/auth/session")).status_code == 200


async def test_a_session_older_than_the_list_appears_when_it_is_seen(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME)
    async with session_factory() as db:
        await db.delete((await db.execute(select(UserSessionTable))).scalar_one())
        await db.commit()

    assert (await client.get("/v1/auth/session")).status_code == 200
    async with session_factory() as db:
        assert (await db.execute(select(UserSessionTable))).scalar_one().browser == "Chrome"


async def test_a_renewal_is_the_same_device_seen_again(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME)
    long_ago = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=2)
    async with session_factory() as db:
        await db.execute(update(UserSessionTable).values(last_seen_at=long_ago, created_at=long_ago))
        await db.commit()

    assert (await client.post("/v1/auth/session/refresh")).status_code == 200

    async with session_factory() as db:
        row = (await db.execute(select(UserSessionTable))).scalar_one()
    assert row.created_at == long_ago and row.last_seen_at > long_ago + timedelta(days=1)


# --- signing out ------------------------------------------------------------
async def test_a_device_signed_out_is_out_at_once_and_for_good(client, sso_login, session_factory):
    lost = await _sign_in(client, sso_login, SAFARI_PHONE)
    mine = await _sign_in(client, sso_login, CHROME)
    other = next(d for d in await _devices(client) if not d["current"])

    assert (await client.delete(f"/v1/auth/sessions/{other['id']}")).status_code == 204
    assert [d["current"] for d in await _devices(client)] == [True]
    assert (await client.delete(f"/v1/auth/sessions/{other['id']}")).status_code == 404

    _use(client, lost)
    assert (await client.get("/v1/auth/session")).status_code == 401
    # Even if Redis forgets, the lost device cannot renew.
    await (await logout_denylist._get_client()).flushall()
    assert (await client.post("/v1/auth/session/refresh")).status_code == 401
    _use(client, mine)
    assert (await client.get("/v1/auth/session")).status_code == 200


async def test_this_device_leaves_through_logout_only(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME)
    [device] = await _devices(client)
    assert (await client.delete(f"/v1/auth/sessions/{device['id']}")).status_code == 409
    assert (await client.post("/v1/auth/logout")).status_code == 204
    async with session_factory() as db:
        assert (await db.execute(select(UserSessionTable))).first() is None


async def test_signing_out_everywhere_empties_the_list(client, sso_login, session_factory):
    await _sign_in(client, sso_login, SAFARI_PHONE)
    await _sign_in(client, sso_login, CHROME)
    assert (await client.post("/v1/auth/sessions/revoke-all")).status_code == 204
    async with session_factory() as db:
        assert (await db.execute(select(UserSessionTable))).first() is None


async def test_a_cross_site_page_cannot_sign_a_device_out(app, client, sso_login):
    app.dependency_overrides.pop(require_csrf_protection, None)
    await _sign_in(client, sso_login, SAFARI_PHONE)
    await _sign_in(client, sso_login, CHROME)
    other = next(d for d in await _devices(client) if not d["current"])
    response = await client.delete(f"/v1/auth/sessions/{other['id']}", headers={CSRF_HEADER_NAME: "x"})
    assert response.status_code == 403


async def test_the_list_and_its_rows_need_a_session(client):
    assert (await client.get("/v1/auth/sessions")).status_code == 401


# --- what is forgotten ------------------------------------------------------
async def test_ended_and_idle_sessions_are_not_listed(client, sso_login, session_factory):
    await _sign_in(client, sso_login, SAFARI_PHONE)
    ended = await _sid(client)
    await _sign_in(client, sso_login, SAFARI_PHONE)
    idle = await _sid(client)
    await _sign_in(client, sso_login, CHROME)
    async with session_factory() as db:
        # A renewal that raced the logout can put the row back.
        db.add(RevokedSessionTable(sid=ended, revoked_at=datetime.now(UTC).replace(tzinfo=None)))
        await db.execute(
            update(UserSessionTable)
            .where(UserSessionTable.sid == idle)
            .values(last_seen_at=datetime(2020, 1, 1))
        )
        await db.commit()
    assert [d["current"] for d in await _devices(client)] == [True]


async def _began_long_ago(session_factory, *sids: str) -> None:
    """In daily use, but signed in longer ago than any sign-in lasts: its cookie is gone."""
    began = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=settings.jwt.refresh_absolute_ttl_seconds, days=1)
    async with session_factory() as db:
        await db.execute(update(UserSessionTable).where(UserSessionTable.sid.in_(sids)).values(created_at=began))
        await db.commit()


async def test_a_sign_in_past_its_longest_life_is_gone_however_recently_used(
    client, sso_login, session_factory, monkeypatch
):
    monkeypatch.setattr(revocations, "SessionLocal", session_factory)
    await _sign_in(client, sso_login, CHROME)
    await _began_long_ago(session_factory, await _sid(client))
    await _sign_in(client, sso_login, CHROME)
    mine = await _sid(client)
    assert [d["current"] for d in await _devices(client)] == [True]
    await revocations.sync_revocations()
    async with session_factory() as db:
        assert (await db.scalars(select(UserSessionTable.sid))).all() == [mine]


async def test_the_last_access_token_of_a_sign_in_still_counts(client, sso_login, session_factory, monkeypatch):
    """Minted just before the 20 days end, it works for hours after them."""
    monkeypatch.setattr(revocations, "SessionLocal", session_factory)
    await _sign_in(client, sso_login, CHROME)
    now = datetime.now(UTC).replace(tzinfo=None)
    began = now - timedelta(seconds=settings.jwt.refresh_absolute_ttl_seconds, hours=1)
    async with session_factory() as db:
        await db.execute(update(UserSessionTable).values(created_at=began, last_seen_at=now - timedelta(hours=2)))
        await db.commit()
    await revocations.sync_revocations()
    assert [d["current"] for d in await _devices(client)] == [True]


async def test_the_loop_forgets_idle_devices(client, sso_login, session_factory, monkeypatch):
    monkeypatch.setattr(revocations, "SessionLocal", session_factory)
    await _sign_in(client, sso_login, CHROME)
    async with session_factory() as db:
        await db.execute(update(UserSessionTable).values(last_seen_at=datetime(2020, 1, 1)))
        await db.commit()
    await revocations.sync_revocations()
    async with session_factory() as db:
        assert (await db.execute(select(UserSessionTable))).first() is None


# --- one session per browser ------------------------------------------------
async def test_signing_in_again_on_the_same_browser_replaces_its_session(client, sso_login, session_factory):
    old = await _sign_in(client, sso_login, CHROME)
    old_sid = await _sid(client)
    await sso_login("alice")
    fresh = _jar(client)
    assert [d["current"] for d in await _devices(client)] == [True]
    _use(client, old)
    assert (await client.get("/v1/auth/session")).status_code == 401
    _use(client, fresh)
    assert (await client.get("/v1/auth/session")).status_code == 200
    async with session_factory() as db:
        assert await db.get(RevokedSessionTable, old_sid) is not None


async def test_another_account_added_on_the_browser_keeps_the_first_one(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME, "alice")
    alice = await _sid(client)
    await sso_login("bob", park=True)
    async with session_factory() as db:
        assert await db.get(RevokedSessionTable, alice) is None
        assert len((await db.scalars(select(UserSessionTable.sid))).all()) == 2


async def test_logging_out_of_every_account_ends_the_parked_ones_too(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME, "alice")
    alice = await _sid(client)
    await sso_login("bob", park=True)
    response = await client.post(
        "/v1/auth/accounts/logout-all", headers={CSRF_HEADER_NAME: client.cookies.get("csrf_token") or "x"}
    )
    assert response.status_code == 204, response.text
    async with session_factory() as db:
        assert await db.get(RevokedSessionTable, alice) is not None
        assert (await db.scalars(select(UserSessionTable.sid))).all() == []


async def test_switching_to_an_account_is_using_its_device(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME, "alice")
    alice = await _sid(client)
    alice_id = (await client.get("/v1/auth/session")).json()["user_id"]
    await sso_login("bob", park=True)
    long_ago = datetime.now(UTC).replace(tzinfo=None) - timedelta(days=2)
    async with session_factory() as db:
        await db.execute(update(UserSessionTable).values(last_seen_at=long_ago))
        await db.commit()

    assert (await client.post("/v1/auth/accounts/switch", json={"user_id": alice_id})).status_code == 200
    async with session_factory() as db:
        seen = await db.scalar(select(UserSessionTable.last_seen_at).where(UserSessionTable.sid == alice))
    assert seen > long_ago + timedelta(days=1)


async def test_an_account_that_cannot_be_signed_out_now_stays_and_says_so(
    client, sso_login, session_factory, monkeypatch
):
    await _sign_in(client, sso_login, CHROME, "alice")
    alice = await _sid(client)
    alice_id = (await client.get("/v1/auth/session")).json()["user_id"]
    await sso_login("bob", park=True)

    async def unavailable(*_args):
        raise ParkedSessionUnavailable("KMS is away")

    with monkeypatch.context() as outage:
        outage.setattr(parked_module.ParkedSessionStore, "take", unavailable)
        assert (await client.post(f"/v1/auth/accounts/{alice_id}/logout")).status_code == 503
        # A sign-in does not wait for it.
        assert "sso=" not in (await sso_login("bob")).headers["location"]
    assert (await client.post(f"/v1/auth/accounts/{alice_id}/logout")).status_code == 204
    async with session_factory() as db:
        assert await db.get(RevokedSessionTable, alice) is not None


async def test_the_access_log_names_who_signed_in_not_who_was_there(client, sso_login, monkeypatch):
    await _sign_in(client, sso_login, CHROME, "alice")
    seen = []
    finalize = auth_router.finalize_login

    async def watched(db, request, response, user, **kwargs):
        issued = await finalize(db, request, response, user, **kwargs)
        seen.append((request.state.user_id == user.id, request.state.session_id == issued.session_id))
        return issued

    monkeypatch.setattr(auth_router, "finalize_login", watched)
    await sso_login("bob")
    assert seen == [(True, True)]


# --- the limit of an account ------------------------------------------------
async def test_past_the_limit_the_device_unused_the_longest_is_signed_out(
    client, sso_login, session_factory, monkeypatch
):
    monkeypatch.setattr(settings.session, "max_devices", 3)
    jars, sids = [], []
    for _ in range(3):
        jars.append(await _sign_in(client, sso_login, CHROME))
        sids.append(await _sid(client))
    await _sign_in(client, sso_login, CHROME, "bob")
    async with session_factory() as db:
        # The first device to sign in is the one in daily use; the second is forgotten.
        for sid, minutes in zip(sids, (1, 300, 60), strict=True):
            await db.execute(
                update(UserSessionTable)
                .where(UserSessionTable.sid == sid)
                .values(last_seen_at=datetime.now(UTC).replace(tzinfo=None) - timedelta(minutes=minutes))
            )
        await db.commit()

    await _sign_in(client, sso_login, SAFARI_PHONE)
    assert len(await _devices(client)) == 3
    for jar, expected in zip(jars, (200, 401, 200), strict=True):
        _use(client, jar)
        assert (await client.get("/v1/auth/session")).status_code == expected
    async with session_factory() as db:
        # For good, and nobody else's: bob keeps his.
        assert set((await db.scalars(select(RevokedSessionTable.sid))).all()) == {sids[1]}


async def test_a_sign_in_past_its_longest_life_takes_no_place(client, sso_login, session_factory, monkeypatch):
    monkeypatch.setattr(settings.session, "max_devices", 2)
    kept = await _sign_in(client, sso_login, CHROME)
    await _sign_in(client, sso_login, CHROME)
    await _began_long_ago(session_factory, await _sid(client))
    await _sign_in(client, sso_login, CHROME)
    _use(client, kept)
    assert (await client.get("/v1/auth/session")).status_code == 200


async def test_an_ended_session_takes_no_place(client, sso_login, session_factory, monkeypatch):
    monkeypatch.setattr(settings.session, "max_devices", 2)
    kept = await _sign_in(client, sso_login, CHROME)
    await _sign_in(client, sso_login, CHROME)
    async with session_factory() as db:
        # A renewal that raced the logout can put the row back.
        db.add(RevokedSessionTable(sid=await _sid(client), revoked_at=datetime.now(UTC).replace(tzinfo=None)))
        await db.commit()
    await _sign_in(client, sso_login, CHROME)
    _use(client, kept)
    assert (await client.get("/v1/auth/session")).status_code == 200


async def test_a_sign_in_survives_a_logout_that_cannot_be_written(client, sso_login, session_factory):
    await _sign_in(client, sso_login, CHROME)
    async with session_factory() as db:
        await db.execute(text("ALTER TABLE revoked_sessions RENAME TO revoked_sessions_gone"))
        await db.commit()
    try:
        response = await sso_login("alice")
        assert response.status_code == 302 and "sso=" not in response.headers["location"]
        assert (await client.get("/v1/auth/session")).status_code == 200
    finally:
        async with session_factory() as db:
            await db.execute(text("ALTER TABLE revoked_sessions_gone RENAME TO revoked_sessions"))
            await db.commit()
