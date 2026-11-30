"""Encryption keys held in OCI KMS (plan 48): boot unwrap of wrapped keys.

Before plan 48 every encryption and MAC key reached ``agents`` as a plaintext
Swarm secret, so a copy of that file plus a database dump or a backup decrypted
every checkpoint and conversation file offline. Now the master keys stay inside
OCI KMS HSMs and the service holds only **wrapped keys**: the compose carries
KMS ciphertext in ``<NAME>_WRAPPED``, and ``unwrap_secret`` turns it into the
plaintext key once, at boot, in process memory. At runtime there are no KMS
calls. The keys unwrapped here are the agent_runtime AES key, the async-task
launch key and the log-redaction key.

Two providers implement one ``KeyProvider`` protocol:

* ``OciKeyProvider`` (``KMS_BACKEND=oci``, Dennis) — the OCI SDK, configured
  like the bridge's session signer: API key from ``OCI_API_PRIVATE_KEY_FILE``,
  explicit connect/read timeouts, no SDK retries.
* ``FileKeyProvider`` (``KMS_BACKEND=file``, local dev and tests) — AES-256-GCM
  under a 32-byte dev key from ``KMS_DEV_KEY_FILE``, with the same AAD. Its
  ciphertext format is shared byte for byte with the bridge and rag_service.

Every call binds ``associated_data(purpose)`` so a wrapped blob copied to
another purpose fails to unwrap. The AAD never carries a user, session or device
id: those must not reach OCI.

This module deliberately imports neither ``core.settings`` (settings imports it
to unwrap keys, so that would be a cycle) nor ``core.logging`` (which imports
settings). It reads its own configuration from the environment and logs through
stdlib ``logging`` in the service's structured-event shape. No key, plaintext or
ciphertext ever appears in a log line or an exception message.
"""
from __future__ import annotations

import base64
import binascii
import json
import logging
import os
import random
import time
from collections.abc import Callable
from functools import lru_cache
from pathlib import Path
from typing import Literal, Protocol

import oci
import requests
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

logger = logging.getLogger(__name__)

_DEK_BYTES = 32
_NONCE_BYTES = 12
_GCM_TAG_BYTES = 16
# First byte of every file-backend ciphertext; lets the format change later
# without guessing.
_FILE_FORMAT_VERSION = b"\x01"

# Boot unwrap: 5 attempts, waits of about 2, 4, 8 and 16 s between them (each
# jittered ±25 %), so a KMS blip at boot costs at most ~40 s of waiting plus the
# per-call timeouts before the container exits and Swarm restarts it.
_UNWRAP_ATTEMPTS = 5
_UNWRAP_BASE_DELAY_SECONDS = 2.0
_UNWRAP_JITTER = 0.25

# Patched in tests so the retry schedule runs instantly.
_sleep: Callable[[float], None] = time.sleep

# Every way the SDK reports "the call never completed". Spelled out because the
# hierarchy does not nest: the SDK wraps a connect timeout in its own
# ConnectTimeout, which is NOT a subclass of its RequestException, and raw
# `requests` errors can surface too.
_OCI_TRANSPORT_ERRORS = (
    oci.exceptions.RequestException,
    oci.exceptions.ConnectTimeout,
    requests.exceptions.RequestException,
    oci.exceptions.ClientError,
)


class KmsError(Exception):
    """Base class: a key operation could not be completed."""


class KmsConfigError(KmsError):
    """The provider is missing or misconfigured, or a key id is absent."""


class KmsUnavailableError(KmsError):
    """KMS could not be reached or answered 429 / 5xx. Worth retrying."""


class KmsRefusedError(KmsError):
    """KMS refused the request (4xx, wrong key or AAD) or the ciphertext does not
    authenticate. Never worth retrying."""


def associated_data(purpose: str) -> dict[str, str]:
    """The AAD every KMS call binds: names the app and purpose, nothing per-user."""
    return {"app": "magenticx", "purpose": purpose, "v": "1"}


def _file_aad(purpose: str) -> bytes:
    """Canonical byte form of ``associated_data`` for the local AES-GCM."""
    return json.dumps(associated_data(purpose), sort_keys=True, separators=(",", ":")).encode()


class KeyProvider(Protocol):
    """What a service needs from a key service. All methods are synchronous."""

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes: ...

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str: ...

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]: ...


class FileKeyProvider:
    """AES-256-GCM under a local 32-byte dev key — local development and tests.

    Ciphertext is ``base64(0x01 || nonce(12) || AESGCM(ct || tag))`` with the
    same AAD as KMS, so a purpose mismatch is refused exactly as KMS would.
    ``key_id`` is accepted and ignored: there is only one dev key.
    """

    def __init__(self, key: bytes) -> None:
        if len(key) != _DEK_BYTES:
            raise KmsConfigError("The KMS dev key must be exactly 32 bytes.")
        self._aead = AESGCM(key)

    def __repr__(self) -> str:
        return "FileKeyProvider()"

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        nonce = os.urandom(_NONCE_BYTES)
        sealed = self._aead.encrypt(nonce, plaintext, _file_aad(purpose))
        return base64.b64encode(_FILE_FORMAT_VERSION + nonce + sealed).decode("ascii")

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        try:
            raw = base64.b64decode(ciphertext_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise KmsRefusedError("The ciphertext is not valid base64.") from exc
        # Version byte + nonce + at least the GCM tag.
        if len(raw) < 1 + _NONCE_BYTES + _GCM_TAG_BYTES or raw[:1] != _FILE_FORMAT_VERSION:
            raise KmsRefusedError("The ciphertext is not in the dev-key format.")
        nonce, sealed = raw[1 : 1 + _NONCE_BYTES], raw[1 + _NONCE_BYTES :]
        try:
            return self._aead.decrypt(nonce, sealed, _file_aad(purpose))
        except InvalidTag as exc:
            raise KmsRefusedError("The ciphertext does not authenticate for this purpose.") from exc

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        dek = os.urandom(_DEK_BYTES)
        return dek, self.encrypt(key_id=key_id, plaintext=dek, purpose=purpose)


class OciKeyProvider:
    """OCI KMS crypto operations. The master keys never leave the HSM.

    The SDK is synchronous; it is only called at boot (``unwrap_secret``) and by
    the one-shot wrap script, never on a request path. SDK retries are off so
    failures surface fast and typed; ``unwrap_secret`` owns the only retry loop.
    """

    def __init__(self, client: oci.key_management.KmsCryptoClient) -> None:
        self._client = client

    def __repr__(self) -> str:
        return "OciKeyProvider()"

    def _call(self, operation: str, method: Callable[..., object], details: object) -> object:
        """Run one SDK call and map every failure to a typed ``KmsError``.

        Messages carry the HTTP status and service code only: the service
        message can echo request details, and nothing about a key request
        belongs in a log line.
        """
        try:
            return method(details).data  # type: ignore[attr-defined]
        except oci.exceptions.ServiceError as exc:
            status = exc.status if isinstance(exc.status, int) else 0
            if status == 429 or status >= 500:
                raise KmsUnavailableError(
                    f"OCI KMS {operation} failed with status {exc.status} ({exc.code})."
                ) from exc
            raise KmsRefusedError(
                f"OCI KMS {operation} was refused with status {exc.status} ({exc.code})."
            ) from exc
        except _OCI_TRANSPORT_ERRORS as exc:
            raise KmsUnavailableError(
                f"OCI KMS could not be reached for {operation} ({type(exc).__name__})."
            ) from exc

    @staticmethod
    def _b64_bytes(encoded: object, operation: str) -> bytes:
        if not isinstance(encoded, str) or not encoded:
            raise KmsError(f"OCI KMS {operation} returned no key material.")
        try:
            return base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise KmsError(f"OCI KMS {operation} returned malformed key material.") from exc

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        details = oci.key_management.models.DecryptDataDetails(
            key_id=key_id,
            ciphertext=ciphertext_b64,
            associated_data=associated_data(purpose),
        )
        data = self._call("decrypt", self._client.decrypt, details)
        return self._b64_bytes(getattr(data, "plaintext", None), "decrypt")

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        details = oci.key_management.models.EncryptDataDetails(
            key_id=key_id,
            plaintext=base64.b64encode(plaintext).decode("ascii"),
            associated_data=associated_data(purpose),
        )
        data = self._call("encrypt", self._client.encrypt, details)
        ciphertext = getattr(data, "ciphertext", None)
        if not isinstance(ciphertext, str) or not ciphertext:
            raise KmsError("OCI KMS encrypt returned no ciphertext.")
        return ciphertext

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        details = oci.key_management.models.GenerateKeyDetails(
            key_id=key_id,
            include_plaintext_key=True,
            key_shape=oci.key_management.models.KeyShape(algorithm="AES", length=_DEK_BYTES),
            associated_data=associated_data(purpose),
        )
        data = self._call("generate_data_key", self._client.generate_data_encryption_key, details)
        wrapped = getattr(data, "ciphertext", None)
        if not isinstance(wrapped, str) or not wrapped:
            raise KmsError("OCI KMS generate_data_key returned no wrapped key.")
        dek = self._b64_bytes(getattr(data, "plaintext", None), "generate_data_key")
        if len(dek) != _DEK_BYTES:
            raise KmsError("OCI KMS generate_data_key returned a key of the wrong length.")
        return dek, wrapped


def _env(name: str) -> str:
    return (os.getenv(name) or "").strip()


def _env_secret(name: str) -> str:
    """``<NAME>_FILE`` wins over ``<NAME>``, like the settings resolver."""
    file_path = _env(f"{name}_FILE")
    if file_path:
        try:
            value = Path(file_path).read_text().strip()
        except OSError as exc:
            raise KmsConfigError(f"{name}_FILE is set but the file could not be read.") from exc
        if value:
            return value
    return _env(name)


def _positive_float(name: str, default: float) -> float:
    raw = _env(name)
    if not raw:
        return default
    try:
        value = float(raw)
    except ValueError as exc:
        raise KmsConfigError(f"{name} must be a number of seconds.") from exc
    if value <= 0:
        raise KmsConfigError(f"{name} must be positive.")
    return value


def _build_file_provider() -> FileKeyProvider:
    encoded = _env_secret("KMS_DEV_KEY")
    if not encoded:
        raise KmsConfigError("KMS_BACKEND=file needs KMS_DEV_KEY_FILE (base64 of 32 random bytes).")
    try:
        key = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise KmsConfigError("KMS_DEV_KEY is not valid base64.") from exc
    if len(key) != _DEK_BYTES:
        raise KmsConfigError("KMS_DEV_KEY must decode to exactly 32 bytes.")
    return FileKeyProvider(key)


def _build_oci_provider() -> OciKeyProvider:
    """Build the client like the bridge's ``core.auth.signing._build_kms_signer``.

    Each service keeps its own copy (no cross-service imports): the API key is
    held in memory as ``key_content``, ``validate_config`` checks the shape, and
    the client gets explicit timeouts and no SDK retries.
    """
    endpoint = _env("OCI_KMS_CRYPTO_ENDPOINT")
    api_key = _env_secret("OCI_API_PRIVATE_KEY")
    required = {
        "OCI_KMS_CRYPTO_ENDPOINT": endpoint,
        "OCI_USER_OCID": _env("OCI_USER_OCID"),
        "OCI_TENANCY_OCID": _env("OCI_TENANCY_OCID"),
        "OCI_API_KEY_FINGERPRINT": _env("OCI_API_KEY_FINGERPRINT"),
        "OCI_REGION": _env("OCI_REGION"),
        "OCI_API_PRIVATE_KEY_FILE": api_key,
    }
    missing = [name for name, value in required.items() if not value]
    if missing:
        raise KmsConfigError(f"KMS_BACKEND=oci but these are not set: {', '.join(missing)}.")
    if not endpoint.startswith("https://"):
        raise KmsConfigError("OCI_KMS_CRYPTO_ENDPOINT must be an https:// URL.")
    oci_config = {
        "user": required["OCI_USER_OCID"],
        "tenancy": required["OCI_TENANCY_OCID"],
        "fingerprint": required["OCI_API_KEY_FINGERPRINT"],
        "region": required["OCI_REGION"],
        # key_content keeps the API key in memory; never written where the SDK
        # would look for a key file.
        "key_content": api_key,
    }
    timeout = (
        _positive_float("OCI_KMS_CONNECT_TIMEOUT_SECONDS", 5.0),
        _positive_float("OCI_KMS_READ_TIMEOUT_SECONDS", 10.0),
    )
    try:
        oci.config.validate_config(oci_config)
        client = oci.key_management.KmsCryptoClient(
            oci_config,
            service_endpoint=endpoint,
            timeout=timeout,
            retry_strategy=oci.retry.NoneRetryStrategy(),
        )
    except oci.exceptions.ClientError as exc:
        # InvalidConfig / InvalidPrivateKey: the type names the problem; the
        # text is left out so no config value can leak into a log.
        raise KmsConfigError(f"OCI KMS client configuration is invalid ({type(exc).__name__}).") from exc
    return OciKeyProvider(client)


@lru_cache(maxsize=1)
def get_key_provider() -> KeyProvider:
    """The process-wide provider, built from the environment on first use.

    An ``lru_cache`` so the test suite's cache sweep resets it between tests. A
    configuration error raises and is not cached, so a fixed environment is
    picked up on the next call.
    """
    backend = _env("KMS_BACKEND").lower()
    if backend == "oci":
        return _build_oci_provider()
    if backend == "file":
        return _build_file_provider()
    if not backend:
        raise KmsConfigError("No key provider is configured (KMS_BACKEND is not set).")
    raise KmsConfigError("KMS_BACKEND must be 'oci' or 'file'.")


def _log(level: int, event: str, message: str, **fields: object) -> None:
    """Emit in the service's structured-event shape without importing core.logging."""
    logger.log(level, message, extra={"event": event, "event_data": fields})


def unwrap_secret(name: str, *, purpose: str, encoding: Literal["hex", "utf8"]) -> str | None:
    """Unwrap ``<name>_WRAPPED`` with the key in ``<name>_KMS_KEY_ID``, at boot.

    Returns ``None`` when ``<name>_WRAPPED`` is not set, so the caller falls back
    to the old file/env form. ``hex`` encodes fresh random key bytes as the
    hex string the HMAC consumers expect; ``utf8`` returns a key that was a
    string before it was wrapped (the agent_runtime AES key, whose UTF-8 bytes
    are the AES key — so existing checkpoints and files keep decrypting).

    Only ``KmsUnavailableError`` is retried (5 attempts, jittered ~2/4/8/16 s);
    a refusal or a config error fails at once. Any failure raises, which stops
    the process at boot — fail closed, Swarm keeps the healthy old task.

    The log fields are ``key_name`` / ``kms_purpose``: a field name containing
    "secret" is masked by the log redaction, which would hide which key it was.
    """
    wrapped = _env(f"{name}_WRAPPED")
    if not wrapped:
        return None
    key_id = _env(f"{name}_KMS_KEY_ID")
    if not key_id:
        raise KmsConfigError(f"{name}_WRAPPED is set but {name}_KMS_KEY_ID is not.")
    provider = get_key_provider()

    for attempt in range(1, _UNWRAP_ATTEMPTS + 1):
        try:
            plaintext = provider.decrypt(key_id=key_id, ciphertext_b64=wrapped, purpose=purpose)
            break
        except KmsUnavailableError:
            if attempt == _UNWRAP_ATTEMPTS:
                _log(
                    logging.ERROR,
                    "kms_secret_unwrap_failed",
                    "KMS stayed unavailable; giving up on unwrapping a key",
                    key_name=name,
                    kms_purpose=purpose,
                    attempts=attempt,
                )
                raise
            delay = _UNWRAP_BASE_DELAY_SECONDS * (2 ** (attempt - 1))
            # Jitter only, so plain `random` is fine (not key material).
            delay *= random.uniform(1 - _UNWRAP_JITTER, 1 + _UNWRAP_JITTER)
            _log(
                logging.WARNING,
                "kms_secret_unwrap_retry",
                "KMS unavailable while unwrapping a key; retrying",
                key_name=name,
                kms_purpose=purpose,
                attempt=attempt,
            )
            _sleep(delay)

    if encoding == "hex":
        value = plaintext.hex()
    else:
        try:
            value = plaintext.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise KmsRefusedError(f"{name} did not unwrap to UTF-8 text.") from exc
    _log(
        logging.INFO,
        "kms_secret_unwrapped",
        "Unwrapped a key with KMS",
        key_name=name,
        kms_purpose=purpose,
    )
    return value
