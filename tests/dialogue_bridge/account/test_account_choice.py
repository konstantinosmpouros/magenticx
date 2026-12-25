"""Which account of the identity provider to enter with, when one is already open there (Oracle).

The provider runs in process and keeps a session, as Oracle's identity domain does: it
answers a silent request for whoever is signed in, refuses another person's password
while they are, and signs out only with a valid ``id_token_hint``. Everything of ours is
real. What must hold:

- nobody is signed in on an open session without having chosen it;
- the choice works once, and only in the browser that started the sign-in;
- "another account" ends the provider's session before its form opens;
- whatever the sign-in was for (add an account, link, the mobile app) survives the steps.
"""
from __future__ import annotations

import base64
import hashlib
import json
import time
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

import core.auth.account_choice as choice_module
import core.auth.oidc as oidc_module
import router.account.auth as auth_router_module
from core.auth.session import OIDC_BINDING_COOKIE_NAME
from core.settings import OidcSettings, settings
from core.vendors.identity import factory as identity_factory
from core.vendors.identity.base import IdentityError
from core.vendors.identity.oidc import OidcProvider

ISSUER = "https://idcs.example.com"
SIGNED_OUT = "https://agents.example.com/api/v1/auth/oidc/signed-out"
VERIFIER = "v" * 64
CHALLENGE = base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).rstrip(b"=").decode()
APP = {"app": "dev", "challenge": CHALLENGE}
_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


class _Oracle:
    """An identity domain with one browser session, and an authorize page a test walks through."""

    def __init__(self) -> None:
        #: Who is signed in at the provider in this browser: a username, or None.
        self.session: str | None = None
        #: Answers a silent request with this error instead (someone the app is not assigned to).
        self.silent_error: str | None = None
        self.groups = {"admin": ["staff"], "maria": ["staff"], "visitor": ["others"]}
        self.names: dict[str, str | None] = {"admin": "Ada Min", "maria": "Maria Pappa", "visitor": "Vic Itor"}
        self._codes: dict[str, str] = {}
        #: The ``prompt`` of every request the browser brought, in order.
        self.prompts: list[str | None] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("openid-configuration"):
            return httpx.Response(200, json={
                "issuer": ISSUER,
                "authorization_endpoint": f"{ISSUER}/authorize",
                "token_endpoint": f"{ISSUER}/token",
                "jwks_uri": f"{ISSUER}/jwks",
                "end_session_endpoint": f"{ISSUER}/userlogout",
            })
        if path == "/jwks":
            jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(_KEY.public_key()))
            return httpx.Response(200, json={"keys": [{**jwk, "kid": "k1", "use": "sig", "alg": "RS256"}]})
        if path == "/token":
            code = parse_qs(request.content.decode())["code"][0]
            return httpx.Response(200, json={"id_token": self._codes.pop(code), "token_type": "Bearer"})
        return httpx.Response(404)

    def _id_token(self, username: str, nonce: str) -> str:
        now = int(time.time())
        claims = {
            "iss": ISSUER, "aud": "bridge", "sub": f"sub-{username}", "iat": now, "exp": now + 300,
            "auth_time": now, "nonce": nonce, "preferred_username": username,
            "email": f"{username}@example.com", "email_verified": True, "groups": self.groups[username],
            "name": self.names[username],
        }
        return jwt.encode({k: v for k, v in claims.items() if v is not None}, _KEY, algorithm="RS256", headers={"kid": "k1"})

    def authorize(self, url: str, *, types: str | None = None) -> dict:
        """The browser at the authorize page: the callback's query. ``types`` is whose password is typed."""
        assert url.startswith(f"{ISSUER}/authorize?"), url
        params = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        self.prompts.append(params.get("prompt"))
        if params.get("prompt") == "none":
            error = self.silent_error or (None if self.session else "login_required")
            if error:
                return {"state": params["state"], "error": error}
        else:
            assert params.get("prompt") == "login", "the form must never ride an open session"
            assert types, "the form is open and nobody typed anything"
            assert self.session in (None, types), "AUTH-3023: another person's session is open"
            self.session = types
        code = f"code-{len(self.prompts)}"
        self._codes[code] = self._id_token(self.session, params["nonce"])
        return {"state": params["state"], "code": code}

    def sign_out(self, url: str) -> None:
        params = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        assert url.startswith(f"{ISSUER}/userlogout?") and params["post_logout_redirect_uri"] == SIGNED_OUT
        jwt.decode(params["id_token_hint"], _KEY.public_key(), algorithms=["RS256"], audience="bridge")
        self.session = None


@pytest.fixture
def oracle(monkeypatch) -> _Oracle:
    idp = _Oracle()
    cfg = OidcSettings(
        _env_file=None, OIDC_ISSUER=ISSUER, OIDC_CLIENT_ID="bridge", client_secret="s",
        OIDC_ALLOWED_GROUPS="staff", OIDC_LABEL="Oracle", OIDC_POST_LOGOUT_REDIRECT_URI=SIGNED_OUT,
        env_prefix="OIDC_ORACLE_",
    )
    monkeypatch.setattr(settings.identity, "providers_raw", "entra,oracle")
    monkeypatch.setitem(settings.identity.named_oidc, "oracle", cfg)
    provider = OidcProvider(cfg, name="oracle", http=httpx.AsyncClient(transport=httpx.MockTransport(idp.handler)))
    monkeypatch.setitem(identity_factory._providers, "oracle", provider)
    return idp


def _query(response) -> dict:
    return {k: v[0] for k, v in parse_qs(urlsplit(response.headers["location"]).query).items()}


async def _start(client, **params):
    response = await client.get("/v1/auth/oidc/login", params={"provider": "oracle", **params})
    assert response.status_code == 302, response.text
    return response


async def _return(client, oracle, response, *, types: str | None = None):
    """The browser goes to the provider and comes back to the callback."""
    return await client.get(
        "/v1/auth/oidc/callback", params=oracle.authorize(response.headers["location"], types=types)
    )


async def _asked(client, oracle, **params) -> str:
    """Start a sign-in while a session is open: the choice's id."""
    response = await _return(client, oracle, await _start(client, **params))
    assert urlsplit(response.headers["location"]).path == "/login"
    return _query(response)["choice"]


async def _answer(client, choice_id: str, account: str):
    return await client.get("/v1/auth/oidc/choice/continue", params={"id": choice_id, "account": account})


async def _username(client) -> str | None:
    response = await client.get("/v1/auth/session")
    return response.json()["user"]["username"] if response.status_code == 200 else None


@pytest.fixture
def signed_in_alice(sso_login, monkeypatch):
    """Alice, signed in through Entra. The stubs of ``sso_login`` are taken back: the rest runs for real."""

    async def run():
        await sso_login("alice")
        for name in ("complete_login", "consume_park_intent", "consume_reauth_intent", "consume_reauth_purpose"):
            monkeypatch.setattr(auth_router_module, name, getattr(oidc_module, name))

    return run


# --- the check --------------------------------------------------------------
async def test_with_nobody_signed_in_the_form_opens_at_once(client, oracle):
    form = await _return(client, oracle, await _start(client))
    done = await _return(client, oracle, form, types="maria")
    assert oracle.prompts == ["none", "login"]
    assert "sso" not in done.headers["location"]
    assert await _username(client) == "maria"


async def test_an_open_session_signs_nobody_in_and_asks(client, oracle):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle)

    assert await _username(client) is None
    shown = await client.get("/v1/auth/oidc/choice", params={"id": choice_id})
    assert shown.json() == {
        "label": "Oracle", "brand": "oracle", "name": "Ada Min", "email": "admin@example.com", "startedHere": True,
    }
    assert shown.headers["cache-control"] == "no-store"


async def test_no_token_is_kept_with_the_question(client, oracle):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle)
    redis = await oidc_module.get_flow_redis()
    key = f"{choice_module._CHOICE_KEY_PREFIX}{choice_id}"
    assert set(json.loads(await redis.get(key))) == {"binding", "intent", "subject", "name", "email"}
    assert 0 < await redis.ttl(key) <= oidc_module.OIDC_FLOW_TTL_SECONDS


async def test_a_provider_that_will_not_name_the_account_still_asks(client, oracle):
    oracle.session, oracle.silent_error = "admin", "access_denied"
    choice_id = await _asked(client, oracle)
    shown = (await client.get("/v1/auth/oidc/choice", params={"id": choice_id})).json()
    assert (shown["name"], shown["email"]) == (None, None)
    # It cannot be entered silently either: the provider's own form decides.
    form = await _answer(client, choice_id, "current")
    oracle.authorize(form.headers["location"], types="admin")
    assert oracle.prompts[-1] == "login"


# --- this account -----------------------------------------------------------
async def test_the_open_account_enters_when_it_is_chosen(client, oracle):
    oracle.session = "admin"
    await _return(client, oracle, await _answer(client, await _asked(client, oracle), "current"))
    assert await _username(client) == "admin"
    assert oracle.prompts == ["none", "none"] and oracle.session == "admin"


async def test_another_account_that_opened_meanwhile_is_not_entered(client, oracle):
    oracle.session = "admin"
    entering = await _answer(client, await _asked(client, oracle), "current")
    oracle.session = "maria"
    again = await _return(client, oracle, entering)

    assert await _username(client) is None
    shown = await client.get("/v1/auth/oidc/choice", params={"id": _query(again)["choice"]})
    assert shown.json()["email"] == "maria@example.com"


async def test_a_session_that_closed_meanwhile_gets_the_form(client, oracle):
    oracle.session = "admin"
    entering = await _answer(client, await _asked(client, oracle), "current")
    oracle.session = None
    await _return(client, oracle, await _return(client, oracle, entering), types="admin")
    assert await _username(client) == "admin"


async def test_an_open_account_without_access_is_refused_when_chosen(client, oracle):
    oracle.session = "visitor"
    choice_id = await _asked(client, oracle)
    assert (await client.get("/v1/auth/oidc/choice", params={"id": choice_id})).json()["name"] == "Vic Itor"
    refused = await _return(client, oracle, await _answer(client, choice_id, "current"))
    assert _query(refused) == {"sso": "denied"}
    assert await _username(client) is None


# --- another account --------------------------------------------------------
async def _to_the_form(client, oracle, choice_id: str):
    """Answer "another account": the provider signs out, and the browser is sent to its form."""
    leaving = await _return(client, oracle, await _answer(client, choice_id, "other"))
    oracle.sign_out(leaving.headers["location"])
    return await client.get("/v1/auth/oidc/signed-out")


async def test_another_account_signs_out_there_first_and_gets_the_form(client, oracle):
    oracle.session = "admin"
    form = await _to_the_form(client, oracle, await _asked(client, oracle))
    await _return(client, oracle, form, types="maria")
    assert await _username(client) == "maria"
    assert oracle.prompts == ["none", "none", "login"]


async def test_a_session_that_cannot_be_ended_is_said_so(client, oracle):
    oracle.session, oracle.silent_error = "admin", "access_denied"
    refused = await _return(client, oracle, await _answer(client, await _asked(client, oracle), "other"))
    assert _query(refused) == {"sso": "open_session"}


async def test_the_sign_out_address_alone_starts_nothing(client, oracle):
    response = await client.get("/v1/auth/oidc/signed-out")
    assert (response.status_code, response.headers["location"]) == (302, "/login")
    # Nor twice for the same sign-in.
    oracle.session = "admin"
    await _to_the_form(client, oracle, await _asked(client, oracle))
    assert (await client.get("/v1/auth/oidc/signed-out")).headers["location"] == "/login"


# --- who may answer ---------------------------------------------------------
@pytest.mark.parametrize("account", ["current", "other"])
async def test_a_choice_is_answered_once(client, oracle, account):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle)
    assert (await _answer(client, choice_id, account)).headers["location"].startswith(ISSUER)
    assert _query(await _answer(client, choice_id, account)) == {"sso": "failed"}


async def test_another_browser_neither_reads_nor_answers_a_choice(client, oracle):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle)
    mine = client.cookies.get(OIDC_BINDING_COOKIE_NAME)
    for theirs in (None, "x" * 43):
        client.cookies.clear()
        if theirs:
            client.cookies.set(OIDC_BINDING_COOKIE_NAME, theirs)
        assert (await client.get("/v1/auth/oidc/choice", params={"id": choice_id})).status_code == 404
        assert _query(await _answer(client, choice_id, "current")) == {"sso": "failed"}
    # Their try did not spend it.
    client.cookies.clear()
    client.cookies.set(OIDC_BINDING_COOKIE_NAME, mine)
    assert (await client.get("/v1/auth/oidc/choice", params={"id": choice_id})).status_code == 200


@pytest.mark.parametrize("params", [{"id": "short", "account": "current"}, {"id": "a" * 43, "account": "someone"}])
async def test_a_malformed_answer_is_refused(client, params):
    assert (await client.get("/v1/auth/oidc/choice/continue", params=params)).status_code == 422


async def test_entering_silently_needs_the_chosen_account(oracle):
    with pytest.raises(IdentityError):
        await oidc_module.begin_login("https://x/cb", binding="b", provider="oracle", step="enter")
    with pytest.raises(IdentityError):
        await oidc_module.begin_login(
            "https://x/cb", binding="b", provider="oracle", step="enter", expected_subject="s", link_user_id="u"
        )


# --- what the sign-in was for -----------------------------------------------
async def test_an_added_account_is_still_an_added_one_after_the_choice(client, signed_in_alice, oracle):
    await signed_in_alice()
    oracle.session = "admin"
    asked = await _return(client, oracle, await _start(client, park="true"))
    assert _query(asked)["add"] == "1"
    form = await _to_the_form(client, oracle, _query(asked)["choice"])
    await _return(client, oracle, form, types="maria")

    accounts = (await client.get("/v1/auth/accounts")).json()["accounts"]
    assert {a["username"] for a in accounts} == {"alice", "maria"}


async def test_the_app_gets_its_code_after_the_choice(client, oracle):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle, **APP)
    assert (await client.get("/v1/auth/oidc/choice", params={"id": choice_id})).json()["startedHere"] is False
    done = await _return(client, oracle, await _answer(client, choice_id, "current"))
    assert done.headers["location"].startswith("magenticx-dev://sign-in?code=")
    assert await _username(client) is None


async def _app_user(client, landing) -> str:
    """Who the app is signed in as with the code it was opened with; the browser itself got no session."""
    assert landing.headers["location"].startswith("magenticx-dev://sign-in?code=")
    assert await _username(client) is None
    client.cookies.clear()  # the app shares no cookie with the phone's browser
    answer = await client.post(
        "/v1/auth/app/token", json={"code": _query(landing)["code"], "verifier": VERIFIER}
    )
    assert answer.status_code == 200, answer.text
    return answer.json()["user"]["username"]


async def test_the_app_is_signed_in_as_another_account_after_the_sign_out(client, oracle):
    """The app and its challenge outlive the question, the provider's sign-out and the form."""
    oracle.session = "admin"
    form = await _to_the_form(client, oracle, await _asked(client, oracle, **APP))
    assert await _app_user(client, await _return(client, oracle, form, types="maria")) == "maria"
    assert oracle.prompts == ["none", "none", "login"]


async def test_the_app_gets_the_form_at_once_with_nobody_signed_in(client, oracle):
    form = await _return(client, oracle, await _start(client, **APP))
    assert await _app_user(client, await _return(client, oracle, form, types="maria")) == "maria"


async def test_the_apps_question_works_beside_a_web_session_and_leaves_it_alone(client, signed_in_alice, oracle):
    await signed_in_alice()
    oracle.session = "admin"
    done = await _return(client, oracle, await _answer(client, await _asked(client, oracle, **APP), "current"))
    assert done.headers["location"].startswith("magenticx-dev://sign-in?code=")
    assert await _username(client) == "alice"


@pytest.mark.parametrize(
    ("session", "silent_error", "account", "reason"),
    [
        ("visitor", None, "current", "denied"),
        ("admin", "access_denied", "other", "open_session"),
    ],
)
async def test_a_refusal_after_the_question_opens_the_app(client, oracle, session, silent_error, account, reason):
    oracle.session, oracle.silent_error = session, silent_error
    refused = await _return(client, oracle, await _answer(client, await _asked(client, oracle, **APP), account))
    assert refused.headers["location"] == f"magenticx-dev://sign-in?error={reason}"


async def test_a_provider_that_goes_down_between_the_steps_opens_the_app(client, oracle, monkeypatch):
    oracle.session = "admin"
    choice_id = await _asked(client, oracle, **APP)

    async def down(*_args, **_kwargs):
        raise IdentityError("unreachable")

    monkeypatch.setattr(identity_factory._providers["oracle"], "authorization_request", down)
    assert (await _answer(client, choice_id, "other")).headers["location"] == "magenticx-dev://sign-in?error=failed"


async def test_a_link_asks_for_the_password_even_for_the_open_account(client, signed_in_alice, oracle):
    await signed_in_alice()
    started = await client.post("/v1/auth/identities/link", json={"provider": "oracle"})
    assert started.status_code == 200, started.text
    oracle.session = "admin"
    asked = await client.get("/v1/auth/oidc/callback", params=oracle.authorize(started.json()["url"]))
    form = await _answer(client, _query(asked)["choice"], "current")
    done = await _return(client, oracle, form, types="admin")
    assert oracle.prompts == ["none", "login"]
    assert done.headers["location"] == "/?link=done"
    assert await _username(client) == "alice"


async def test_a_re_authentication_goes_straight_to_the_form(client, oracle):
    await _return(client, oracle, await _return(client, oracle, await _start(client)), types="maria")
    await _return(client, oracle, await _start(client, reauth="true"), types="maria")
    assert oracle.prompts == ["none", "login", "login"]


@pytest.mark.parametrize(
    ("params", "landing"),
    [
        ({}, "/login"),
        ({"park": "true"}, "/login?add=1"),
        (APP, "magenticx-dev://sign-in?error=cancelled"),
    ],
)
async def test_closing_the_question_leads_back_to_where_it_began(client, signed_in_alice, oracle, params, landing):
    if "park" in params:
        await signed_in_alice()
    oracle.session = "admin"
    closed = await _answer(client, await _asked(client, oracle, **params), "cancel")
    assert closed.headers["location"] == landing
    assert oracle.session == "admin"


# --- the setting ------------------------------------------------------------
async def test_without_the_sign_out_address_nothing_is_asked(oracle):
    provider = OidcProvider(OidcSettings(
        _env_file=None, OIDC_ISSUER=ISSUER, OIDC_CLIENT_ID="bridge", client_secret="s",
        OIDC_ALLOWED_GROUPS="staff", OIDC_POST_LOGOUT_REDIRECT_URI=" ",
    ))
    assert provider.offers_account_choice is False


def test_the_sign_out_address_must_be_absolute():
    with pytest.raises(ValueError, match="absolute"):
        OidcSettings(_env_file=None, OIDC_ISSUER=ISSUER, OIDC_CLIENT_ID="b", client_secret="s",
                     OIDC_ALLOWED_GROUPS="staff", OIDC_POST_LOGOUT_REDIRECT_URI="/signed-out")
