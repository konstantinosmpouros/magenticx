"""The one-time export download token.

Minted by a CSRF-protected POST and checked by the download GET, so another
site cannot start an export on the user's cookies.
"""
from __future__ import annotations

import base64
import binascii
import hashlib
import hmac
import secrets
import time
from typing import Optional

from core.settings import settings

_TOKEN_PURPOSE = "export"  # nosec B105

def _secret() -> bytes:
    return settings.session.token_secret.get_secret_value().encode()


def mint_export_token(user_id: str, include_attachments: bool, *, now: Optional[float] = None) -> str:
    """A short-lived token naming the user and the export kind.

    Purpose-tagged ("export") so it can never be confused with another token
    signed by the same key, and carrying a random nonce so two tokens minted in
    the same second differ.
    """
    expiry = int(now if now is not None else time.time()) + settings.export.token_ttl_seconds
    payload = f"{_TOKEN_PURPOSE}:{user_id}:{int(include_attachments)}:{expiry}:{secrets.token_urlsafe(9)}"
    signature = hmac.new(_secret(), payload.encode(), hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(f"{payload}:{signature}".encode()).decode().rstrip("=")


def verify_export_token(token: str, user_id: str, *, now: Optional[float] = None) -> Optional[bool]:
    """The ``include_attachments`` flag a valid token carries, else ``None``.

    Invalid means: malformed, wrong purpose, bad signature, expired, or minted
    for a different user. Each is the same ``None`` — the reason is not an oracle.
    """
    try:
        raw = base64.urlsafe_b64decode((token + "=" * (-len(token) % 4)).encode()).decode()
    except (binascii.Error, ValueError, UnicodeDecodeError):
        return None
    parts = raw.split(":")
    if len(parts) != 6:
        return None
    purpose, token_user, flag, expiry, nonce, signature = parts
    payload = f"{purpose}:{token_user}:{flag}:{expiry}:{nonce}"
    expected = hmac.new(_secret(), payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature, expected):
        return None
    if purpose != _TOKEN_PURPOSE or not hmac.compare_digest(token_user, user_id) or flag not in ("0", "1"):
        return None
    if not expiry.isdigit() or int(expiry) < (now if now is not None else time.time()):
        return None
    return flag == "1"

