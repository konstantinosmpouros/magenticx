"""Fixtures for the per-user secrets store (plan 46 Part A).

``VersionedKeyProvider`` stands in for OCI KMS with real crypto: one AES-256
master key per key version, the version carried inside the ciphertext as OCI
does, the same AAD as the real providers. It can rotate, disable a version,
refuse, or go down after N calls — everything a rotation drill needs, with no
OCI call. ``secrets_env`` points the store at it and at the test database.
"""
from __future__ import annotations

import base64
import binascii
import json
import os

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import engine.account.user_secrets as user_secrets
from core.vendors.keys import factory as key_factory
from core.vendors.keys.base import KmsRefusedError, KmsUnavailableError, associated_data
from core.settings import settings

#: The KMS key id the store is configured with in these tests.
TEST_KEY_ID = "ocid1.key.oc1..user-secrets-test"


class VersionedKeyProvider:
    """A KMS key with versions. ``current`` wraps new keys; any enabled version decrypts."""

    def __init__(self) -> None:
        self.keys: dict[int, bytes] = {1: os.urandom(32)}
        self.current = 1
        self.disabled: set[int] = set()
        self.calls: list[tuple[str, dict]] = []
        #: Raise KmsUnavailableError on every call after this many (None: never).
        self.fail_after: int | None = None

    def rotate(self) -> int:
        """A new key version becomes current (OCI: "rotate key")."""
        version = max(self.keys) + 1
        self.keys[version] = os.urandom(32)
        self.current = version
        return version

    @staticmethod
    def _aad(purpose: str) -> bytes:
        return json.dumps(associated_data(purpose), sort_keys=True, separators=(",", ":")).encode()

    def _tick(self, name: str, kwargs: dict) -> None:
        self.calls.append((name, kwargs))
        if self.fail_after is not None and len(self.calls) > self.fail_after:
            raise KmsUnavailableError("KMS is down (test).")

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        self._tick("encrypt", {"key_id": key_id, "purpose": purpose})
        nonce = os.urandom(12)
        sealed = AESGCM(self.keys[self.current]).encrypt(nonce, plaintext, self._aad(purpose))
        return base64.b64encode(bytes([self.current]) + nonce + sealed).decode("ascii")

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        self._tick("decrypt", {"key_id": key_id, "purpose": purpose})
        try:
            raw = base64.b64decode(ciphertext_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise KmsRefusedError("not base64") from exc
        version = raw[0]
        if version not in self.keys or version in self.disabled:
            raise KmsRefusedError(f"key version {version} is disabled")
        try:
            return AESGCM(self.keys[version]).decrypt(raw[1:13], raw[13:], self._aad(purpose))
        except InvalidTag as exc:
            raise KmsRefusedError("does not authenticate") from exc

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        dek = os.urandom(32)
        # One call in the log, like the real GenerateDataEncryptionKey.
        wrapped = self.encrypt(key_id=key_id, plaintext=dek, purpose=purpose)
        self.calls[-1] = ("generate_data_key", {"key_id": key_id, "purpose": purpose})
        return dek, wrapped


@pytest.fixture
def secrets_env(monkeypatch, session_factory) -> VersionedKeyProvider:
    """The store on a versioned fake KMS, the test database and label ``v1``."""
    provider = VersionedKeyProvider()
    monkeypatch.setattr(key_factory, "get_key_provider", lambda: provider)
    monkeypatch.setattr(settings.user_secrets, "kms_key_id", TEST_KEY_ID)
    monkeypatch.setattr(settings.user_secrets, "kms_key_version", "v1")
    # Use counts and the re-wrap open their own sessions.
    monkeypatch.setattr(user_secrets, "SessionLocal", session_factory)
    return provider


@pytest.fixture
def secrets_io(session_factory):
    """``put`` / ``read`` / ``row`` against the test database, one transaction each."""

    class _IO:
        async def put(self, **kwargs):
            async with session_factory() as db:
                meta = await user_secrets.put(db, **kwargs)
                await db.commit()
                return meta

        async def read(self, user_id: str, purpose: str, reason: str = "test"):
            async with session_factory() as db:
                value = await user_secrets.read_for_call(db, user_id=user_id, purpose=purpose, reason=reason)
            # The use count is written in the background; let it land.
            await user_secrets.drain_usage_writes()
            return value

        async def remove(self, user_id: str, purpose: str) -> bool:
            async with session_factory() as db:
                removed = await user_secrets.remove(db, user_id=user_id, purpose=purpose)
                await db.commit()
                return removed

        async def row(self, secret_id: str):
            async with session_factory() as db:
                return await db.get(user_secrets.UserSecretTable, secret_id)

        async def set_columns(self, secret_id: str, **values):
            async with session_factory() as db:
                row = await db.get(user_secrets.UserSecretTable, secret_id)
                for name, value in values.items():
                    setattr(row, name, value)
                await db.commit()

    return _IO()
