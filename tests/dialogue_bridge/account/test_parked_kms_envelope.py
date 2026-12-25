"""Parked tokens under per-token KMS envelopes (plan 48, v2); older formats are dropped.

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
from core.auth.parked import ParkedSessionError, ParkedSessionStore, ParkedSessionUnavailable
from core.vendors.keys import factory as key_factory
from core.vendors.keys.base import KmsError, KmsUnavailableError
from core.vendors.keys.file import FileKeyProvider
from core.settings import settings

_HASH = "auth:parked:device-1"


class _SwitchableProvider:
    """A real file-backend provider that can be made unavailable or refusing."""

    def __init__(self) -> None:
        self.inner = FileKeyProvider(os.urandom(32))
        self.error: KmsError | None = None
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
    monkeypatch.setattr(key_factory, "get_key_provider", lambda: provider)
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
    return ParkedSessionStore()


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


class _RecordingLogger:
    """Captures the parked module's log calls (event name + fields)."""

    def __init__(self) -> None:
        self.events: list[tuple[str, dict]] = []

    def _record(self, event: str, _message: str, **fields) -> None:
        self.events.append((event, fields))

    warning = error = info = _record


def _legacy_v1_value() -> str:
    """A value in the retired v1 shape: ``base64(nonce || ciphertext+tag)``."""
    nonce = os.urandom(12)
    sealed = AESGCM(os.urandom(32)).encrypt(nonce, b"old-refresh", b"device-1:user-a")
    return base64.b64encode(nonce + sealed).decode("ascii")


@pytest.mark.parametrize("value", [_legacy_v1_value(), "not-base64-at-all", "V2:a:b:c"], ids=["v1", "garbage", "case"])
async def test_a_non_v2_value_is_dropped_unread(store, provider, redis, monkeypatch, value):
    """The v1 key is gone (plan 48 R2): any other format is deleted, never
    decrypted, never handed back, and the log names the event without the value."""
    recorder = _RecordingLogger()
    monkeypatch.setattr(parked_mod, "logger", recorder)
    await redis.hset(_HASH, "user-a", value)

    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")

    assert await redis.hget(_HASH, "user-a") is None
    assert provider.calls == []  # KMS never asked to open it
    assert [event for event, _ in recorder.events] == ["parked_legacy_value_dropped"]
    assert value not in repr(recorder.events)


async def test_parking_after_a_dropped_value_writes_v2(store, redis):
    """Signing back in to that account parks it again in the current format."""
    await redis.hset(_HASH, "user-a", _legacy_v1_value())
    with pytest.raises(ParkedSessionError):
        await store.take("device-1", "user-a")

    await store.park("device-1", "user-a", "rotated-refresh", 60)

    assert (await redis.hget(_HASH, "user-a")).startswith("v2:")
    assert await store.take("device-1", "user-a") == "rotated-refresh"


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
    provider.error = KmsUnavailableError("down")

    with pytest.raises(ParkedSessionError):
        await store.park("device-1", "user-a", "refresh-token-a", 60)
    assert await redis.hgetall(_HASH) == {}


async def test_kms_unavailable_at_take_keeps_the_entry_for_a_retry(store, provider, redis):
    await store.park("device-1", "user-a", "refresh-token-a", 60)
    provider.error = KmsUnavailableError("down")

    with pytest.raises(ParkedSessionUnavailable):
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
