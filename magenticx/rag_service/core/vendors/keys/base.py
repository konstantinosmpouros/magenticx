"""What a key service is to magenticx: the ``KeyProvider`` interface, its errors and the AAD.

Every encryption and MAC key the services use is held by a key service (plan 48):
the master keys stay inside the vendor's HSM and a service only ever holds

* **wrapped keys**, unwrapped once at boot (``core.vendors.keys.unwrap``) — the
  compose carries only ciphertext in ``<NAME>_WRAPPED``; the plaintext lives in
  process memory only;
* **per-item data keys** (``generate_data_key`` / ``decrypt``) — e.g. each parked
  refresh token or user secret gets its own data key.

Which vendor does the work is configuration (``KMS_BACKEND``, see
``core.vendors.keys.factory``); nothing outside ``core/vendors/keys/`` knows. Every
call binds ``associated_data(purpose)``, so a wrapped blob copied to another
purpose fails to unwrap. The AAD never carries a user, session or device id:
those must not reach a vendor. Per-item binding stays in the caller's own AEAD.

**This package is the same in every Python service** (bridge, agents, rag — no
cross-service imports), and ``tests/dialogue_bridge/core/test_vendor_keys_copies.py`` fails if
the copies drift. It deliberately imports neither ``core.settings`` (settings
imports it to unwrap keys, so that would be a cycle) nor ``core.logging`` (which
imports settings). No key, plaintext, data key or ciphertext ever appears in a
log line or an exception message.
"""
from __future__ import annotations

import json
from typing import Protocol

#: Length of every data key and of the local dev key (AES-256).
DEK_BYTES = 32
NONCE_BYTES = 12
GCM_TAG_BYTES = 16


class KmsError(Exception):
    """Base class: a key operation could not be completed."""


class KmsConfigError(KmsError):
    """The provider is missing or misconfigured, or a key id is absent."""


class KmsUnavailableError(KmsError):
    """The key service could not be reached or answered 429 / 5xx. Worth retrying."""


class KmsRefusedError(KmsError):
    """The key service refused the request (4xx, wrong key or AAD) or the
    ciphertext does not authenticate. Never worth retrying."""


def associated_data(purpose: str) -> dict[str, str]:
    """The AAD every key call binds: names the app and purpose, nothing per-user."""
    return {"app": "magenticx", "purpose": purpose, "v": "1"}


def associated_data_bytes(purpose: str) -> bytes:
    """Canonical byte form of ``associated_data`` for a local AES-GCM.

    Sorted keys and no whitespace, so every service (and every backend that
    seals locally) produces the same bytes for the same purpose.
    """
    return json.dumps(associated_data(purpose), sort_keys=True, separators=(",", ":")).encode()


class KeyProvider(Protocol):
    """What a service needs from a key service. All methods are synchronous.

    The vendor SDKs are synchronous, so async callers run these in a worker
    thread (``asyncio.to_thread``). Every method raises only ``KmsError``
    subclasses: ``KmsUnavailableError`` when a retry might help, otherwise
    ``KmsRefusedError`` / ``KmsConfigError``.
    """

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        """Return the plaintext of ``ciphertext_b64`` if it was sealed for ``purpose``."""
        ...

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        """Seal ``plaintext`` under ``key_id`` for ``purpose``; returns base64 text."""
        ...

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        """A fresh 32-byte data key and its wrapped form (base64), bound to ``purpose``."""
        ...
