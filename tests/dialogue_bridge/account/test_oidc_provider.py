"""The generic OpenID Connect identity provider (``core.vendors.identity.oidc``).

A whole IdP runs in process behind ``httpx.MockTransport``: a discovery
document, a JWKS with a real RSA key, and a token endpoint that answers with an
id_token signed by that key. So discovery, PKCE, the token exchange and every
id_token check run for real; only the network is local.

What must hold for any IdP we are pointed at: the issuer is the one configured,
the token is signed with an asymmetric key the IdP publishes, it is for us
(``aud`` / ``azp``), it belongs to this sign-in (``state``, ``nonce``), a
re-authentication is fresh (``auth_time``), and the allowed groups are enforced.
"""
from __future__ import annotations

import base64
import hashlib
import json
import time
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

from core.settings import OidcSettings
from core.vendors.identity.base import IdentityAccessDeniedError, IdentityDisabledError, IdentityError
from core.vendors.identity.oidc import REAUTH_MAX_AGE_SECONDS, OidcProvider

ISSUER = "https://idp.example.com/realms/magenticx"
CLIENT_ID = "magenticx-bridge"
REDIRECT = "https://agents.example.com/api/v1/auth/oidc/callback"
_IDP_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_ROGUE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


def _jwk(key: rsa.RSAPrivateKey, kid: str) -> dict:
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key()))
    return {**jwk, "kid": kid, "use": "sig", "alg": "RS256"}


class _FakeIdp:
    """An OpenID Provider in process: discovery, JWKS and a token endpoint."""

    def __init__(self) -> None:
        self.metadata = {
            "issuer": ISSUER,
            "authorization_endpoint": f"{ISSUER}/protocol/openid-connect/auth",
            "token_endpoint": f"{ISSUER}/protocol/openid-connect/token",
            "jwks_uri": f"{ISSUER}/protocol/openid-connect/certs",
            "userinfo_endpoint": f"{ISSUER}/protocol/openid-connect/userinfo",
        }
        self.jwks = {"keys": [_jwk(_IDP_KEY, "k1")]}
        self.id_token = ""
        self.token_requests: list[httpx.Request] = []
        self.jwks_fetches = 0
        self.token_status = 200
        #: What UserInfo answers; None = 404 (an IdP that puts everything in the id_token).
        self.userinfo: dict | None = None
        self.userinfo_requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == f"{ISSUER}/.well-known/openid-configuration":
            return httpx.Response(200, json=self.metadata)
        if url == self.metadata["jwks_uri"]:
            self.jwks_fetches += 1
            return httpx.Response(200, json=self.jwks)
        if url == self.metadata["token_endpoint"]:
            self.token_requests.append(request)
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"error": "invalid_grant", "error_description": "code-hint"})
            return httpx.Response(200, json={"id_token": self.id_token, "access_token": "at", "token_type": "Bearer"})
        if url == self.metadata["userinfo_endpoint"]:
            self.userinfo_requests.append(request)
            return httpx.Response(200, json=self.userinfo) if self.userinfo is not None else httpx.Response(404)
        return httpx.Response(404)


def _settings(**overrides) -> OidcSettings:
    values = {
        "OIDC_ISSUER": ISSUER,
        "OIDC_CLIENT_ID": CLIENT_ID,
        "client_secret": "client-secret",
        "OIDC_REDIRECT_URI": REDIRECT,
        # Every IdP needs an access rule (fail closed); the default claims carry it.
        "OIDC_ALLOWED_GROUPS": "staff",
    }
    values.update(overrides)
    return OidcSettings(_env_file=None, **values)


@pytest.fixture
def idp() -> _FakeIdp:
    return _FakeIdp()


def _provider(idp: _FakeIdp, **overrides) -> OidcProvider:
    http = httpx.AsyncClient(transport=httpx.MockTransport(idp.handler))
    return OidcProvider(_settings(**overrides), http=http)


def _sign(claims: dict, *, key=_IDP_KEY, kid="k1", algorithm="RS256") -> str:
    return jwt.encode(claims, key, algorithm=algorithm, headers={"kid": kid})


async def _start(provider: OidcProvider, *, force_login: bool = False):
    request = await provider.authorization_request(REDIRECT, force_login=force_login)
    return request, request.flow


def _claims(flow: dict, **overrides) -> dict:
    now = int(time.time())
    claims = {
        "iss": ISSUER,
        "aud": CLIENT_ID,
        "sub": "f2b1c0de-subject",
        "iat": now,
        "exp": now + 300,
        "nonce": flow["nonce"],
        "preferred_username": "nina",
        "email": "Nina@Example.com",
        "email_verified": True,
        "groups": ["staff"],
        "name": "Nina",
    }
    claims.update(overrides)
    return {k: v for k, v in claims.items() if v is not None}


async def _sign_in(idp: _FakeIdp, provider: OidcProvider, *, force_login=False, callback=None, **claim_overrides):
    _request, flow = await _start(provider, force_login=force_login)
    idp.id_token = _sign(_claims(flow, **claim_overrides))
    return await provider.redeem(flow, callback or {"state": flow["state"], "code": "the-code"})


# --------------------------------------------------------------------------
# The happy path
# --------------------------------------------------------------------------
async def test_a_sign_in_yields_the_issuer_and_subject(idp):
    identity = await _sign_in(idp, _provider(idp))

    assert (identity.issuer, identity.subject, identity.provider) == (ISSUER, "f2b1c0de-subject", "oidc")
    assert identity.username == "nina"
    assert identity.email == "nina@example.com"
    assert identity.groups == ("staff",)


async def test_the_authorization_request_uses_pkce_state_and_nonce(idp):
    request, flow = await _start(_provider(idp))

    url = urlparse(request.url)
    params = {k: v[0] for k, v in parse_qs(url.query).items()}
    assert request.url.startswith(idp.metadata["authorization_endpoint"])
    assert params["response_type"] == "code"
    assert params["client_id"] == CLIENT_ID
    assert params["redirect_uri"] == REDIRECT
    assert "openid" in params["scope"].split()
    assert params["state"] == flow["state"] == request.state
    assert params["nonce"] == flow["nonce"]
    assert params["code_challenge_method"] == "S256"
    expected = base64.urlsafe_b64encode(hashlib.sha256(flow["code_verifier"].encode()).digest()).rstrip(b"=").decode()
    assert params["code_challenge"] == expected
    # The verifier never leaves in the browser redirect.
    assert flow["code_verifier"] not in request.url
    assert "prompt" not in params


async def test_the_code_is_redeemed_with_the_verifier_and_basic_auth(idp):
    await _sign_in(idp, _provider(idp))

    (request,) = idp.token_requests
    form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
    assert form["grant_type"] == "authorization_code"
    assert form["code"] == "the-code"
    assert form["redirect_uri"] == REDIRECT
    assert form["code_verifier"]
    assert "client_secret" not in form
    expected = base64.b64encode(f"{CLIENT_ID}:client-secret".encode()).decode()
    assert request.headers["authorization"] == f"Basic {expected}"


async def test_client_secret_post_sends_the_secret_in_the_body(idp):
    await _sign_in(idp, _provider(idp, OIDC_TOKEN_AUTH_METHOD="client_secret_post"))

    (request,) = idp.token_requests
    form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
    assert (form["client_id"], form["client_secret"]) == (CLIENT_ID, "client-secret")
    assert "authorization" not in request.headers


async def test_an_unverified_email_is_dropped(idp):
    identity = await _sign_in(idp, _provider(idp), email_verified=False)
    assert identity.email is None
    assert identity.username == "nina"


async def test_groups_come_from_the_configured_claim(idp):
    provider = _provider(idp, OIDC_GROUPS_CLAIM="roles", OIDC_ALLOWED_GROUPS="admins")
    identity = await _sign_in(idp, provider, roles="admins readers")
    assert identity.groups == ("admins", "readers")


async def test_a_groups_claim_given_as_an_object_counts_by_its_keys(idp):
    # Zitadel's project roles: {"<role>": {"<org id>": "<org domain>"}}.
    claim = "urn:zitadel:iam:org:project:roles"
    provider = _provider(idp, OIDC_GROUPS_CLAIM=claim, OIDC_ALLOWED_GROUPS="admins")
    identity = await _sign_in(idp, provider, **{claim: {"admins": {"1": "org.example"}, "readers": {"1": "org.example"}}})
    assert identity.groups == ("admins", "readers")


# --------------------------------------------------------------------------
# What is refused
# --------------------------------------------------------------------------
async def test_a_user_outside_the_allowed_groups_is_denied(idp):
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, _provider(idp, OIDC_ALLOWED_GROUPS="admins"))


@pytest.mark.parametrize(
    "overrides",
    [
        {"iss": "https://evil.example.com"},
        {"aud": "someone-else"},
        {"aud": [CLIENT_ID, "someone-else"]},  # several audiences and no azp for us
        {"nonce": "a-replayed-nonce"},
        {"nonce": None},
        {"exp": int(time.time()) - 3600},
        {"sub": None},
    ],
)
async def test_an_id_token_that_is_not_for_this_sign_in_is_refused(idp, overrides):
    with pytest.raises(IdentityError):
        await _sign_in(idp, _provider(idp), **overrides)


async def test_several_audiences_are_accepted_when_azp_is_us(idp):
    identity = await _sign_in(idp, _provider(idp), aud=[CLIENT_ID, "api"], azp=CLIENT_ID)
    assert identity.subject == "f2b1c0de-subject"


async def test_a_token_signed_with_an_unpublished_key_is_refused(idp):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    idp.id_token = _sign(_claims(flow), key=_ROGUE_KEY, kid="k1")
    with pytest.raises(IdentityError):
        await provider.redeem(flow, {"state": flow["state"], "code": "c"})


async def test_hmac_signed_with_our_client_secret_is_refused(idp):
    # The classic confusion: an HS256 token "signed" with the shared client secret.
    provider = _provider(idp)
    _request, flow = await _start(provider)
    idp.id_token = jwt.encode(_claims(flow), "client-secret" * 3, algorithm="HS256", headers={"kid": "k1"})
    with pytest.raises(IdentityError, match="signature algorithm"):
        await provider.redeem(flow, {"state": flow["state"], "code": "c"})


async def test_an_unsigned_token_is_refused(idp):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    idp.id_token = jwt.encode(_claims(flow), None, algorithm="none")
    with pytest.raises(IdentityError):
        await provider.redeem(flow, {"state": flow["state"], "code": "c"})


async def test_a_rotated_key_is_fetched_once(idp):
    provider = _provider(idp)
    await _sign_in(idp, provider)
    assert idp.jwks_fetches == 1

    # The IdP rotates: a new kid appears. One refetch picks it up.
    rotated = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    idp.jwks = {"keys": [_jwk(_IDP_KEY, "k1"), _jwk(rotated, "k2")]}
    provider._jwks_at -= 120  # past the refetch floor
    _request, flow = await _start(provider)
    idp.id_token = _sign(_claims(flow), key=rotated, kid="k2")
    identity = await provider.redeem(flow, {"state": flow["state"], "code": "c"})

    assert identity.subject == "f2b1c0de-subject"
    assert idp.jwks_fetches == 2


async def test_an_unknown_kid_cannot_force_a_refetch_storm(idp):
    provider = _provider(idp)
    await _sign_in(idp, provider)
    for _ in range(3):
        _request, flow = await _start(provider)
        idp.id_token = _sign(_claims(flow), kid="unknown")
        with pytest.raises(IdentityError):
            await provider.redeem(flow, {"state": flow["state"], "code": "c"})
    # Within the floor, an unknown kid never refetches.
    assert idp.jwks_fetches == 1


async def test_a_callback_with_another_state_is_refused(idp):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    with pytest.raises(IdentityError, match="state"):
        await provider.redeem(flow, {"state": "someone-elses", "code": "c"})
    assert idp.token_requests == []


async def test_a_callback_from_another_issuer_is_refused(idp):
    # RFC 9207: the mix-up defence.
    provider = _provider(idp)
    _request, flow = await _start(provider)
    with pytest.raises(IdentityError, match="another issuer"):
        await provider.redeem(flow, {"state": flow["state"], "code": "c", "iss": "https://evil.example.com"})
    assert idp.token_requests == []


async def test_an_idp_error_is_reported_by_code_only(idp):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    with pytest.raises(IdentityError) as info:
        await provider.redeem(flow, {"state": flow["state"], "error": "access_denied", "error_description": "secret detail"})
    assert "secret detail" not in str(info.value)


async def test_a_failed_token_exchange_is_refused_without_its_description(idp):
    idp.token_status = 400
    provider = _provider(idp)
    _request, flow = await _start(provider)
    with pytest.raises(IdentityError) as info:
        await provider.redeem(flow, {"state": flow["state"], "code": "c"})
    assert "code-hint" not in str(info.value)


async def test_a_discovery_document_for_another_issuer_is_refused(idp):
    idp.metadata["issuer"] = "https://evil.example.com"
    with pytest.raises(IdentityError, match="different issuer"):
        await _start(_provider(idp))


async def test_a_plain_http_endpoint_is_refused(idp):
    idp.metadata["token_endpoint"] = "http://idp.example.com/token"
    with pytest.raises(IdentityError, match="https"):
        await _start(_provider(idp))


def test_an_unconfigured_provider_cannot_be_built():
    with pytest.raises(IdentityDisabledError):
        OidcProvider(OidcSettings(_env_file=None))


# --------------------------------------------------------------------------
# Re-authentication
# --------------------------------------------------------------------------
async def test_a_reauthentication_asks_for_the_credentials_again(idp):
    request, _flow = await _start(_provider(idp), force_login=True)
    params = {k: v[0] for k, v in parse_qs(urlparse(request.url).query).items()}
    assert (params["prompt"], params["max_age"]) == ("login", str(REAUTH_MAX_AGE_SECONDS))


async def test_an_idp_that_rejects_prompt_login_gets_max_age_alone(idp):
    # Google refuses prompt=login; max_age plus the auth_time check still prove it.
    request, _flow = await _start(_provider(idp, OIDC_REAUTH_PROMPT="omit"), force_login=True)
    params = {k: v[0] for k, v in parse_qs(urlparse(request.url).query).items()}
    assert "prompt" not in params and params["max_age"] == str(REAUTH_MAX_AGE_SECONDS)


async def test_an_ordinary_sign_in_asks_for_the_credentials_only_when_told_to(idp):
    """Oracle: the console shares our domain, so its open session must not sign anyone in."""
    async def params(**overrides):
        request, _flow = await _start(_provider(idp, **overrides))
        return {k: v[0] for k, v in parse_qs(urlparse(request.url).query).items()}

    assert "prompt" not in await params()
    assert "prompt" not in await params(OIDC_ALWAYS_ASK_LOGIN="")
    asked = await params(OIDC_ALWAYS_ASK_LOGIN="true")
    assert asked["prompt"] == "login" and "max_age" not in asked


# --------------------------------------------------------------------------
# The account choice (test_account_choice.py walks through all of it)
# --------------------------------------------------------------------------
SIGNED_OUT = "https://agents.example.com/api/v1/auth/oidc/signed-out"


async def test_a_silent_request_shows_no_page_and_the_form_always_asks(idp):
    provider = _provider(idp, OIDC_POST_LOGOUT_REDIRECT_URI=SIGNED_OUT)
    silent = await provider.authorization_request(REDIRECT, force_login=False, silent=True)
    form = await provider.authorization_request(REDIRECT, force_login=False)
    assert parse_qs(urlparse(silent.url).query)["prompt"] == ["none"]
    assert parse_qs(urlparse(form.url).query)["prompt"] == ["login"]


@pytest.mark.parametrize("error", ["login_required", "interaction_required", "account_selection_required"])
async def test_nobody_signed_in_is_an_answer_and_any_other_error_is_not(idp, error):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    assert await provider.open_session(flow, {"state": flow["state"], "error": error}) is None
    with pytest.raises(IdentityError):
        await provider.open_session(flow, {"state": flow["state"], "error": "server_error"})


@pytest.mark.parametrize(("groups", "allowed"), [(["staff"], True), (["others"], False)])
async def test_an_open_session_is_named_even_without_access(idp, groups, allowed):
    provider = _provider(idp)
    _request, flow = await _start(provider)
    idp.id_token = _sign(_claims(flow, groups=groups))
    session = await provider.open_session(flow, {"state": flow["state"], "code": "c"})
    assert (session.identity.subject, session.allowed) == ("f2b1c0de-subject", allowed)
    # The token never shows up in a log line that prints the object.
    assert idp.id_token not in repr(session)


async def test_the_sign_out_address_names_the_session_and_the_way_back(idp):
    idp.metadata["end_session_endpoint"] = f"{ISSUER}/userlogout"
    url = await _provider(idp, OIDC_POST_LOGOUT_REDIRECT_URI=SIGNED_OUT).sign_out_url("the-token")
    assert url.startswith(f"{ISSUER}/userlogout?")
    assert parse_qs(urlparse(url).query) == {"post_logout_redirect_uri": [SIGNED_OUT], "id_token_hint": ["the-token"]}


@pytest.mark.parametrize("endpoint", [None, "http://idp.example.com/logout"])
async def test_a_provider_without_a_safe_sign_out_is_refused(idp, endpoint):
    if endpoint:
        idp.metadata["end_session_endpoint"] = endpoint
    with pytest.raises(IdentityError):
        await _provider(idp, OIDC_POST_LOGOUT_REDIRECT_URI=SIGNED_OUT).sign_out_url("the-token")


async def test_a_fresh_reauthentication_is_accepted(idp):
    identity = await _sign_in(idp, _provider(idp), force_login=True, auth_time=int(time.time()) - 5)
    assert identity.subject == "f2b1c0de-subject"


@pytest.mark.parametrize("auth_time", [None, int(time.time()) - 3600])
async def test_a_reauthentication_riding_an_old_session_is_refused(idp, auth_time):
    with pytest.raises(IdentityError, match="re-authentication"):
        await _sign_in(idp, _provider(idp), force_login=True, auth_time=auth_time)


# --- access by email (IdPs with no groups claim, such as Google) ------------


async def test_an_allowed_verified_email_or_domain_lets_the_person_in(idp):
    for rule in ("nina@example.com", "@example.com", "other@x.org, @EXAMPLE.com"):
        provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS=rule)
        identity = await _sign_in(idp, provider, groups=[])
        assert identity.email == "nina@example.com"


async def test_an_unverified_email_never_matches_the_allow_list(idp):
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="@example.com")
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, provider, email_verified=False, groups=[])
    # Cognito's string form counts as verified.
    identity = await _sign_in(idp, _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="@example.com"),
                              email_verified="true", groups=[])
    assert identity.email == "nina@example.com"


async def test_an_email_outside_the_list_is_refused_unless_a_group_matches(idp):
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="@other.org")
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, provider)
    both = _provider(idp, OIDC_ALLOWED_GROUPS="staff", OIDC_ALLOWED_EMAILS="@other.org")
    assert (await _sign_in(idp, both)).email == "nina@example.com"


def test_an_idp_with_no_access_rule_is_reported_missing():
    cfg = _settings(OIDC_ALLOWED_GROUPS="")
    assert cfg.missing == ["OIDC_ALLOWED_GROUPS, OIDC_ALLOWED_EMAILS or OIDC_ACCESS_BY_IDP"]
    assert _settings(OIDC_ALLOWED_GROUPS="", OIDC_ACCESS_BY_IDP="").missing == cfg.missing


async def test_access_by_idp_lets_in_whoever_the_idp_issued_a_token_to(idp):
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ACCESS_BY_IDP="true")
    assert provider._cfg.missing == []
    identity = await _sign_in(idp, provider, groups=None)
    assert identity.email == "nina@example.com"


async def test_access_by_idp_still_honours_a_list_set_beside_it(idp):
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="@other.org", OIDC_ACCESS_BY_IDP="true")
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, provider)
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, _provider(idp, OIDC_ALLOWED_GROUPS="admins", OIDC_ACCESS_BY_IDP="true"))


def test_a_malformed_allowed_email_is_refused():
    for bad in ("example.com", "a@b@c.com", "@localhost"):
        with pytest.raises(ValueError):
            _settings(OIDC_ALLOWED_EMAILS=bad)


async def test_a_separate_discovery_url_still_must_name_the_issuer(idp):
    url = "https://domain.example/.well-known/openid-configuration"
    seen: list[str] = []
    real = idp.handler

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(str(request.url))
        if str(request.url) == url:
            return httpx.Response(200, json=idp.metadata)
        return real(request)

    idp.handler = handler
    provider = _provider(idp, OIDC_DISCOVERY_URL=url)
    assert (await _sign_in(idp, provider)).email == "nina@example.com"
    assert url in seen and f"{ISSUER}/.well-known/openid-configuration" not in seen

    idp.metadata = {**idp.metadata, "issuer": "https://someone-else.example"}
    with pytest.raises(IdentityError):
        await _sign_in(idp, _provider(idp, OIDC_DISCOVERY_URL=url))


# --------------------------------------------------------------------------
# UserInfo: IdPs whose id_token carries no email or groups (OCI Identity Domains)
# --------------------------------------------------------------------------
_BARE = {"email": None, "email_verified": None, "groups": None, "preferred_username": None}


async def test_userinfo_is_not_asked_when_the_id_token_has_the_claims(idp):
    await _sign_in(idp, _provider(idp))
    assert idp.userinfo_requests == []


async def test_a_verified_email_from_userinfo_lets_the_user_in(idp):
    idp.userinfo = {"sub": "f2b1c0de-subject", "email": "Nina@Example.com", "email_verified": True}
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="nina@example.com")
    identity = await _sign_in(idp, provider, **_BARE)
    assert identity.email == "nina@example.com"
    assert idp.userinfo_requests[0].headers["Authorization"] == "Bearer at"


async def test_groups_from_userinfo_are_enforced(idp):
    idp.userinfo = {"sub": "f2b1c0de-subject", "groups": ["staff"]}
    identity = await _sign_in(idp, _provider(idp), **_BARE)
    assert identity.groups == ("staff",)


async def test_an_unverified_email_from_userinfo_is_denied(idp):
    idp.userinfo = {"sub": "f2b1c0de-subject", "email": "nina@example.com", "email_verified": False}
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="nina@example.com")
    with pytest.raises(IdentityAccessDeniedError):
        await _sign_in(idp, provider, **_BARE)


async def test_userinfo_for_another_subject_is_refused(idp):
    idp.userinfo = {"sub": "someone-else", "email": "nina@example.com", "email_verified": True}
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="nina@example.com")
    with pytest.raises(IdentityError, match="subject"):
        await _sign_in(idp, provider, **_BARE)


async def test_an_unreachable_userinfo_refuses_the_sign_in(idp):
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ALLOWED_EMAILS="nina@example.com")
    with pytest.raises(IdentityError, match="userinfo"):
        await _sign_in(idp, provider, **_BARE)


async def test_access_by_idp_reads_the_email_from_userinfo(idp):
    idp.userinfo = {"sub": "f2b1c0de-subject", "email": "Nina@Example.com", "email_verified": True}
    provider = _provider(idp, OIDC_ALLOWED_GROUPS="", OIDC_ACCESS_BY_IDP="true")
    assert (await _sign_in(idp, provider, **_BARE)).email == "nina@example.com"


async def test_userinfo_never_overrides_the_id_token(idp):
    idp.userinfo = {"sub": "f2b1c0de-subject", "email": "evil@example.com", "email_verified": True, "groups": ["staff"]}
    identity = await _sign_in(idp, _provider(idp), groups=None)
    assert identity.email == "nina@example.com"
