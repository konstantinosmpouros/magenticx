"""The ``file`` key backend: AES-256-GCM under a local dev key — local development and tests.

A laptop cannot reach a cloud key service and must never hold a production
credential, so locally every key is sealed under one 32-byte dev key from
``KMS_DEV_KEY_FILE`` (or ``KMS_DEV_KEY``). The ciphertext carries the same AAD
as the cloud backends, so a purpose mismatch is refused exactly as they would,
and its format is shared byte for byte by every service.
"""
from __future__ import annotations

import base64
import binascii
import os

from core.vendors.keys import config, envelope
from core.vendors.keys.base import DEK_BYTES, KmsConfigError, KmsRefusedError

# First byte of every file-backend ciphertext; lets the format change later
# without guessing.
FILE_FORMAT_VERSION = b"\x01"


class FileKeyProvider:
    """Seals under a local 32-byte dev key.

    Ciphertext is ``base64(0x01 || nonce(12) || AESGCM(ct || tag))``.
    ``key_id`` is accepted and ignored: there is only one dev key.
    """

    def __init__(self, key: bytes) -> None:
        if len(key) != DEK_BYTES:
            raise KmsConfigError("The KMS dev key must be exactly 32 bytes.")
        self._key = key

    def __repr__(self) -> str:
        return "FileKeyProvider()"

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        sealed = envelope.seal(self._key, plaintext, purpose)
        return base64.b64encode(FILE_FORMAT_VERSION + sealed).decode("ascii")

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        try:
            raw = base64.b64decode(ciphertext_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise KmsRefusedError("The ciphertext is not valid base64.") from exc
        if raw[:1] != FILE_FORMAT_VERSION:
            raise KmsRefusedError("The ciphertext is not in the dev-key format.")
        return envelope.open_sealed(self._key, raw[1:], purpose)

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        dek = os.urandom(DEK_BYTES)
        return dek, self.encrypt(key_id=key_id, plaintext=dek, purpose=purpose)


def build_file_provider() -> FileKeyProvider:
    """The dev-key provider from ``KMS_DEV_KEY(_FILE)``: base64 of 32 random bytes."""
    encoded = config.env_secret("KMS_DEV_KEY")
    if not encoded:
        raise KmsConfigError("KMS_BACKEND=file needs KMS_DEV_KEY_FILE (base64 of 32 random bytes).")
    try:
        key = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise KmsConfigError("KMS_DEV_KEY is not valid base64.") from exc
    if len(key) != DEK_BYTES:
        raise KmsConfigError("KMS_DEV_KEY must decode to exactly 32 bytes.")
    return FileKeyProvider(key)
