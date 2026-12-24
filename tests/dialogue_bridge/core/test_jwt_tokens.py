"""The stateless JWT mint/verify path (``core.auth.tokens``), end to end.

Signed by the ``file`` signer with the key ``conftest`` puts in the environment,
so the real token construction and PyJWT verification run without a KMS.
"""
from __future__ import annotations

import pytest

from core.auth.tokens import ACCESS_TYPE, REFRESH_TYPE, TokenError, mint_tokens, verify
from core.settings import settings


async def test_mint_and_verify_roundtrip():
    issued = await mint_tokens("user-1")
    assert issued.session_id
    assert issued.access_ttl == 28800
    assert issued.access_token.count(".") == 2

    access = await verify(issued.access_token, ACCESS_TYPE)
    assert access["sub"] == "user-1"
    assert access["sid"] == issued.session_id
    assert access["typ"] == ACCESS_TYPE

    refresh = await verify(issued.refresh_token, REFRESH_TYPE)
    assert refresh["sid"] == issued.session_id
    assert refresh["typ"] == REFRESH_TYPE


async def test_token_type_confusion_rejected():
    issued = await mint_tokens("user-2")
    with pytest.raises(TokenError):
        await verify(issued.access_token, REFRESH_TYPE)
    with pytest.raises(TokenError):
        await verify(issued.refresh_token, ACCESS_TYPE)


async def test_tampered_signature_rejected():
    issued = await mint_tokens("user-3")
    head, payload, sig = issued.access_token.split(".")
    with pytest.raises(TokenError):
        await verify(f"{head}.{payload}.{sig[:-3]}AAA", ACCESS_TYPE)


async def test_rotation_slides_within_absolute_cap():
    """Rolling refresh: rotation preserves sid + original login time, slides the
    expiry forward (never backward), and never past the absolute cap from login."""
    issued = await mint_tokens("user-4")
    refresh = await verify(issued.refresh_token, REFRESH_TYPE)
    rotated = await mint_tokens("user-4", sid=issued.session_id, login_at=refresh["lat"])
    rotated_refresh = await verify(rotated.refresh_token, REFRESH_TYPE)
    # sid and the original login time (`lat`) are preserved across rotation.
    assert rotated_refresh["sid"] == issued.session_id
    assert rotated_refresh["lat"] == refresh["lat"]
    # Rolling window: expiry only ever moves forward, and never beyond the
    # absolute cap measured from the original login.
    assert rotated_refresh["exp"] >= refresh["exp"]
    assert rotated_refresh["exp"] <= refresh["lat"] + settings.jwt.refresh_absolute_ttl_seconds
