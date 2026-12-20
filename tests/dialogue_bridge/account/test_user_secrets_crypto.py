"""Envelope crypto of the per-user secrets store (plan 46 §11 "Envelope crypto").

Round trip on the real file backend; the AAD binds user, row and purpose, so a
ciphertext moved anywhere fails to open; a wrapped DEK moved to another row
fails; every save takes a fresh DEK and nonce; the KMS call never carries a
user or row id; the dev file provider is refused outside development; KMS
trouble fails closed; nothing secret reaches a log line.
"""
from __future__ import annotations

import logging
import os

import pytest

import engine.account.user_secrets as user_secrets
from core.database import UserTable
from core.vendors.keys import factory as key_factory
from core.vendors.keys.file import FileKeyProvider
from core.settings import settings
from engine.account.user_secrets import (
    DEK_PURPOSE,
    InvalidSecretError,
    SecretIntegrityError,
    SecretsUnavailableError,
)

P1 = "mcp_server:r-my-tools:var:MY_TOOLS_API_KEY"
P2 = "mcp_server:r-my-tools:oauth_access_token"
VALUE = "sk-test-0123456789abcdefWXYZ"


@pytest.fixture
async def other_user(session_factory):
    async with session_factory() as session:
        user = UserTable(username="other-user", oidc_subject="oid-other-user", is_active=True)
        session.add(user)
        await session.commit()
        await session.refresh(user)
        return user


async def test_round_trip_on_the_real_file_backend(monkeypatch, secrets_io, session_factory, seeded_user):
    dev_provider = FileKeyProvider(os.urandom(32))
    monkeypatch.setattr(key_factory, "get_key_provider", lambda: dev_provider)
    monkeypatch.setattr(settings.user_secrets, "kms_key_id", "dev")
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)

    meta = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    assert meta.purpose == P1 and meta.hint == "WXYZ" and meta.uses_today == 0
    assert await secrets_io.read(seeded_user.id, P1) == VALUE

    row = await secrets_io.row(meta.id)
    assert VALUE.encode() not in row.value_ciphertext and VALUE.encode() not in row.wrapped_dek
    assert len(row.value_ciphertext) == 12 + len(VALUE.encode()) + 16       # nonce + ct + tag
    assert row.kms_key_version == settings.user_secrets.kms_key_version


async def test_round_trip_and_hint_rules(secrets_env, secrets_io, seeded_user):
    long_key = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    token = await secrets_io.put(user_id=seeded_user.id, purpose=P2, value=VALUE, hint=False)
    short = await secrets_io.put(user_id=seeded_user.id, purpose="llm_provider:openai:api_key", value="short-val")

    assert long_key.hint == "WXYZ"
    assert token.hint is None                    # tokens never get a hint
    assert short.hint is None                    # a short value would give too much away
    assert await secrets_io.read(seeded_user.id, P2) == VALUE
    assert await secrets_io.read(seeded_user.id, "mcp_server:r-my-tools:var:NOPE") is None


async def test_aad_binds_the_user(secrets_env, secrets_io, seeded_user, other_user):
    mine = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    theirs = await secrets_io.put(user_id=other_user.id, purpose=P1, value="their-own-value-0000")
    source = await secrets_io.row(mine.id)
    await secrets_io.set_columns(theirs.id, wrapped_dek=source.wrapped_dek, value_ciphertext=source.value_ciphertext)

    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(other_user.id, P1)


async def test_aad_binds_the_row(secrets_env, secrets_io, seeded_user):
    first = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    old = await secrets_io.row(first.id)
    old_dek, old_ct = old.wrapped_dek, old.value_ciphertext
    # Same user, same purpose, a new row (removed, then saved again).
    assert await secrets_io.remove(seeded_user.id, P1) is True
    second = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value="another-value-1234")
    assert second.id != first.id
    await secrets_io.set_columns(second.id, wrapped_dek=old_dek, value_ciphertext=old_ct)

    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(seeded_user.id, P1)


async def test_aad_binds_the_purpose(secrets_env, secrets_io, seeded_user):
    one = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    two = await secrets_io.put(user_id=seeded_user.id, purpose=P2, value="the-oauth-token-value")
    source = await secrets_io.row(one.id)
    await secrets_io.set_columns(two.id, wrapped_dek=source.wrapped_dek, value_ciphertext=source.value_ciphertext)

    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(seeded_user.id, P2)


async def test_a_wrapped_dek_from_another_row_does_not_open(secrets_env, secrets_io, seeded_user):
    one = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    two = await secrets_io.put(user_id=seeded_user.id, purpose=P2, value="the-oauth-token-value")
    await secrets_io.set_columns(two.id, wrapped_dek=(await secrets_io.row(one.id)).wrapped_dek)

    # KMS unwraps the moved key fine (its AAD names no row) — the local AES-GCM
    # under the wrong DEK is what refuses.
    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(seeded_user.id, P2)
    assert await secrets_io.read(seeded_user.id, P1) == VALUE


async def test_a_tampered_or_refused_wrapped_dek_does_not_open(secrets_env, secrets_io, seeded_user):
    meta = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    row = await secrets_io.row(meta.id)
    flipped = bytearray(row.value_ciphertext)
    flipped[-1] ^= 0x01
    await secrets_io.set_columns(meta.id, value_ciphertext=bytes(flipped))
    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(seeded_user.id, P1)

    await secrets_io.set_columns(meta.id, value_ciphertext=row.value_ciphertext, wrapped_dek=b"bm90LWEta2V5")
    with pytest.raises(SecretIntegrityError):
        await secrets_io.read(seeded_user.id, P1)


async def test_every_save_takes_a_fresh_dek_and_nonce(secrets_env, secrets_io, seeded_user):
    first = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    before = await secrets_io.row(first.id)
    again = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    after = await secrets_io.row(again.id)

    assert again.id == first.id                                  # replaced in place
    assert after.wrapped_dek != before.wrapped_dek               # a new DEK
    assert after.value_ciphertext[:12] != before.value_ciphertext[:12]   # a new nonce
    assert after.value_ciphertext != before.value_ciphertext
    assert [name for name, _ in secrets_env.calls].count("generate_data_key") == 2
    assert await secrets_io.read(seeded_user.id, P1) == VALUE


async def test_kms_sees_only_the_key_id_and_the_dek_purpose(secrets_env, secrets_io, seeded_user):
    meta = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    await secrets_io.read(seeded_user.id, P1)

    assert {name for name, _ in secrets_env.calls} == {"generate_data_key", "decrypt"}
    for _name, kwargs in secrets_env.calls:
        assert kwargs == {"key_id": settings.user_secrets.kms_key_id, "purpose": DEK_PURPOSE}
        assert seeded_user.id not in repr(kwargs) and meta.id not in repr(kwargs) and P1 not in repr(kwargs)


def test_the_aad_is_length_prefixed():
    # ("ab", "c") and ("a", "bc") must not encode alike.
    assert user_secrets.aad("ab", "c", "p") != user_secrets.aad("a", "bc", "p")
    assert user_secrets.aad("u", "s", "mcp_server:a:b").startswith(b"\x00\x00\x00\x02v1")


async def test_the_file_backend_is_refused_in_production(monkeypatch, secrets_io, session_factory, seeded_user):
    dev_provider = FileKeyProvider(os.urandom(32))
    monkeypatch.setattr(key_factory, "get_key_provider", lambda: dev_provider)
    monkeypatch.setattr(settings.user_secrets, "kms_key_id", "dev")
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)   # fine in "test"

    monkeypatch.setattr(settings.app, "env", "production")
    with pytest.raises(SecretsUnavailableError):
        await secrets_io.put(user_id=seeded_user.id, purpose=P2, value=VALUE)
    with pytest.raises(SecretsUnavailableError):
        await secrets_io.read(seeded_user.id, P1)


async def test_no_key_id_means_unavailable_not_a_crash(secrets_env, monkeypatch, secrets_io, seeded_user):
    monkeypatch.setattr(settings.user_secrets, "kms_key_id", "")
    with pytest.raises(SecretsUnavailableError) as raised:
        await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    http = raised.value.to_http()
    assert http.status_code == 503 and http.detail["code"] == "secrets_unavailable"


async def test_no_provider_means_unavailable(monkeypatch, secrets_io, seeded_user):
    monkeypatch.delenv("KMS_BACKEND", raising=False)
    key_factory.get_key_provider.cache_clear()
    monkeypatch.delenv("KMS_BACKEND", raising=False)
    monkeypatch.setattr(settings.user_secrets, "kms_key_id", "ocid1.key.oc1..x")
    with pytest.raises(SecretsUnavailableError):
        await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)


async def test_kms_down_fails_closed(secrets_env, secrets_io, seeded_user):
    await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
    secrets_env.fail_after = len(secrets_env.calls)
    with pytest.raises(SecretsUnavailableError) as raised:
        await secrets_io.read(seeded_user.id, P1)
    assert not isinstance(raised.value, SecretIntegrityError)
    with pytest.raises(SecretsUnavailableError):
        await secrets_io.put(user_id=seeded_user.id, purpose=P2, value=VALUE)


@pytest.mark.parametrize(
    ("purpose", "value"),
    [
        (P1, ""),
        (P1, "x" * (user_secrets.MAX_VALUE_BYTES + 1)),
        ("other_scope:a:b", VALUE),
        ("mcp_server:a", VALUE),
        ("mcp_server::name", VALUE),
        ("mcp_server:a:b\nc", VALUE),
        ("mcp_server:a:" + "n" * 200, VALUE),
    ],
)
async def test_bad_input_is_refused_before_kms(secrets_env, secrets_io, seeded_user, purpose, value):
    with pytest.raises(InvalidSecretError):
        await secrets_io.put(user_id=seeded_user.id, purpose=purpose, value=value)
    assert secrets_env.calls == []


async def test_no_value_hint_or_ciphertext_reaches_the_logs(secrets_env, secrets_io, seeded_user, caplog):
    with caplog.at_level(logging.DEBUG, logger=user_secrets.__name__):
        meta = await secrets_io.put(user_id=seeded_user.id, purpose=P1, value=VALUE)
        await secrets_io.read(seeded_user.id, P1, reason="validate")
        row = await secrets_io.row(meta.id)
        await secrets_io.remove(seeded_user.id, P1)

    events = {getattr(r, "event", None) for r in caplog.records}
    assert {"user_secret_created", "user_secret_validated", "user_secret_deleted"} <= events
    dumped = " ".join(f"{r.getMessage()} {getattr(r, 'event_data', '')}" for r in caplog.records)
    for leak in (VALUE, "WXYZ", seeded_user.id, meta.id, P1, row.wrapped_dek.decode("ascii")):
        assert leak not in dumped
