"""The mobile app's sign-in: the browser's half ends in a one-time code, the app's half trades it.

Only the identity provider is stubbed, as in ``test_auth.py``. What must hold:

- the code is worthless without the verifier, works once, and never carries a token;
- the browser gets no session of its own out of an app sign-in;
- the app's session lives, renews and ends under the same rules as a web one.
"""
from __future__ import annotations

import base64
import hashlib
import json
from urllib.parse import parse_qs, urlsplit

import pytest
from pydantic import ValidationError
from sqlalchemy import update

import core.auth.app_sign_in as app_codes
import core.auth.oidc as oidc_module
import router.account.auth as auth_router_module
from core.auth.oidc import AppLogin, CompletedLogin
from core.auth.session import OIDC_BINDING_COOKIE_NAME
from core.database import UserTable
from core.settings import Settings
from core.vendors.identity.base import AuthIdentity, IdentityAccessDeniedError

VERIFIER = "v" * 64
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
STATE = "app-state"


@pytest.fixture
def app_sign_in(client, monkeypatch, bind_sign_in):
    """Run the browser's half of an app sign-in and return where the browser is sent."""

    async def run(username: str = "alice", *, app: str = "dev", error: Exception | None = None):
        async def complete_login(_auth_response):
            if error:
                raise error
            return CompletedLogin(
                identity=AuthIdentity(subject=f"oid::{username}", username=username, provider="entra",
                                      issuer="https://login.microsoftonline.com/test-tenant/v2.0"),
                provider="entra",
            )

        monkeypatch.setattr(auth_router_module, "complete_login", complete_login)
        await bind_sign_in(STATE)
        redis = await oidc_module.get_flow_redis()
        await redis.set(f"{oidc_module._APP_KEY_PREFIX}{STATE}", json.dumps({"app": app, "challenge": CHALLENGE}))
        return await client.get("/v1/auth/oidc/callback", params={"state": STATE, "code": "idp-code"})

    return run


def _query(response) -> dict:
    return {name: values[0] for name, values in parse_qs(urlsplit(response.headers["location"]).query).items()}


async def _sign_in(client, app_sign_in, username: str = "alice") -> dict:
    code = _query(await app_sign_in(username))["code"]
    client.cookies.clear()
    response = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})
    assert response.status_code == 200, response.text
    return response.json()


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


# --- the browser's half -----------------------------------------------------
async def test_the_app_and_its_challenge_travel_with_the_sign_in(client, monkeypatch):
    seen = {}

    async def begin_login(_redirect_uri, *, app_login=None, **_):
        seen["app_login"] = app_login
        return "https://login.example/authorize"

    monkeypatch.setattr(auth_router_module, "begin_login", begin_login)
    response = await client.get("/v1/auth/oidc/login", params={"app": "dev", "challenge": CHALLENGE})
    assert response.status_code == 302
    assert seen["app_login"] == AppLogin(app="dev", challenge=CHALLENGE)


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"app": "dev"}, 400),
        ({"challenge": CHALLENGE}, 400),
        ({"app": "dev", "challenge": CHALLENGE, "park": "true"}, 400),
        ({"app": "dev", "challenge": CHALLENGE, "reauth": "true"}, 400),
        ({"app": "evil", "challenge": CHALLENGE}, 404),
        ({"app": "https://evil.example", "challenge": CHALLENGE}, 422),
        ({"app": "dev", "challenge": "short"}, 422),
    ],
)
async def test_a_malformed_app_sign_in_never_starts(client, params, expected):
    assert (await client.get("/v1/auth/oidc/login", params=params)).status_code == expected


async def test_the_browser_opens_the_app_with_a_code_and_gets_no_session(client, app_sign_in):
    response = await app_sign_in()

    assert response.status_code == 302
    assert response.headers["location"].startswith("magenticx-dev://sign-in?code=")
    assert set(_query(response)) == {"code"}
    assert response.headers["cache-control"] == "no-store"
    # Only the spent binding is touched.
    assert all(header.startswith(f"{OIDC_BINDING_COOKIE_NAME}=") for header in response.headers.get_list("set-cookie"))
    assert (await client.get("/v1/auth/session")).status_code == 401


async def test_a_refusal_opens_the_app_with_the_reason(client, app_sign_in):
    response = await app_sign_in(error=IdentityAccessDeniedError("not in the group"))
    assert response.headers["location"] == "magenticx-dev://sign-in?error=denied"


async def test_a_browser_that_did_not_start_it_gets_no_code(client, app_sign_in, monkeypatch):
    async def unbound(*_):
        return False

    monkeypatch.setattr(auth_router_module, "consume_login_binding", unbound)
    assert _query(await app_sign_in()) == {"error": "failed"}


async def test_redis_holds_neither_the_code_nor_a_token(client, app_sign_in):
    code = _query(await app_sign_in())["code"]
    redis = await oidc_module.get_flow_redis()
    keys = [key async for key in redis.scan_iter(f"{app_codes._CODE_KEY_PREFIX}*")]
    assert len(keys) == 1 and code not in str(keys[0])
    assert set(json.loads(await redis.get(keys[0]))) == {"user_id", "challenge", "iat"}
    assert 0 < await redis.ttl(keys[0]) <= app_codes.APP_CODE_TTL_SECONDS


# --- the app's half ---------------------------------------------------------
async def test_the_code_and_the_verifier_give_a_working_session(client, app_sign_in):
    code = _query(await app_sign_in())["code"]
    client.cookies.clear()
    response = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert "set-cookie" not in response.headers
    body = response.json()
    assert body["token_type"] == "Bearer" and body["user"]["username"] == "alice"
    assert 0 < body["expires_in"] < body["refresh_expires_in"]

    session = await client.get("/v1/auth/session", headers=_bearer(body["access_token"]))
    assert session.json()["user"]["username"] == "alice"


async def test_the_code_works_once(client, app_sign_in):
    code = _query(await app_sign_in())["code"]
    first = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})
    again = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})
    assert (first.status_code, again.status_code) == (200, 401)


async def test_a_stolen_code_is_worthless_and_a_wrong_guess_ends_it(client, app_sign_in):
    code = _query(await app_sign_in())["code"]
    stolen = await client.post("/v1/auth/app/token", json={"code": code, "verifier": "x" * 64})
    late = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})
    assert (stolen.status_code, late.status_code) == (401, 401)


async def test_a_disabled_account_cannot_use_its_code(client, app_sign_in, session_factory):
    code = _query(await app_sign_in())["code"]
    async with session_factory() as db:
        await db.execute(update(UserTable).where(UserTable.username == "alice").values(is_active=False))
        await db.commit()
    response = await client.post("/v1/auth/app/token", json={"code": code, "verifier": VERIFIER})
    assert response.status_code == 401


# --- the session's life -----------------------------------------------------
async def test_the_app_renews_its_session_with_the_refresh_token(client, app_sign_in):
    session = await _sign_in(client, app_sign_in)
    response = await client.post("/v1/auth/app/refresh", headers=_bearer(session["refresh_token"]))

    assert response.status_code == 200
    assert "set-cookie" not in response.headers
    renewed = response.json()
    assert renewed["refresh_token"] != session["refresh_token"]
    assert (await client.get("/v1/auth/session", headers=_bearer(renewed["access_token"]))).status_code == 200


async def test_an_access_token_renews_nothing(client, app_sign_in):
    session = await _sign_in(client, app_sign_in)
    assert (await client.post("/v1/auth/app/refresh", headers=_bearer(session["access_token"]))).status_code == 401
    assert (await client.post("/v1/auth/app/refresh")).status_code == 401


async def test_the_web_cookie_never_opens_the_apps_door(client, sso_login):
    # A cross-site page can make the browser send the cookie, so the cookie alone must do nothing here.
    await sso_login("bob")
    assert (await client.post("/v1/auth/app/refresh")).status_code == 401


async def test_a_replayed_refresh_token_ends_the_session(client, app_sign_in, monkeypatch):
    monkeypatch.setattr(auth_router_module.settings.jwt, "refresh_reuse_grace_seconds", 0)
    session = await _sign_in(client, app_sign_in)
    renewed = (await client.post("/v1/auth/app/refresh", headers=_bearer(session["refresh_token"]))).json()

    assert (await client.post("/v1/auth/app/refresh", headers=_bearer(session["refresh_token"]))).status_code == 401
    # The thief's copy and the owner's both die.
    assert (await client.post("/v1/auth/app/refresh", headers=_bearer(renewed["refresh_token"]))).status_code == 401


@pytest.mark.parametrize("token", ["access_token", "refresh_token"])
async def test_signing_out_ends_the_session_with_either_token(client, app_sign_in, token):
    session = await _sign_in(client, app_sign_in)
    assert (await client.post("/v1/auth/logout", headers=_bearer(session[token]))).status_code == 204
    assert (await client.get("/v1/auth/session", headers=_bearer(session["access_token"]))).status_code == 401
    assert (await client.post("/v1/auth/app/refresh", headers=_bearer(session["refresh_token"]))).status_code == 401


# --- configuration ----------------------------------------------------------
@pytest.mark.parametrize("raw", ["dev", "dev=", "Dev=https://a.example/x", "dev=https://a.example/x?next=y"])
def test_a_return_address_is_validated(monkeypatch, raw):
    monkeypatch.setenv("APP_SIGN_IN_RETURNS", raw)
    with pytest.raises(ValueError, match="APP_SIGN_IN_RETURNS"):
        Settings()
