"""Handing a finished sign-in to the mobile app (RFC 8252 + PKCE).

An app cannot take part in the web sign-in directly: identity providers refuse
embedded web views, and the phone's browser does not share its cookies with the
app. So the sign-in itself runs unchanged in the phone's browser, and ends with
a **one-time code** on an address that opens the app. The app trades the code
for its own session.

The address the browser is sent to can be seen, and on a phone even claimed, by
someone else, so the code alone is worth nothing: it only works together with
the **verifier**, a random value that never left the app and whose SHA-256 (the
challenge) was given when the sign-in started.

Redis holds the SHA-256 of the code, never the code, and never a token: the
session is minted when the code is redeemed. Everything here fails closed.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from dataclasses import dataclass

from redis.exceptions import RedisError

from core.auth.oidc import AppLogin, get_flow_redis
from core.logging import get_logger

logger = get_logger(__name__)

_CODE_KEY_PREFIX = "auth:app:code:"
#: The app opens as soon as the browser is sent to it, so a minute is ample.
APP_CODE_TTL_SECONDS = 60


class AppCodeError(Exception):
    """The code cannot be redeemed. One error for every reason: the caller learns nothing from it."""


@dataclass(frozen=True)
class RedeemedCode:
    """Who signed in, and when their code was issued (epoch seconds)."""

    user_id: str
    issued_at: int


def _code_key(code: str) -> str:
    return f"{_CODE_KEY_PREFIX}{hashlib.sha256(code.encode('utf-8')).hexdigest()}"


def _challenge_of(verifier: str) -> str:
    """The S256 challenge of a verifier (RFC 7636 § 4.2)."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


async def issue_app_code(user_id: str, login: AppLogin) -> str:
    """A one-time code for the app that started ``login``. Raises :class:`AppCodeError` without Redis."""
    code = secrets.token_urlsafe(32)
    record = json.dumps({"user_id": user_id, "challenge": login.challenge, "iat": int(time.time())})
    try:
        await (await get_flow_redis()).set(_code_key(code), record, ex=APP_CODE_TTL_SECONDS)
    except (RedisError, OSError) as exc:
        logger.error("app_code_store_failed", "Could not store the app's sign-in code",
                     failure_reason="app_code_unavailable")
        raise AppCodeError("The sign-in code could not be stored.") from exc
    return code


async def redeem_app_code(code: str, verifier: str) -> RedeemedCode:
    """Spend a code. It is taken out before the verifier is checked, so a wrong guess ends it too."""
    try:
        raw = await (await get_flow_redis()).getdel(_code_key(code))
    except (RedisError, OSError) as exc:
        raise AppCodeError("The sign-in code could not be read.") from exc
    if raw is None:
        raise AppCodeError("Unknown, used or expired code.")
    record = json.loads(raw)
    if not hmac.compare_digest(record["challenge"], _challenge_of(verifier)):
        raise AppCodeError("The code was issued to another app.")
    return RedeemedCode(user_id=record["user_id"], issued_at=record["iat"])


__all__ = ["APP_CODE_TTL_SECONDS", "AppCodeError", "RedeemedCode", "issue_app_code", "redeem_app_code"]
