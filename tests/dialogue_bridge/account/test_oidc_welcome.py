"""First-visit welcome (plan 49 Phase A): where the OIDC callback lands.

A sign-in that creates the account (its ``(issuer, subject)`` had no row before)
lands on ``LOGIN_WELCOME_REDIRECT`` (``/login?welcome=1``); every other sign-in
keeps its usual landing. Only the IdP's half is stubbed, by the ``sso_login``
fixture, so the resolve-by-identity check runs against the real ``users`` table.
"""
from __future__ import annotations

import pytest
from fakeredis import aioredis as fake_aioredis

import core.auth.parked as parked_mod
import engine.account.auth as auth_utils
import router.account.auth as auth_router
from core.auth.parked import ParkedSessionStore
from core.settings import settings
from core.vendors.identity.base import AuthIdentity
from engine.account.auth import account_exists

WELCOME = "/login?welcome=1"


async def _current_user_id(client) -> str:
    """The account the test client is signed in as right now."""
    return (await client.get("/v1/auth/session")).json()["user_id"]


@pytest.fixture
def multi_account(monkeypatch):
    """Enable "add another account" with the parked-session store on fakeredis.

    Every module that imported ``parked_sessions`` holds its own reference, so
    each one is pointed at the same store (as in ``test_multi_account``)."""
    redis = fake_aioredis.FakeRedis(decode_responses=True)
    monkeypatch.setattr(parked_mod, "create_redis_client", lambda: redis)
    monkeypatch.setattr(settings.session, "multi_account_enabled", True)
    store = ParkedSessionStore()
    for module in (parked_mod, auth_router, auth_utils):
        monkeypatch.setattr(module, "parked_sessions", store)
    return store


def test_the_welcome_landing_is_fixed_config():
    """The landing comes from settings, never from the request."""
    assert settings.identity.welcome_redirect == WELCOME


def _nina(issuer: str = "https://login.microsoftonline.com/test-tenant/v2.0") -> AuthIdentity:
    return AuthIdentity(subject="oid-nina", username="nina", provider="entra", issuer=issuer)


async def test_account_exists_answers_by_identity(client, sso_login, session_factory):
    """The helper sees a row only once a sign-in has created it, and only for its issuer."""
    async with session_factory() as db:
        assert await account_exists(db, _nina()) is False
    await sso_login("nina", subject="oid-nina")
    async with session_factory() as db:
        assert await account_exists(db, _nina()) is True
        assert await account_exists(db, _nina("https://other-tenant.example/v2.0")) is False


async def test_a_new_account_lands_on_the_welcome(client, sso_login):
    """The sign-in that creates the account opens the welcome, signed in."""
    response = await sso_login("alice", subject="oid-alice", email="alice@example.com")

    assert response.status_code == 302
    assert response.headers["location"] == WELCOME
    assert (await client.get("/v1/auth/session")).status_code == 200


async def test_a_known_account_lands_where_it_always_did(client, sso_login):
    """Every later sign-in of the same oid lands on ``/``."""
    await sso_login("bob", subject="oid-bob", email="bob@example.com")
    await client.post("/v1/auth/logout")

    response = await sso_login("bob", subject="oid-bob", email="bob@example.com")

    assert response.status_code == 302
    assert response.headers["location"] == "/"


async def test_a_reauthentication_is_unaffected(client, sso_login):
    """A re-authentication of an existing account keeps ``?reauth=done``."""
    await sso_login("carol", subject="oid-carol")
    user_id = await _current_user_id(client)

    response = await sso_login("carol", subject="oid-carol", reauth_for=user_id)

    assert response.headers["location"] == "/?reauth=done"


async def test_a_reauthentication_as_an_unknown_account_never_welcomes(client, sso_login):
    """A re-auth with a new oid is refused before any row exists: no welcome."""
    await sso_login("dave", subject="oid-dave")
    user_id = await _current_user_id(client)

    response = await sso_login("eve", subject="oid-eve", reauth_for=user_id)

    assert response.headers["location"] == "/?reauth=failed&reason=mismatch"


async def test_adding_a_new_account_keeps_the_usual_landing(client, sso_login, multi_account):
    """"Add another account" with a brand-new oid lands on ``/``, not the welcome."""
    await sso_login("frank", subject="oid-frank")
    frank_id = await _current_user_id(client)

    response = await sso_login("grace", subject="oid-grace", park=True)

    assert response.status_code == 302
    assert response.headers["location"] == "/"
    assert await _current_user_id(client) != frank_id
