"""Fresh sign-in ("step-up") before managing secrets (plan 46 §11 "Fresh sign-in").

The re-authentication with ``purpose=secrets`` grants a 10-minute window to the
session it mints — that session only — and lands on fixed pages (a popup page
or Plugins → MCP), never a URL from the request. Without the window a secret
route answers ``403 step_up_required``; the window expires; a failed or
mismatched re-authentication grants nothing.
"""
from __future__ import annotations

import asyncio

import pytest
from fastapi import Depends, FastAPI
from httpx import ASGITransport, AsyncClient
from redis.exceptions import ConnectionError as RedisConnectionError

import core.auth.oidc as oidc_module
import router.account.auth as auth_router_module
from core.auth.oidc import ReauthPurpose
from core.vendors.identity.base import IdentityError
from core.auth.session import AuthContext, require_session
from core.auth.tokens import ACCESS_TYPE, verify
from core.settings import settings
from engine.account import step_up
from engine.account.step_up import (
    StepUpUnavailableError,
    grant_secrets_window,
    has_secrets_window,
    require_secrets_window,
    step_up_store,
)

POPUP = ReauthPurpose(purpose="secrets", popup=True)
IN_PAGE = ReauthPurpose(purpose="secrets", popup=False)


def _access_cookie(client) -> str | None:
    return client.cookies.get("__Host-mx_session") or client.cookies.get("mx_session")


async def _session_id(client) -> str:
    return (await verify(_access_cookie(client), ACCESS_TYPE))["sid"]


async def _signed_in(client, sso_login) -> tuple[str, str]:
    resp = await sso_login("alice", email="alice@example.com")
    assert resp.status_code == 302
    me = await client.get("/v1/auth/session")
    return me.json()["user_id"], await _session_id(client)


async def _window_keys() -> list[str]:
    return [key async for key in step_up_store._client.scan_iter("stepup:secrets:*")]


# ---------------------------------------------------------------------------
# The window itself
# ---------------------------------------------------------------------------
async def test_a_window_belongs_to_one_session_and_expires():
    await grant_secrets_window("sid-a")
    assert await has_secrets_window("sid-a") is True
    assert await has_secrets_window("sid-b") is False
    assert await has_secrets_window("") is False

    [key] = await _window_keys()
    assert "sid-a" not in key                                    # Redis holds a hash, not the id
    ttl = await step_up_store._client.ttl(key)
    assert settings.user_secrets.step_up_window_seconds - 5 <= ttl <= settings.user_secrets.step_up_window_seconds
    assert settings.user_secrets.step_up_window_seconds == 600

    await step_up_store._client.pexpire(key, 1)                  # the 10 minutes pass
    await asyncio.sleep(0.05)
    assert await has_secrets_window("sid-a") is False


class _DownRedis:
    async def set(self, *a, **k):
        raise RedisConnectionError("down")

    async def exists(self, *a, **k):
        raise RedisConnectionError("down")


async def test_redis_down_means_no_window(monkeypatch):
    monkeypatch.setattr(step_up_store, "_client", _DownRedis())
    assert await has_secrets_window("sid-a") is False           # fail closed
    with pytest.raises(StepUpUnavailableError):
        await grant_secrets_window("sid-a")


async def test_the_dependency_answers_403_step_up_required_without_the_window():
    app = FastAPI()

    @app.get("/probe")
    async def probe(ctx: AuthContext = Depends(require_secrets_window)) -> dict:
        return {"session": ctx.id}

    current = {"sid": "sid-x"}

    async def fake_session() -> AuthContext:
        return AuthContext(id=current["sid"], user_id="user-x", is_active=True, expires_at=None)  # type: ignore[arg-type]

    app.dependency_overrides[require_session] = fake_session
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://t") as c:
        refused = await c.get("/probe")
        assert refused.status_code == 403
        assert refused.json() == {"detail": {"code": "step_up_required",
                                             "message": step_up.STEP_UP_REQUIRED["message"]}}
        await grant_secrets_window("sid-x")
        assert (await c.get("/probe")).json() == {"session": "sid-x"}
        current["sid"] = "sid-y"                                 # the same user, another session
        assert (await c.get("/probe")).status_code == 403


# ---------------------------------------------------------------------------
# The re-authentication callback
# ---------------------------------------------------------------------------
async def test_a_popup_reauth_grants_the_new_session_and_lands_on_the_popup_page(client, sso_login):
    user_id, old_sid = await _signed_in(client, sso_login)
    resp = await sso_login("alice", email="alice@example.com", reauth_for=user_id, reauth_purpose=POPUP)

    assert resp.status_code == 302 and resp.headers["location"] == "/step-up-done.html?ok=1&popup=1"
    new_sid = await _session_id(client)
    assert new_sid != old_sid
    assert await has_secrets_window(new_sid) is True
    assert await has_secrets_window(old_sid) is False           # never the session that asked


async def test_an_in_page_reauth_lands_back_on_plugins(client, sso_login):
    user_id, _ = await _signed_in(client, sso_login)
    resp = await sso_login("alice", email="alice@example.com", reauth_for=user_id, reauth_purpose=IN_PAGE)
    assert resp.headers["location"] == "/plugins?tab=installed&reauth=done"
    assert await has_secrets_window(await _session_id(client)) is True


async def test_a_reauth_as_someone_else_grants_nothing(client, sso_login):
    user_id, sid = await _signed_in(client, sso_login)
    resp = await sso_login("mallory", email="mallory@example.com", reauth_for=user_id, reauth_purpose=POPUP)

    assert resp.headers["location"] == "/step-up-done.html?ok=0&reason=mismatch&popup=1"
    assert await _session_id(client) == sid                      # still alice's old session
    assert await _window_keys() == []

    resp = await sso_login("mallory", email="mallory@example.com", reauth_for=user_id, reauth_purpose=IN_PAGE)
    assert resp.headers["location"] == "/plugins?tab=installed&reauth=failed&reason=mismatch"


async def test_a_plain_reauth_or_a_purpose_without_a_reauth_grants_nothing(client, sso_login):
    user_id, _ = await _signed_in(client, sso_login)
    resp = await sso_login("alice", email="alice@example.com", reauth_for=user_id)
    assert resp.headers["location"].endswith("?reauth=done")    # plan 32's flow, unchanged
    # A purpose that came back without a re-authentication intent is ignored.
    resp = await sso_login("alice", email="alice@example.com", reauth_purpose=POPUP)
    assert resp.headers["location"] == "/"
    assert await _window_keys() == []


async def test_if_the_window_cannot_be_recorded_the_popup_says_so(client, sso_login, monkeypatch):
    user_id, _ = await _signed_in(client, sso_login)

    async def down(_sid):
        raise StepUpUnavailableError("down")

    monkeypatch.setattr(auth_router_module, "grant_secrets_window", down)
    resp = await sso_login("alice", email="alice@example.com", reauth_for=user_id, reauth_purpose=POPUP)
    assert resp.headers["location"] == "/step-up-done.html?ok=0&reason=unavailable&popup=1"


# ---------------------------------------------------------------------------
# Starting it
# ---------------------------------------------------------------------------
@pytest.fixture
def captured_begin(monkeypatch):
    seen: dict = {}

    async def begin_login(_redirect_uri, *, binding, provider=None, park=False, reauth_user_id=None, reauth_purpose=None):
        seen.update(reauth_user_id=reauth_user_id, reauth_purpose=reauth_purpose)
        return "https://login.example/authorize"

    monkeypatch.setattr(auth_router_module, "begin_login", begin_login)
    return seen


async def test_starting_a_fresh_sign_in_for_secrets(client, sso_login, captured_begin):
    user_id, _ = await _signed_in(client, sso_login)
    resp = await client.get("/v1/auth/oidc/login", params={"reauth": "true", "purpose": "secrets", "popup": "1"})
    assert resp.status_code == 302
    assert captured_begin == {"reauth_user_id": user_id, "reauth_purpose": POPUP}

    await client.get("/v1/auth/oidc/login", params={"reauth": "true", "purpose": "secrets"})
    assert captured_begin["reauth_purpose"] == IN_PAGE


async def test_a_purpose_needs_a_reauth_and_must_be_known(client, sso_login, captured_begin):
    await _signed_in(client, sso_login)
    assert (await client.get("/v1/auth/oidc/login", params={"purpose": "secrets"})).status_code == 400
    assert (await client.get("/v1/auth/oidc/login",
                             params={"reauth": "true", "purpose": "everything"})).status_code == 422
    assert captured_begin == {}


async def test_fresh_sign_ins_for_secrets_are_capped_per_hour(client, sso_login, captured_begin, monkeypatch):
    monkeypatch.setattr(settings.user_secrets, "step_up_starts_per_hour", 2)
    await _signed_in(client, sso_login)
    params = {"reauth": "true", "purpose": "secrets", "popup": "1"}
    assert (await client.get("/v1/auth/oidc/login", params=params)).status_code == 302
    assert (await client.get("/v1/auth/oidc/login", params=params)).status_code == 302
    assert (await client.get("/v1/auth/oidc/login", params=params)).status_code == 429
    # A plain re-authentication (account deletion) is not counted against it.
    assert (await client.get("/v1/auth/oidc/login", params={"reauth": "true"})).status_code == 302


# ---------------------------------------------------------------------------
# The intent store (core/auth/oidc.py)
# ---------------------------------------------------------------------------
async def test_the_purpose_is_single_use_and_strictly_parsed():
    redis = oidc_module._redis
    key = f"{oidc_module._REAUTH_PURPOSE_KEY_PREFIX}st-1"
    await redis.set(key, '{"purpose": "secrets", "popup": true}')
    assert await oidc_module.consume_reauth_purpose("st-1") == POPUP
    assert await oidc_module.consume_reauth_purpose("st-1") is None     # spent

    for raw in ('{"purpose": "admin"}', "not json", '["secrets"]', '{"purpose": "secrets", "popup": "yes"}'):
        await redis.set(key, raw)
        result = await oidc_module.consume_reauth_purpose("st-1")
        assert result is None or result == IN_PAGE                       # popup only on a literal true
    assert await oidc_module.consume_reauth_purpose(None) is None


async def test_only_a_reauthentication_may_carry_a_purpose():
    with pytest.raises(IdentityError):
        await oidc_module.begin_login("https://cb", binding="b" * 43, reauth_purpose=POPUP)
    with pytest.raises(IdentityError):
        await oidc_module.begin_login(
            "https://cb", binding="b" * 43, reauth_user_id="u", reauth_purpose=ReauthPurpose(purpose="admin")
        )
