"""Local AES-256-GCM sealing bound to a purpose, for backends that encrypt in process.

The file backend seals everything here under the dev key; the Azure backend seals
each payload here under a fresh data key and lets Key Vault wrap only that data
key, because Key Vault's RSA wrap cannot bind associated data. Either way the
purpose rides as the GCM AAD, so a blob copied to another purpose never opens.
"""
from __future__ import annotations

import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from core.vendors.keys.base import (
    DEK_BYTES,
    GCM_TAG_BYTES,
    NONCE_BYTES,
    KmsConfigError,
    KmsRefusedError,
    associated_data_bytes,
)


def seal(key: bytes, plaintext: bytes, purpose: str) -> bytes:
    """``nonce(12) || AESGCM(plaintext) || tag(16)`` under ``key`` for ``purpose``."""
    if len(key) != DEK_BYTES:
        raise KmsConfigError("A sealing key must be exactly 32 bytes.")
    nonce = os.urandom(NONCE_BYTES)
    return nonce + AESGCM(key).encrypt(nonce, plaintext, associated_data_bytes(purpose))


def open_sealed(key: bytes, sealed: bytes, purpose: str) -> bytes:
    """Reverse ``seal``; refuses anything that does not authenticate for ``purpose``."""
    if len(key) != DEK_BYTES:
        raise KmsRefusedError("The data key has the wrong length.")
    if len(sealed) < NONCE_BYTES + GCM_TAG_BYTES:
        raise KmsRefusedError("The ciphertext is too short.")
    nonce, body = sealed[:NONCE_BYTES], sealed[NONCE_BYTES:]
    try:
        return AESGCM(key).decrypt(nonce, body, associated_data_bytes(purpose))
    except InvalidTag as exc:
        raise KmsRefusedError("The ciphertext does not authenticate for this purpose.") from exc
