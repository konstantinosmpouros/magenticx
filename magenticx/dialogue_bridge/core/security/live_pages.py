"""The border around a live page: its link, and the headers its files are served with.

A live page is a small website an agent wrote. It is shown inside the app, so
the browser must treat it as a stranger: its scripts run, but they see nothing
of the app and reach nothing outside the page. Two things make it so, and both
live here because they hold whatever the route behind them does.

**The link is the key.** A page is served from ``/v1/pages/live/{token}/…``
with no session: the token (:func:`sign_page_token`) is an HMAC over who may
see which version until when. Its files are asked for by the page itself, from
a sandboxed frame that sends no cookies, so the address has to carry it.

**Every response is sandboxed** (:class:`LivePageBoundary`). The
``Content-Security-Policy`` puts the page in an origin of its own (``sandbox``
without ``allow-same-origin``: no cookie, no storage, no reading of the app)
and lets it load only what the same address serves (``default-src 'none'``,
``connect-src 'none'``). It is set by a middleware, the outermost one, rather
than by the route: a 404, a 405, a 429 or a crash is answered by other code,
and each of them must carry it too. The same middleware takes the cookies off
the request, so nothing behind it can read them, and off the response.

The address is a secret, so it is never logged (:func:`loggable_path`).
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import json
import time
from dataclasses import dataclass

from fastapi import status
from fastapi.responses import JSONResponse
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from core.settings import settings

LIVE_PREFIX = "/v1/pages/live/"

#: How long a page opened now keeps loading its files.
TOKEN_TTL_SECONDS = 8 * 3600
#: Expiries fall on the hour, so a page opened again soon has the same address
#: and the browser already holds its files.
_EXPIRY_STEP_SECONDS = 3600
#: Separates these signatures from everything else signed with the same key.
_PURPOSE = b"magenticx.live-page.v1\n"
_MAX_TOKEN_CHARS = 1024

CONTENT_SECURITY_POLICY = (
    "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'self' 'unsafe-inline'; "
    "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; "
    "font-src 'self' data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; "
    "frame-ancestors 'self'"
)
_HEADERS = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    # The address is a secret: a page must not hand it to a site it links to.
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "geolocation=(), camera=(), microphone=(), payment=(), usb=(), display-capture=()",
}
#: Headers of a request that say who the user is, or where the page runs. None is this route's business.
_IDENTITY_HEADERS = frozenset({b"cookie", b"authorization", b"origin"})


@dataclass(frozen=True)
class PageGrant:
    """What a token allows: this version, for this user, until ``expires_at`` (Unix seconds)."""

    user_id: str
    conversation_id: str
    version_id: str
    expires_at: int


def _signature(body: str) -> bytes:
    secret = settings.session.token_secret.get_secret_value().encode()
    return hmac.new(secret, _PURPOSE + body.encode(), hashlib.sha256).digest()


def _encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def page_grant(user_id: str, conversation_id: str, version_id: str) -> PageGrant:
    """A grant from now: seven to eight hours, ending on the hour."""
    expires_at = (int(time.time()) + TOKEN_TTL_SECONDS) // _EXPIRY_STEP_SECONDS * _EXPIRY_STEP_SECONDS
    return PageGrant(user_id, conversation_id, version_id, expires_at)


def sign_page_token(grant: PageGrant) -> str:
    """The token for a grant: its fields and their signature, safe in a path."""
    fields = [grant.user_id, grant.conversation_id, grant.version_id, grant.expires_at]
    body = _encode(json.dumps(fields, separators=(",", ":")).encode())
    return f"{body}.{_encode(_signature(body))}"


def read_page_token(token: str) -> PageGrant | None:
    """The grant a token carries, or None: not ours, changed, or over.

    The signature is compared in constant time and before anything in the
    token is read.
    """
    body, dot, signature = token.partition(".")
    if not dot or len(token) > _MAX_TOKEN_CHARS or not token.isascii():
        return None
    if not hmac.compare_digest(signature.encode(), _encode(_signature(body)).encode()):
        return None
    try:
        grant = PageGrant(*json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4))))
    except (binascii.Error, ValueError, TypeError):
        return None  # signed by us, so only an older format can get here
    return grant if grant.expires_at > time.time() else None


def loggable_path(path: str) -> str:
    """A request path as the logs may keep it: a live page's address without its token and its file."""
    return f"{LIVE_PREFIX}[REDACTED]" if path.startswith(LIVE_PREFIX) else path


class LivePageBoundary:
    """ASGI middleware that gives every ``/v1/pages/live/`` response its sandbox.

    Added last, so it is outside everything that could answer: the rate limit,
    CORS, the router and the error handlers.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(LIVE_PREFIX):
            await self.app(scope, receive, send)
            return
        scope = {**scope, "headers": [(name, value) for name, value in scope["headers"]
                                      if name.lower() not in _IDENTITY_HEADERS]}
        started = False

        async def bounded(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                del headers["set-cookie"]
                for name, value in _HEADERS.items():
                    headers[name] = value
            await send(message)

        try:
            await self.app(scope, receive, bounded)
        except Exception:
            # Starlette's own 500 is made outside every middleware, so it would
            # leave without the headers. Answer here, then let it be reported.
            if not started:
                await JSONResponse({"detail": "Something went wrong. Please try again."},
                                   status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)(scope, receive, bounded)
            raise


__all__ = ["CONTENT_SECURITY_POLICY", "LIVE_PREFIX", "LivePageBoundary", "PageGrant", "loggable_path",
           "page_grant", "read_page_token", "sign_page_token"]
