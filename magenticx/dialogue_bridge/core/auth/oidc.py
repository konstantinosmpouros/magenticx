"""The OpenID Connect sign-in flow, the same for every identity provider.

The bridge federates *identity* to an IdP but keeps issuing its own session
JWTs. Which IdP is configuration (``IDENTITY_PROVIDER``): the vendor part —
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
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
from dataclasses import dataclass

import redis.asyncio as aioredis
from redis.exceptions import RedisError

from core.cache import create_redis_client
from core.logging import get_logger
from core.vendors.identity import factory as identity_factory
from core.vendors.identity.base import AuthIdentity, IdentityError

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
# The SHA-256 of the browser binding a sign-in was started with, keyed by the flow state.
_BIND_KEY_PREFIX = "auth:oidc:bind:"
#: How long a started sign-in (and its browser binding cookie) stays valid.
OIDC_FLOW_TTL_SECONDS = _FLOW_TTL_SECONDS


def _binding_digest(binding: str) -> str:
    return hashlib.sha256(binding.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ReauthPurpose:
    """Why a re-authentication was started, and whether it runs in a popup.

    ``purpose`` is one of :data:`REAUTH_PURPOSES`; ``popup`` makes the callback
    land on the small page that tells the opener and closes itself.
    """

    purpose: str
    popup: bool = False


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


# ---------------------------------------------------------------------------
# Flow
# ---------------------------------------------------------------------------
async def begin_login(
    redirect_uri: str,
    *,
    binding: str,
    park: bool = False,
    reauth_user_id: str | None = None,
    reauth_purpose: ReauthPurpose | None = None,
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
    cookie; only its hash is stored (:func:`consume_login_binding`)."""
    if not binding:
        raise IdentityError("A sign-in must be bound to the browser that starts it.")
    if reauth_purpose is not None and (not reauth_user_id or reauth_purpose.purpose not in REAUTH_PURPOSES):
        raise IdentityError("Only a re-authentication may name a purpose, and only a known one.")
    request = await identity_factory.get_identity_provider().authorization_request(
        redirect_uri, force_login=bool(reauth_user_id)
    )
    state = request.state
    client = await _get_redis()
    await client.set(f"{_FLOW_KEY_PREFIX}{state}", json.dumps(request.flow), ex=_FLOW_TTL_SECONDS)
    await client.set(f"{_BIND_KEY_PREFIX}{state}", _binding_digest(binding), ex=_FLOW_TTL_SECONDS)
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
    return hmac.compare_digest(expected, _binding_digest(binding))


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


async def complete_login(auth_response: dict) -> AuthIdentity:
    """Validate the callback: consume the stored flow by ``state`` and let the
    identity provider redeem the code and verify the ``id_token`` (signature,
    iss, aud, nonce, exp) and group membership. Returns the normalized identity."""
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
    flow = json.loads(raw)
    return await identity_factory.get_identity_provider().redeem(flow, auth_response)
