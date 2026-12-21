"""Linked sign-in methods: several IdPs, one account (Settings → Security).

What must hold:

* a link adds an identity only to the account that started it, and only while
  that account is still the browser's session;
* an identity opens at most one account — linking one that already opens
  another account is refused, never merged;
* a linked identity then signs in to that account (never a new one), and
  counts for a re-authentication;
* the account's own sign-in method cannot be removed; a linked one can;
* a failed link lands back in the app with a reason, the session untouched.
"""
from __future__ import annotations

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select

import core.auth.oidc as oidc_module

import router.account.auth as auth_router_module
import router.account.sign_in_methods as methods_router_module
from core.auth.oidc import CompletedLogin, LinkRedeemError
from core.database import UserTable
from core.database.models import UserIdentityTable
from core.settings import IdentitySettings, OidcSettings, settings
from core.vendors.identity.base import AuthIdentity

KC_ISSUER = "https://kc.example/realms/magenticx"


@pytest.fixture(autouse=True)
def two_providers(monkeypatch):
    """Entra (the test default) plus a configured Keycloak.

    The tenant is the one the test identities carry (``TEST_ISSUER``), so an
    account's own method maps back to Entra the way it does in production.
    """
    monkeypatch.setattr(settings.identity, "providers_raw", "entra,keycloak")
    monkeypatch.setattr(settings.identity.entra, "tenant_id", "test-tenant")
    monkeypatch.setitem(
        settings.identity.named_oidc,
        "keycloak",
        OidcSettings(
            _env_file=None,
            OIDC_ISSUER=KC_ISSUER,
            OIDC_CLIENT_ID="bridge",
            OIDC_ALLOWED_GROUPS="magenticx-users",
            OIDC_LABEL="Keycloak",
            client_secret="s",
            env_prefix="OIDC_KEYCLOAK_",
        ),
    )


def _kc(subject: str = "kc-sub-1", email: str | None = "kc@example.com") -> AuthIdentity:
    return AuthIdentity(subject=subject, username=f"kc-{subject}", provider="keycloak", issuer=KC_ISSUER, email=email)


async def _user_id(client) -> str:
    return (await client.get("/v1/auth/session")).json()["user_id"]


async def _callback(client, monkeypatch, bind_sign_in, completed=None, *, error=None):
    """Run the shared callback with the IdP half stubbed (as ``sso_login`` does)."""

    async def complete_login(_auth_response):
        if error is not None:
            raise error
        return completed

    monkeypatch.setattr(auth_router_module, "complete_login", complete_login)
    await bind_sign_in("st-link")
    return await client.get("/v1/auth/oidc/callback", params={"state": "st-link", "code": "c"})


async def _link(client, monkeypatch, bind_sign_in, user_id: str, identity: AuthIdentity):
    return await _callback(
        client, monkeypatch, bind_sign_in, CompletedLogin(identity=identity, provider="keycloak", link_user_id=user_id)
    )


@pytest.fixture
def linked_count(session_factory):
    async def count() -> int:
        async with session_factory() as db:
            return await db.scalar(select(func.count()).select_from(UserIdentityTable))

    return count


async def test_the_login_page_lists_every_provider(client):
    providers = (await client.get("/v1/auth/config")).json()["providers"]
    assert providers == [
        {"id": "entra", "label": "Microsoft", "kind": "entra", "brand": "microsoft"},
        {"id": "keycloak", "label": "Keycloak", "kind": "oidc", "brand": "keycloak"},
    ]


async def test_an_unknown_provider_cannot_start_a_sign_in(client):
    assert (await client.get("/v1/auth/oidc/login", params={"provider": "okta"})).status_code == 404


async def test_starting_a_link_binds_it_to_this_account(client, sso_login, monkeypatch):
    await sso_login("alice")
    seen = {}

    async def begin_login(_redirect_uri, **kwargs):
        seen.update(kwargs)
        return "https://kc.example/authorize?x=1"

    monkeypatch.setattr(methods_router_module, "begin_login", begin_login)
    response = await client.post("/v1/auth/identities/link", json={"provider": "keycloak"})

    assert response.status_code == 200 and response.json() == {"url": "https://kc.example/authorize?x=1"}
    assert seen["provider"] == "keycloak" and seen["link_user_id"] == await _user_id(client)
    assert "set-cookie" in response.headers  # the browser binding, like every sign-in


async def test_a_link_needs_a_session(client):
    assert (await client.post("/v1/auth/identities/link", json={"provider": "keycloak"})).status_code == 401


@pytest.mark.parametrize("provider, status", [("entra", 409), ("okta", 404)])
async def test_a_link_to_the_accounts_own_or_an_unknown_provider_is_refused(client, sso_login, provider, status):
    await sso_login("alice")
    assert (await client.post("/v1/auth/identities/link", json={"provider": provider})).status_code == status


async def test_a_finished_link_adds_the_method_and_keeps_the_session(client, sso_login, monkeypatch, bind_sign_in):
    await sso_login("alice")
    alice = await _user_id(client)

    response = await _link(client, monkeypatch, bind_sign_in, alice, _kc())

    assert response.headers["location"] == "/?link=done"
    assert await _user_id(client) == alice
    body = (await client.get("/v1/auth/identities")).json()
    assert [(m["provider"], m["primary"]) for m in body["methods"]] == [("entra", True), ("keycloak", False)]
    assert body["methods"][1]["email"] == "kc@example.com"
    assert body["linkable"] == []
    # Linking it again is refused before the IdP round trip.
    assert (await client.post("/v1/auth/identities/link", json={"provider": "keycloak"})).status_code == 409


async def test_a_linked_method_signs_in_to_the_same_account(client, sso_login, monkeypatch, bind_sign_in, session_factory):
    await sso_login("alice")
    alice = await _user_id(client)
    await _link(client, monkeypatch, bind_sign_in, alice, _kc())
    await client.post("/v1/auth/logout")
    async with session_factory() as db:
        users_before = await db.scalar(select(func.count()).select_from(UserTable))

    response = await _callback(client, monkeypatch, bind_sign_in, CompletedLogin(identity=_kc(), provider="keycloak"))

    assert response.headers["location"] == "/"  # an existing account, not the welcome
    assert await _user_id(client) == alice
    async with session_factory() as db:
        assert await db.scalar(select(func.count()).select_from(UserTable)) == users_before


async def test_an_identity_that_opens_another_account_is_never_linked(client, sso_login, monkeypatch, bind_sign_in, linked_count):
    # Bob's account was created with the Keycloak identity; Alice cannot claim it.
    await _callback(client, monkeypatch, bind_sign_in, CompletedLogin(identity=_kc(), provider="keycloak"))
    await client.post("/v1/auth/logout")
    await sso_login("alice")
    alice = await _user_id(client)

    response = await _link(client, monkeypatch, bind_sign_in, alice, _kc())

    assert response.headers["location"] == "/?link=failed&reason=in_use"
    assert await linked_count() == 0
    assert await _user_id(client) == alice


async def test_the_same_email_at_another_idp_is_not_a_link(client, sso_login, monkeypatch, bind_sign_in, linked_count):
    # Option A stays the default: without an explicit link, a new IdP identity
    # with an email that is already taken is refused, not merged.
    await sso_login("alice", email="alice@example.com")
    await client.post("/v1/auth/logout")

    response = await _callback(
        client, monkeypatch, bind_sign_in,
        CompletedLogin(identity=_kc("kc-alice", email="alice@example.com"), provider="keycloak"),
    )

    assert response.headers["location"] == "/login?sso=conflict"
    assert await linked_count() == 0


async def test_a_link_finished_in_another_accounts_session_is_refused(client, sso_login, monkeypatch, bind_sign_in, linked_count):
    await sso_login("alice")
    alice = await _user_id(client)
    await client.post("/v1/auth/logout")
    await sso_login("bob")

    response = await _link(client, monkeypatch, bind_sign_in, alice, _kc())

    assert response.headers["location"] == "/?link=failed&reason=mismatch"
    assert await linked_count() == 0


async def test_a_link_without_a_session_is_refused(client, monkeypatch, bind_sign_in, linked_count):
    response = await _link(client, monkeypatch, bind_sign_in, "someone", _kc())
    assert response.headers["location"] == "/?link=failed&reason=mismatch"
    assert await linked_count() == 0


@pytest.mark.parametrize("denied, reason", [(True, "denied"), (False, "failed")])
async def test_a_rejected_link_lands_back_in_the_app(client, sso_login, monkeypatch, bind_sign_in, denied, reason):
    await sso_login("alice")
    alice = await _user_id(client)

    response = await _callback(client, monkeypatch, bind_sign_in, error=LinkRedeemError("no", denied=denied))

    assert response.headers["location"] == f"/?link=failed&reason={reason}"
    assert await _user_id(client) == alice


async def test_a_linked_method_counts_for_a_re_authentication(client, sso_login, monkeypatch, bind_sign_in):
    await sso_login("alice")
    alice = await _user_id(client)
    await _link(client, monkeypatch, bind_sign_in, alice, _kc())

    async def reauth_for(_state):
        return alice

    monkeypatch.setattr(auth_router_module, "consume_reauth_intent", reauth_for)
    response = await _callback(client, monkeypatch, bind_sign_in, CompletedLogin(identity=_kc(), provider="keycloak"))

    assert response.headers["location"] == "/?reauth=done"


async def test_a_linked_method_can_be_removed_but_the_own_one_cannot(client, sso_login, monkeypatch, bind_sign_in, linked_count):
    await sso_login("alice")
    await _link(client, monkeypatch, bind_sign_in, await _user_id(client), _kc())
    methods = (await client.get("/v1/auth/identities")).json()["methods"]
    linked_id = methods[1]["id"]
    assert methods[0]["id"] is None  # nothing to address: the primary is not removable

    assert (await client.delete(f"/v1/auth/identities/{linked_id}")).status_code == 204
    assert (await client.delete(f"/v1/auth/identities/{linked_id}")).status_code == 404
    assert await linked_count() == 0


async def test_nobody_removes_another_accounts_method(client, sso_login, monkeypatch, bind_sign_in, linked_count):
    await sso_login("alice")
    await _link(client, monkeypatch, bind_sign_in, await _user_id(client), _kc())
    linked_id = (await client.get("/v1/auth/identities")).json()["methods"][1]["id"]
    await client.post("/v1/auth/logout")
    await sso_login("bob")

    assert (await client.delete(f"/v1/auth/identities/{linked_id}")).status_code == 404
    assert await linked_count() == 1


async def test_a_link_from_another_browser_lands_back_in_the_app(client, sso_login, linked_count):
    # A link whose browser binding does not match is refused before redemption,
    # and still lands in the app (the person is signed in), not on the login page.
    await sso_login("alice")
    await oidc_module._redis.set(
        f"{oidc_module._FLOW_KEY_PREFIX}st-x",
        '{"provider": "keycloak", "flow": {}, "link_user_id": "someone"}',
    )
    response = await client.get("/v1/auth/oidc/callback", params={"state": "st-x", "code": "c"})

    assert response.headers["location"] == "/?link=failed&reason=failed"
    assert await linked_count() == 0


def test_the_old_single_provider_variable_is_named_at_boot(monkeypatch):
    monkeypatch.setenv("IDENTITY_PROVIDER", "oidc")
    monkeypatch.delenv("IDENTITY_PROVIDERS", raising=False)
    with pytest.raises(ValidationError, match="renamed to IDENTITY_PROVIDERS"):
        IdentitySettings(_env_file=None)
