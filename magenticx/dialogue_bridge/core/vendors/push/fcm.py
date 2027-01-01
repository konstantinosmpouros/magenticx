"""Google's sender, Firebase Cloud Messaging (HTTP v1).

Google takes a message from the service account ``FCM_SERVICE_ACCOUNT``. To
prove we are it, we sign a short request (RS256) and get an access token for an
hour, which every message in that hour carries. The signature comes from a
``Signer``: on Dennis a key inside the HSM, locally the key of ``.env``.

Google draws the notification itself, so it shows with the app closed; a
withdrawal has nothing to draw and goes to the app alone. Neither
the phone's address nor Google's answer text is ever logged.
"""
from __future__ import annotations

import asyncio
import base64
import json
import time
from typing import Any

import httpx

from core.logging import get_logger
from core.vendors.push.base import PushAddressGone, PushMessage, PushRejected, PushUnavailable, PushWithdrawal
from core.vendors.signing.base import Signer, SigningError

logger = get_logger(__name__)

TOKEN_URL = "https://oauth2.googleapis.com/token"  # nosec B105 - an address, not a secret
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer"
_TOKEN_SECONDS = 3600
#: A token this close to its end is renewed first.
_RENEW_BEFORE_SECONDS = 300
_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
#: The app's Android channel for these. The app makes it; the name is agreed with it.
_CHANNEL = "conversations"
#: The address belongs to no phone any more, or to another project's app.
_GONE = frozenset({"UNREGISTERED", "SENDER_ID_MISMATCH"})


def project_of(service_account: str) -> str:
    """The Google project a service account's address names (``name@project.iam.gserviceaccount.com``)."""
    return service_account.partition("@")[2].removesuffix(".iam.gserviceaccount.com")


def _segment(value: dict[str, Any]) -> str:
    raw = json.dumps(value, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _error_code(response: httpx.Response) -> str:
    """FCM's own code for a refusal (``UNREGISTERED``), else Google's status, else the number."""
    try:
        error = response.json()["error"]
        codes = [detail.get("errorCode") for detail in error.get("details", [])]
        found = next((code for code in codes if code), None) or error.get("status")
    except (ValueError, KeyError, TypeError, AttributeError):
        found = None
    return str(found)[:64] if found else f"HTTP_{response.status_code}"


def _retry_after(response: httpx.Response) -> float | None:
    value = response.headers.get("retry-after", "")
    return float(value) if value.isdigit() else None


def _body(token: str, message: PushMessage | PushWithdrawal) -> dict[str, Any]:
    """The message as Google wants it."""
    ttl = f"{message.ttl_seconds}s"
    if isinstance(message, PushWithdrawal):
        # Data only. NORMAL: Google wants HIGH kept for what shows, and a phone that sleeps can wait.
        data = {"type": "withdraw", "tag": message.tag}
        return {"message": {"token": token, "data": data, "android": {"priority": "NORMAL", "ttl": ttl}}}
    return {
        "message": {
            "token": token,
            "notification": {"title": message.title, "body": message.text},
            # The tag twice: with the app open, the app draws the message and reads it here.
            "data": {**message.data, "tag": message.tag},
            "android": {
                # HIGH also reaches a phone that sleeps.
                "priority": "HIGH",
                "ttl": ttl,
                "notification": {"tag": message.tag, "channel_id": _CHANNEL},
            },
        }
    }


class FcmSender:
    """Sends to Android phones through Google."""

    def __init__(self, service_account: str, signer: Signer, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._account = service_account
        self._signer = signer
        self._url = f"https://fcm.googleapis.com/v1/projects/{project_of(service_account)}/messages:send"
        self._client = httpx.AsyncClient(timeout=_TIMEOUT, transport=transport)
        self._lock = asyncio.Lock()
        self._token = ""
        self._renew_at = 0.0

    async def close(self) -> None:
        await self._client.aclose()

    async def _access_token(self) -> str:
        """The hour's access token, asked for once however many messages wait for it."""
        async with self._lock:
            if self._token and time.monotonic() < self._renew_at:
                return self._token
            now = int(time.time())
            claims = {"iss": self._account, "scope": SCOPE, "aud": TOKEN_URL, "iat": now, "exp": now + _TOKEN_SECONDS}
            unsigned = f"{_segment({'alg': 'RS256', 'typ': 'JWT'})}.{_segment(claims)}"
            try:
                signature = await self._signer.sign(unsigned.encode())
                assertion = f"{unsigned}.{base64.urlsafe_b64encode(signature).rstrip(b'=').decode()}"
                response = await self._client.post(TOKEN_URL, data={"grant_type": _GRANT, "assertion": assertion})
            except SigningError as exc:
                raise PushUnavailable("SIGNING_FAILED") from exc
            except httpx.HTTPError as exc:
                raise PushUnavailable("GOOGLE_UNREACHABLE") from exc
            if response.status_code != httpx.codes.OK:
                # 400 here is a key Google does not know (yet): loud, and tried again.
                logger.error("push_token_refused", "Google refused the token request for push notifications",
                             status_code=response.status_code)
                raise PushUnavailable(f"TOKEN_{response.status_code}")
            body = response.json()
            self._token = body["access_token"]
            self._renew_at = time.monotonic() + int(body.get("expires_in", _TOKEN_SECONDS)) - _RENEW_BEFORE_SECONDS
            return self._token

    async def send(self, token: str, message: PushMessage | PushWithdrawal) -> None:
        access = await self._access_token()
        try:
            response = await self._client.post(
                self._url, json=_body(token, message), headers={"Authorization": f"Bearer {access}"}
            )
        except httpx.HTTPError as exc:
            raise PushUnavailable("GOOGLE_UNREACHABLE") from exc
        if response.status_code == httpx.codes.OK:
            return
        code = _error_code(response)
        if code in _GONE:
            raise PushAddressGone(code)
        if response.status_code == httpx.codes.UNAUTHORIZED:
            self._token = ""
            raise PushUnavailable(code)
        if response.status_code == httpx.codes.TOO_MANY_REQUESTS or response.status_code >= 500:
            raise PushUnavailable(code, _retry_after(response))
        raise PushRejected(code)
