"""The account choice: which account of the identity provider to enter with.

An IdP may keep its own session in the browser, opened for something else: the
Oracle Cloud console shares our app's identity domain. Oracle has no account
picker (it rejects ``prompt=select_account``), and while a session is open it
refuses another person's password. So the sign-in asks itself:

1. ``check``: a silent request asks the IdP who is signed in. Nobody: the IdP's form.
2. Somebody: the browser lands on our sign-in page with the id of a stored
   :class:`Choice`, and the page asks "this account, or another?".
3. This account: a second silent request signs it in (``enter``), if the IdP still
   names the same one. The IdP's session stays as it is.
4. Another: a silent request gets a fresh id_token (``sign_out``), the browser ends
   the IdP's session with it, comes back and gets the IdP's form.

Nobody is ever signed in on an open session without choosing it. A **link** never
enters silently even then: the chosen account proves its password at the form.

A choice is kept in Redis for ten minutes, works once and only in the browser that
started the sign-in (its binding, as for the callback). It names the account but
holds no token: the id_token is used the moment it arrives.
"""
from __future__ import annotations

import hmac
import json
import secrets
from dataclasses import asdict, dataclass

from redis.exceptions import RedisError

from core.auth.oidc import OIDC_FLOW_TTL_SECONDS, AppLogin, binding_digest, get_flow_redis
from core.vendors.identity.base import AuthIdentity, IdentityError

_CHOICE_KEY_PREFIX = "auth:oidc:choice:"
_SIGNED_OUT_KEY_PREFIX = "auth:oidc:signed_out:"


@dataclass(frozen=True)
class SignInIntent:
    """What the sign-in is for, carried from step to step (``core.auth.oidc.begin_login``)."""

    provider: str
    park: bool = False
    link_user_id: str | None = None
    app_login: AppLogin | None = None


@dataclass(frozen=True)
class Choice:
    """An open question: enter with this account, or with another?

    ``subject`` is ``None`` when the IdP would not say who is signed in.
    """

    intent: SignInIntent
    subject: str | None = None
    name: str | None = None
    email: str | None = None


def _load(raw: dict) -> SignInIntent:
    app = raw.get("app_login")
    return SignInIntent(**{**raw, "app_login": AppLogin(**app) if app else None})


async def ask_for_account(intent: SignInIntent, identity: AuthIdentity | None, binding: str) -> str:
    """Store the question and return its id, for the sign-in page's address."""
    choice_id = secrets.token_urlsafe(32)
    name = (identity.claims or {}).get("name") if identity else None
    record = {
        "binding": binding_digest(binding),
        "intent": asdict(intent),
        "subject": identity.subject if identity else None,
        "name": name or (identity.username if identity else None),
        "email": identity.email if identity else None,
    }
    try:
        client = await get_flow_redis()
        await client.set(f"{_CHOICE_KEY_PREFIX}{choice_id}", json.dumps(record), ex=OIDC_FLOW_TTL_SECONDS)
    except (RedisError, OSError) as exc:
        raise IdentityError("The account choice could not be stored.") from exc
    return choice_id


async def read_choice(choice_id: str, binding: str | None, *, consume: bool = False) -> Choice | None:
    """The question ``choice_id``, if this browser is the one it was asked in.

    ``consume`` answers it: it can be answered once. Fails closed on everything else.
    """
    if not binding:
        return None
    key = f"{_CHOICE_KEY_PREFIX}{choice_id}"
    try:
        client = await get_flow_redis()
        raw = await client.get(key)
        record = json.loads(raw) if raw else None
        if record is None or not hmac.compare_digest(record["binding"], binding_digest(binding)):
            return None
        if consume and not await client.delete(key):
            return None  # answered by another request in the meantime
    except (RedisError, OSError):
        return None
    return Choice(
        intent=_load(record["intent"]), subject=record["subject"], name=record["name"], email=record["email"]
    )


async def expect_sign_out(intent: SignInIntent, binding: str) -> None:
    """Remember what to go on with when the browser returns from the IdP's sign-out.

    Kept by the browser's binding, not by a state: the address the IdP returns to is
    registered there word for word, so it carries nothing of ours.
    """
    try:
        client = await get_flow_redis()
        await client.set(
            f"{_SIGNED_OUT_KEY_PREFIX}{binding_digest(binding)}", json.dumps(asdict(intent)), ex=OIDC_FLOW_TTL_SECONDS
        )
    except (RedisError, OSError) as exc:
        raise IdentityError("The sign-out could not be prepared.") from exc


async def consume_sign_out(binding: str | None) -> SignInIntent | None:
    """The sign-in that waits for this browser's return from the IdP's sign-out. Single use."""
    if not binding:
        return None
    try:
        raw = await (await get_flow_redis()).getdel(f"{_SIGNED_OUT_KEY_PREFIX}{binding_digest(binding)}")
    except (RedisError, OSError):
        return None
    return _load(json.loads(raw)) if raw else None
