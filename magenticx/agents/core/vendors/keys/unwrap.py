"""Boot-time unwrap of ``<NAME>_WRAPPED`` keys, with the only retry loop of the key package.

A service's settings call ``unwrap_secret`` once per wrapped key while they load.
Any failure raises and stops the process at boot — fail closed: Swarm keeps the
healthy old task — after a short, jittered retry when the key service is merely
unavailable.
"""
from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable
from typing import Literal

from core.vendors.keys import config, factory
from core.vendors.keys.base import KmsConfigError, KmsRefusedError, KmsUnavailableError

logger = logging.getLogger(__name__)

# 5 attempts, waits of about 2, 4, 8 and 16 s between them (each jittered
# ±25 %), so a blip at boot costs at most ~40 s of waiting plus the per-call
# timeouts before the container exits and Swarm restarts it.
_UNWRAP_ATTEMPTS = 5
_UNWRAP_BASE_DELAY_SECONDS = 2.0
_UNWRAP_JITTER = 0.25

# Patched in tests so the retry schedule runs instantly.
_sleep: Callable[[float], None] = time.sleep


def _log(level: int, event: str, message: str, **fields: object) -> None:
    """Emit in ``core.logging``'s structured-event shape without importing it."""
    logger.log(level, message, extra={"event": event, "event_data": fields})


def unwrap_secret(name: str, *, purpose: str, encoding: Literal["hex", "utf8"]) -> str | None:
    """Unwrap ``<name>_WRAPPED`` with the key in ``<name>_KMS_KEY_ID``, at boot.

    Returns ``None`` when ``<name>_WRAPPED`` is not set, so the caller falls back
    to the plain file/env form (local development). ``hex`` encodes fresh random
    key bytes as the hex string the HMAC consumers expect; ``utf8`` returns a key
    that was a string before it was wrapped (e.g. the agent_runtime AES key,
    whose UTF-8 bytes are the AES key — so existing data keeps decrypting).

    Only ``KmsUnavailableError`` is retried; a refusal or a config error fails at
    once. The log fields are ``key_name`` / ``kms_purpose``: a field name
    containing "secret" is masked by the log redaction, which would hide which
    key it was.
    """
    wrapped = config.env(f"{name}_WRAPPED")
    if not wrapped:
        return None
    key_id = config.key_id(f"{name}_KMS_KEY_ID")
    if not key_id:
        raise KmsConfigError(f"{name}_WRAPPED is set but {name}_KMS_KEY_ID is not.")
    provider = factory.get_key_provider()

    for attempt in range(1, _UNWRAP_ATTEMPTS + 1):
        try:
            plaintext = provider.decrypt(key_id=key_id, ciphertext_b64=wrapped, purpose=purpose)
            break
        except KmsUnavailableError:
            if attempt == _UNWRAP_ATTEMPTS:
                _log(
                    logging.ERROR,
                    "kms_secret_unwrap_failed",
                    "The key service stayed unavailable; giving up on unwrapping a key",
                    key_name=name,
                    kms_purpose=purpose,
                    attempts=attempt,
                )
                raise
            delay = _UNWRAP_BASE_DELAY_SECONDS * (2 ** (attempt - 1))
            # Jitter only, so plain `random` is fine (not key material).
            delay *= random.uniform(1 - _UNWRAP_JITTER, 1 + _UNWRAP_JITTER)  # nosec B311
            _log(
                logging.WARNING,
                "kms_secret_unwrap_retry",
                "The key service is unavailable while unwrapping a key; retrying",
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
    _log(logging.INFO, "kms_secret_unwrapped", "Unwrapped a key with the key service", key_name=name, kms_purpose=purpose)
    return value
