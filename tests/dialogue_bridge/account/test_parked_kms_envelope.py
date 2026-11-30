"""Parked tokens under per-token KMS envelopes (plan 48, v2) with the v1 dual-read.

Each parked refresh token is sealed under its own KMS-generated data key; only
the wrapped key is stored. These run on the real file backend (same AAD and
format as OCI KMS) against fakeredis, plus a provider that can be switched off
to stand in for a KMS outage.
"""
from __future__ import annotations

import base64
import os

import pytest
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fakeredis import aioredis as fake_aioredis

import core.auth.parked as parked_mod
from core.auth.parked import ParkedSessionError, ParkedSessionStore
from core.security import kms
from core.settings import settings

_HASH = "auth:parked:device-1"


class _SwitchableProvider:
    """A real file-backend provider that can be made unavailable or refusing."""

    def __init__(self) -> None:
        self.inner = kms.FileKeyProvider(os.urandom(32))
        self.error: kms.KmsError | None = None
        self.calls: list[tuple[str, dict]] = []

    def _check(self) -> None:
        if self.error is not None:
            raise self.error

    def decrypt(self, **kwargs):
        self.calls.append(("decrypt", kwargs))
        self._check()
        return self.inner.decrypt(**kwargs)

    def encrypt(self, **kwargs):
        self._check()
        return self.inner.encrypt(**kwargs)

    def generate_data_key(self, **kwargs):
        self.calls.append(("generate_data_key", kwargs))
        self._check()
        return self.inner.generate_data_key(**kwargs)


@pytest.fixture
def provider(monkeypatch) -> _SwitchableProvider:
    provider = _SwitchableProvider()
    monkeypatch.setattr(kms, "_provider", provider)
    monkeypatch.setattr(settings.session, "parked_token_kms_key_id", "ocid1.key.oc1..bridge")
    return provider


@pytest.fixture
def redis():
    return fake_aioredis.FakeRedis(decode_responses=True)


@pytest.fixture
def store(monkeypatch, provider, redis) -> ParkedSessionStore:
    monkeypatch.setattr(parked_mod, "create_redis_client", lambda: redis)
    monkeypatch.setattr(settings.session, "multi_account_enabled", True)
    monkeypatch.setattr(settings.session, "max_parked_accounts", 3)
    # A v1 key, so the dual-read path runs for real.
    key = base64.b64encode(os.urandom(32)).decode("ascii")
    monkeypatch.setattr(settings.session, "parked_token_key", type(settings.session.parked_token_key)(key))
    return ParkedSessionStore()


def _seal_v1(device_id: str, user_id: str, token: str) -> str:
    """A value in the pre-plan-48 v1 format, as older bridges wrote it."""
    nonce = os.urandom(12)
    sealed = AESGCM(parked_mod._load_key()).encrypt(
        nonce, token.encode("utf-8"), parked_mod._aad(device_id, user_id)
    )
    return base64.b64encode(nonce + sealed).decode("ascii")


async def test_park_stores_a_v2_envelope_and_take_opens_it(store, provider, redis):
    await store.park("device-1", "user-a", "refresh-token-a", 60)

    stored = await redis.hget(_HASH, "user-a")
    assert stored.startswith("v2:")
    wrapped, nonce, _sealed = stored[3:].split(":")
    assert len(base64.b64decode(nonce, validate=True)) == 12
    assert "refresh-token-a" not in stored
    # The wrapped DEK is a KMS blob for the parked_dek purpose, under the bridge key.
    assert len(provider.inner.decrypt(key_id="x", ciphertext_b64=wrapped, purpose="parked_dek")) == 32
    assert provider.calls[0] == ("generate_data_key", {"key_id": "ocid1.key.oc1..bridge", "purpose": "parked_dek"})

    assert await store.take("device-1", "user-a") == "refresh-token-a"
    assert await redis.hget(_HASH, "user-a") is None


async def test_every_token_gets_its_own_data_key(store, redis, monkeypatch):
    await store.park("device-1", "user-a", "same-token", 60)
    await store.park("device-1", "user-b", "same-token", 60)

    a = (await redis.hget(_HASH, "user-a")).split(":")
    b = (await redis.hget(_HASH, "user-b")).split(":")
    assert a[1] != b[1]


async def test_kms_never_sees_device_or_user(store, provider):
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    await store.take("device-1", "user-a")

    for _, kwargs in provider.calls:
        flat = repr(kwargs)
        assert "device-1" not in flat
        assert "user-a" not in flat


async def test_a_v1_value_still_opens_and_is_consumed(store, redis):
    """Dual-read until R2: a token parked by the previous release still switches."""
    await redis.hset(_HASH, "user-a", _seal_v1("device-1", "user-a", "old-refresh"))

    assert await store.take("device-1", "user-a") == "old-refresh"
    assert await redis.hget(_HASH, "user-a") is None


async def test_reparking_after_a_v1_read_writes_v2(store, redis):
    """The switch that follows a v1 read parks the outgoing session as v2."""
    await redis.hset(_HASH, "user-a", _seal_v1("device-1", "user-a", "old-refresh"))
    await store.take("device-1", "user-a")

    await store.park("device-1", "user-a", "rotated-refresh", 60)

    assert (await redis.hget(_HASH, "user-a")).startswith("v2:")
    assert await store.take("device-1", "user-a") == "rotated-refresh"


async def test_a_v1_value_under_another_key_is_discarded(store, redis):
    other = base64.b64encode(os.urandom(12 + 40)).decode("ascii")
    await redis.hset(_HASH, "user-a", other)

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")
    assert await redis.hget(_HASH, "user-a") is None


def _tamper_part(value: str, index: int) -> str:
    """Flip one bit inside the base64 payload of part ``index`` of a v2 value."""
    parts = value[3:].split(":")
    raw = bytearray(base64.b64decode(parts[index]))
    raw[len(raw) // 2] ^= 0x01
    parts[index] = base64.b64encode(bytes(raw)).decode("ascii")
    return "v2:" + ":".join(parts)


@pytest.mark.parametrize("index", [0, 1, 2], ids=["wrapped_dek", "nonce", "ciphertext"])
async def test_a_tampered_v2_value_is_refused_and_discarded(store, redis, index):
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    await redis.hset(_HASH, "user-a", _tamper_part(await redis.hget(_HASH, "user-a"), index))

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")
    assert await redis.hget(_HASH, "user-a") is None


@pytest.mark.parametrize("value", ["v2:", "v2:a:b", "v2:a:b:c:d", "v2:!!:!!:!!"])
async def test_a_malformed_v2_value_is_refused(store, redis, value):
    await redis.hset(_HASH, "user-a", value)

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")


async def test_a_wrapped_dek_from_another_purpose_is_refused(store, provider, redis):
    """KMS AAD binds the purpose: a key wrapped for anything else cannot open."""
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    parts = (await redis.hget(_HASH, "user-a")).split(":")
    _, foreign = provider.inner.generate_data_key(key_id="x", purpose="session_hmac_key")
    parts[1] = foreign
    await redis.hset(_HASH, "user-a", ":".join(parts))

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")


async def test_a_v2_value_moved_to_another_user_is_refused(store, redis):
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    await redis.hset(_HASH, "user-b", await redis.hget(_HASH, "user-a"))

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-b")


async def test_kms_unavailable_at_park_stores_nothing(store, provider, redis):
    provider.error = kms.KmsUnavailableError("down")

    with pytest.raises(ParkedSessionError):
        await store.park("device-1", "user-a", "refresh-token-a", 60)
    assert await redis.hgetall(_HASH) == {}


async def test_kms_unavailable_at_take_keeps_the_entry_for_a_retry(store, provider, redis):
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    provider.error = kms.KmsUnavailableError("down")

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")
    assert (await redis.hget(_HASH, "user-a")).startswith("v2:")

    provider.error = None
    assert await store.take("device-1", "user-a") == "refresh-token-a"


async def test_take_stays_single_use_when_another_take_wins(store, redis, monkeypatch):
    """Opening happens before the delete; only the caller whose HDEL removed the
    field gets the token. Here a concurrent take removed it first (HDEL -> 0)."""
    await store.park("device-1", "user-a", "refresh-token-a", 60)

    async def lost_the_race(*_args):
        return 0

    monkeypatch.setattr(redis, "hdel", lost_the_race)

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")
