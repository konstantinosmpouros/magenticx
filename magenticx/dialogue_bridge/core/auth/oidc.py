"""The OpenID Connect sign-in flow, the same for every identity provider.

The bridge federates *identity* to an IdP but keeps issuing its own session
JWTs. Which IdPs is configuration (``IDENTITY_PROVIDERS``): the vendor part —
building the authorization request and redeeming the callback into a verified
:class:`~core.vendors.identity.base.AuthIdentity` — lives in
``core.vendors.identity``. This module owns everything around it, which no IdP
changes: the auth router feeds the identity into ``upsert_user_from_identity`` +
``finalize_login``. This is the platform's only sign-in (plan 29 removed
username/password). Nothing here touches the session-token layer.

The per-login ``state``/``nonce``/PKCE material is held in the provider's
"flow" dict, stored single-use in Redis keyed by ``state`` (10-min TTL). That is
the replay defense for the redirect: a callback whose ``state`` is
unknown/expired, or already consumed, is rejected.

A valid ``state`` alone does not prove *this browser* started the sign-in: an
attacker could start one, stop before their own callback and send that link to
a victim, who would then be signed in to the attacker's account (login CSRF).
So every sign-in is also **bound to the browser**: ``/oidc/login`` sets a random
binding cookie and its SHA-256 is stored against the state; the callback must
present the matching cookie (:func:`consume_login_binding`, constant-time, single
use) before the code is redeemed.

A re-authentication may name a **purpose** (plan 46: ``secrets``, the fresh
sign-in that opens the secret-management window) and ask to finish in a popup.
Both ride server-side against the same single-use state
(:func:`consume_reauth_purpose`), like the user id the re-authentication is for.

Several IdPs may be configured (``IDENTITY_PROVIDERS``). The one a sign-in
started with is stored **inside** the flow record, so the callback redeems the
code with that same IdP and no other (an IdP mix-up is impossible: a state is
only ever redeemed where it was issued). A **link** — a signed-in person adding
another sign-in method to their account — rides in the flow record too, so it
fails closed with it: a callback whose record is gone is refused, never
completed as an ordinary sign-in.

Some IdPs have no account picker of their own (Oracle). A sign-in there takes
**steps** (:data:`Step`), each its own flow with its own state: first it asks the
IdP silently who is signed in, and only what the person then chooses leads on
(``core.auth.account_choice``). A silent step never signs anyone in by itself.

A sign-in may be started by the **mobile app** (:class:`AppLogin`). It runs the
same way, and the callback then opens the app instead of setting cookies
(``core.auth.app_sign_in``).
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from dataclasses import dataclass
from typing import Literal

import redis.asyncio as aioredis
from redis.exceptions import RedisError

from core.cache import create_redis_client
from core.logging import get_logger
from core.vendors.identity import factory as identity_factory
from core.vendors.identity.base import AuthIdentity, IdentityAccessDeniedError, IdentityError, OpenSession

logger = get_logger(__name__)

_FLOW_KEY_PREFIX = "auth:oidc:flow:"
_FLOW_TTL_SECONDS = 600  # 10 minutes to complete the redirect round-trip
# "Add another account" has to survive the redirect round-trip: the callback is
# a fresh GET from the IdP carrying none of our own query, so the intent is
# parked server-side against the same single-use state.
_PARK_KEY_PREFIX = "auth:oidc:park:"
# Which user a re-authentication (plan 32) was started for, keyed by the flow state.
_REAUTH_KEY_PREFIX = "auth:oidc:reauth:"
# What a re-authentication is for (plan 46) and whether it ends in a popup, keyed by the flow state.
_REAUTH_PURPOSE_KEY_PREFIX = "auth:oidc:reauth_purpose:"
#: Purposes a re-authentication may name. Anything else is refused at the start
#: and ignored if it were ever read back.
REAUTH_PURPOSES = frozenset({"secrets"})
# Which app a sign-in was started from, and its PKCE challenge, keyed by the flow state.
_APP_KEY_PREFIX = "auth:oidc:app:"
# The SHA-256 of the browser binding a sign-in was started with, keyed by the flow state.
_BIND_KEY_PREFIX = "auth:oidc:bind:"
#: What one round trip to the IdP is for. ``form``: the person signs in there.
#: The others are silent (``prompt=none``): ``check`` asks who is signed in,
#: ``enter`` signs in the account the person chose, ``sign_out`` gets the
#: id_token the IdP's sign-out needs.
Step = Literal["form", "check", "enter", "sign_out"]
#: How long a started sign-in (and its browser binding cookie) stays valid.
OIDC_FLOW_TTL_SECONDS = _FLOW_TTL_SECONDS


def binding_digest(binding: str) -> str:
    return hashlib.sha256(binding.encode("utf-8")).hexdigest()


class LinkRedeemError(IdentityError):
    """A **link** callback whose identity could not be verified.

    Raised instead of the provider's own error only for a link, so the
    callback lands the still-signed-in person back in the app with a reason
    rather than on the login page. ``denied`` is set when the IdP's account is
    not allowed to sign in here (group gate).
    """

    def __init__(self, message: str, *, denied: bool) -> None:
        super().__init__(message)
        self.denied = denied


@dataclass(frozen=True)
class CompletedLogin:
    """A redeemed callback: who signed in, with which IdP, and whether it was a link.

    ``link_user_id`` is the account a "link a sign-in method" flow was started
    by; ``None`` for every other sign-in.
    """

    identity: AuthIdentity
    provider: str
    link_user_id: str | None = None


@dataclass(frozen=True)
class SilentAnswer:
    """What a silent step found out. It signs nobody in.

    ``session`` is ``None`` when nobody is signed in at the IdP. ``refused`` is set
    when the IdP answered neither: a session may be open, but it will not say whose.
    """

    step: Step
    provider: str
    session: OpenSession | None = None
    refused: bool = False
    link_user_id: str | None = None


@dataclass(frozen=True)
class ReauthPurpose:
    """Why a re-authentication was started, and whether it runs in a popup.

    ``purpose`` is one of :data:`REAUTH_PURPOSES`; ``popup`` makes the callback
    land on the small page that tells the opener and closes itself.
    """

    purpose: str
    popup: bool = False


@dataclass(frozen=True)
class AppLogin:
    """A sign-in started by the mobile app.

    ``app`` names one of the configured return addresses
    (``APP_SIGN_IN_RETURNS``), never an address itself. ``challenge`` is the
    SHA-256 of the app's own secret, which it shows when it collects the session.
    """

    app: str
    challenge: str


# ---------------------------------------------------------------------------
# Redis-backed single-use flow store
# ---------------------------------------------------------------------------
_redis: aioredis.Redis | None = None
_redis_lock = asyncio.Lock()


async def _get_redis() -> aioredis.Redis:
    global _redis
    if _redis is not None:
        return _redis
    async with _redis_lock:
        if _redis is None:
            _redis = create_redis_client()
    return _redis


async def get_flow_redis() -> aioredis.Redis:
    """The flow store's client, for the app's one-time codes (``core.auth.app_sign_in``)."""
    return await _get_redis()


# ---------------------------------------------------------------------------
# Flow
# ---------------------------------------------------------------------------
async def begin_login(
    redirect_uri: str,
    *,
    binding: str,
    provider: str | None = None,
    park: bool = False,
    reauth_user_id: str | None = None,
    reauth_purpose: ReauthPurpose | None = None,
    link_user_id: str | None = None,
    app_login: AppLogin | None = None,
    step: Step | None = None,
    expected_subject: str | None = None,
) -> str:
    """Start the auth-code flow: build the IdP's authorize URL, persist the flow
    (state/nonce/PKCE) single-use in Redis, and return the URL to redirect to.

    ``park`` records that this sign-in should *add* an account rather than replace
    the current one; :func:`consume_park_intent` reads it back in the callback.

    ``reauth_user_id`` makes it a re-authentication (plan 32): the IdP is asked
    for the credentials again (``prompt=login``, no silent single sign-on), and
    the callback must resolve to this same user — :func:`consume_reauth_intent`.

    ``reauth_purpose`` (re-authentications only) records what the fresh sign-in
    is for — :func:`consume_reauth_purpose`.

    ``binding`` is the random value the router puts in this browser's binding
    cookie; only its hash is stored (:func:`consume_login_binding`).

    ``provider`` is the configured IdP id (the first listed when ``None``).
    ``link_user_id`` makes it a link: the signed-in account adds this IdP
    identity as another sign-in method. The IdP is asked for fresh credentials,
    so a silent single sign-on can never link an account the person did not
    pick on purpose.

    ``app_login`` marks a sign-in the mobile app started
    (:func:`consume_app_login`). It stands alone: the app has one account and
    no browser session to add to, prove again or link.

    ``step`` is left out by whoever starts a sign-in: it begins with ``check``
    at an IdP that offers the account choice, else with ``form``. A
    re-authentication always goes to the form: it is for the same person.
    ``expected_subject`` (``enter`` only) is the account that was chosen."""
    if not binding:
        raise IdentityError("A sign-in must be bound to the browser that starts it.")
    if reauth_purpose is not None and (not reauth_user_id or reauth_purpose.purpose not in REAUTH_PURPOSES):
        raise IdentityError("Only a re-authentication may name a purpose, and only a known one.")
    if link_user_id and (reauth_user_id or park):
        raise IdentityError("A link is neither a re-authentication nor an added account.")
    if app_login is not None and (reauth_user_id or park or link_user_id):
        raise IdentityError("An app sign-in is only a sign-in.")
    if step == "enter" and (link_user_id or not expected_subject):
        raise IdentityError("Entering silently needs the chosen account, and never links.")
    idp = identity_factory.get_identity_provider(provider)
    if step is None:
        step = "check" if idp.offers_account_choice and not reauth_user_id else "form"
    if step == "form":
        request = await idp.authorization_request(redirect_uri, force_login=bool(reauth_user_id or link_user_id))
    else:
        request = await idp.authorization_request(redirect_uri, force_login=False, silent=True)
    state = request.state
    record = {
        "provider": idp.name,
        "flow": request.flow,
        "link_user_id": link_user_id,
        "step": step,
        "expected_subject": expected_subject,
    }
    client = await _get_redis()
    await client.set(f"{_FLOW_KEY_PREFIX}{state}", json.dumps(record), ex=_FLOW_TTL_SECONDS)
    await client.set(f"{_BIND_KEY_PREFIX}{state}", binding_digest(binding), ex=_FLOW_TTL_SECONDS)
    if app_login is not None:
        await client.set(
            f"{_APP_KEY_PREFIX}{state}",
            json.dumps({"app": app_login.app, "challenge": app_login.challenge}),
            ex=_FLOW_TTL_SECONDS,
        )
    if reauth_user_id:
        await client.set(f"{_REAUTH_KEY_PREFIX}{state}", reauth_user_id, ex=_FLOW_TTL_SECONDS)
        if reauth_purpose is not None:
            await client.set(
                f"{_REAUTH_PURPOSE_KEY_PREFIX}{state}",
                json.dumps({"purpose": reauth_purpose.purpose, "popup": reauth_purpose.popup}),
                ex=_FLOW_TTL_SECONDS,
            )
    elif park:
        await client.set(f"{_PARK_KEY_PREFIX}{state}", "1", ex=_FLOW_TTL_SECONDS)
    return request.url


async def consume_login_binding(state: str | None, binding: str | None) -> bool:
    """Whether this callback comes from the browser that started the sign-in.

    Compares the browser's binding cookie with the hash stored for ``state``
    (constant-time) and deletes the stored hash either way, so a link can be
    tried once. Fails closed: no state, no cookie, nothing stored, or a Redis
    error all answer ``False`` — the sign-in is refused before the code is
    redeemed.
    """
    if not state:
        return False
    try:
        client = await _get_redis()
        key = f"{_BIND_KEY_PREFIX}{state}"
        stored = await client.get(key)
        if stored is not None:
            await client.delete(key)
    except Exception:
        logger.warning(
            "oidc_login_binding_unavailable",
            "Could not read the sign-in's browser binding; refusing the sign-in",
            failure_reason="binding_unavailable",
        )
        return False
    if stored is None or not binding:
        return False
    expected = stored.decode() if isinstance(stored, bytes) else str(stored)
    return hmac.compare_digest(expected, binding_digest(binding))


async def consume_app_login(state: str | None) -> AppLogin | None:
    """The app a sign-in was started from, or ``None``. Single use.

    A Redis error answers ``None``, as for the other intents: the same outage
    also hides the browser binding, so the callback refuses the sign-in.
    """
    if not state:
        return None
    try:
        raw = await (await _get_redis()).getdel(f"{_APP_KEY_PREFIX}{state}")
    except (RedisError, OSError):
        logger.warning("oidc_app_login_unavailable", "Could not read which app started the sign-in")
        return None
    if raw is None:
        return None
    record = json.loads(raw)
    return AppLogin(app=record["app"], challenge=record["challenge"])


async def consume_reauth_intent(state: str | None) -> str | None:
    """The user a re-authentication was started for, or ``None``. Single use.

    Read-and-delete, like the park intent. A Redis error answers ``None``: the
    callback then completes an ordinary sign-in — which proves only who signed
    in, never that it was the user who asked, so nothing sensitive rides on it.
    """
    if not state:
        return None
    try:
        client = await _get_redis()
        key = f"{_REAUTH_KEY_PREFIX}{state}"
        value = await client.get(key)
        if value is not None:
            await client.delete(key)
    except Exception:
        logger.warning("oidc_reauth_intent_unavailable", "Could not read the re-authentication intent")
        return None
    if value is None:
        return None
    return value.decode() if isinstance(value, bytes) else str(value)


async def consume_reauth_purpose(state: str | None) -> ReauthPurpose | None:
    """What a re-authentication was started for, or ``None``. Single use.

    Read-and-delete, like the re-authentication intent. A Redis error, a
    missing value or anything malformed answers ``None``: the callback then
    grants nothing beyond what a plain re-authentication does, so failing here
    can only withhold the secrets window, never hand it out.
    """
    if not state:
        return None
    try:
        client = await _get_redis()
        key = f"{_REAUTH_PURPOSE_KEY_PREFIX}{state}"
        value = await client.get(key)
        if value is not None:
            await client.delete(key)
    except RedisError:
        logger.warning("oidc_reauth_purpose_unavailable", "Could not read the re-authentication purpose")
        return None
    if value is None:
        return None
    try:
        data = json.loads(value)
    except ValueError:
        return None
    if not isinstance(data, dict) or data.get("purpose") not in REAUTH_PURPOSES:
        return None
    return ReauthPurpose(purpose=data["purpose"], popup=data.get("popup") is True)


async def consume_park_intent(state: str | None) -> bool:
    """Whether this sign-in began as "add another account". Single use.

    Read-and-delete, so a replayed callback cannot park twice. Any Redis error
    answers ``False``: failing to park merely replaces the session, which is the
    pre-existing behaviour, and never leaves the browser in a stranger state.
    """
    if not state:
        return False
    try:
        client = await _get_redis()
        key = f"{_PARK_KEY_PREFIX}{state}"
        value = await client.get(key)
        if value is not None:
            await client.delete(key)
        return value is not None
    except Exception:
        logger.warning(
            "oidc_park_intent_unavailable",
            "Could not read the add-account intent; signing in normally",
        )
        return False


async def is_link_flow(state: str | None) -> bool:
    """Whether ``state`` belongs to a started link, read without consuming the flow.

    Only steers where a refused callback lands (back into the app rather than
    the login page); it never lets a callback proceed. A Redis error answers
    ``False``.
    """
    if not state:
        return False
    try:
        raw = await (await _get_redis()).get(f"{_FLOW_KEY_PREFIX}{state}")
        record = json.loads(raw) if raw else None
    except (RedisError, ValueError):
        return False
    return isinstance(record, dict) and bool(record.get("link_user_id"))


async def complete_login(auth_response: dict) -> CompletedLogin | SilentAnswer:
    """Validate the callback: consume the stored flow by ``state`` and let the
    identity provider that issued it redeem the code and verify the
    ``id_token`` (signature, iss, aud, nonce, exp) and group membership.

    A silent step answers :class:`SilentAnswer`. Only ``enter`` completes a
    sign-in, and only when the IdP names exactly the account that was chosen."""
    state = auth_response.get("state")
    if not state:
        raise IdentityError("Callback is missing the state parameter.")

    client = await _get_redis()
    key = f"{_FLOW_KEY_PREFIX}{state}"
    raw = await client.get(key)
    # Single-use: delete before redemption so a replayed callback can't reuse it.
    await client.delete(key)
    if not raw:
        raise IdentityError("Unknown or expired authorization state.")
    record = json.loads(raw)
    if not isinstance(record, dict) or not isinstance(record.get("flow"), dict):
        raise IdentityError("The stored sign-in flow is malformed.")
    # The IdP the flow was issued by — never one the callback could name.
    raw_link = record.get("link_user_id")
    link_user_id = raw_link if isinstance(raw_link, str) and raw_link else None
    idp = identity_factory.get_identity_provider(record.get("provider"))
    step = record.get("step") or "form"
    if step != "form":
        return await _complete_silent_step(idp, record, step, auth_response, link_user_id)
    try:
        identity = await idp.redeem(record["flow"], auth_response)
    except IdentityAccessDeniedError as exc:
        if link_user_id:
            raise LinkRedeemError(str(exc), denied=True) from exc
        raise
    except IdentityError as exc:
        if link_user_id:
            raise LinkRedeemError(str(exc), denied=False) from exc
        raise
    return CompletedLogin(identity=identity, provider=idp.name, link_user_id=link_user_id)


async def _complete_silent_step(
    idp: identity_factory.IdentityProvider, record: dict, step: Step, auth_response: dict, link_user_id: str | None
) -> CompletedLogin | SilentAnswer:
    """The callback of a silent step (:data:`Step`)."""
    try:
        session = await idp.open_session(record["flow"], auth_response)
    except IdentityError as exc:
        logger.warning(
            "oidc_open_session_unknown", "The identity provider did not say who is signed in",
            failure_reason="open_session_unknown", reason=str(exc)[:160],
        )
        return SilentAnswer(step=step, provider=idp.name, refused=True, link_user_id=link_user_id)
    if step == "enter" and session is not None and session.identity.subject == record.get("expected_subject"):
        if not session.allowed:
            raise IdentityAccessDeniedError("User is not allowed to sign in here.")
        return CompletedLogin(identity=session.identity, provider=idp.name)
    return SilentAnswer(step=step, provider=idp.name, session=session, link_user_id=link_user_id)
