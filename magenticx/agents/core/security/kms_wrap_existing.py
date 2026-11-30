"""One-shot (plan 48, step "Wrap"): wrap the existing agent_runtime AES key in KMS.

**One-shot — deleted in plan 48 R2**, together with the plaintext key file.

Run once in the Portainer console of the ``agents`` task on Dennis, while the
time-boxed ``KEY_ENCRYPT`` policy statement for ``DenisAgentsKeyUser`` exists::

    python -m core.security.kms_wrap_existing

It reads the **current** key through the existing plaintext path
(``LANGGRAPH_AES_KEY_FILE`` / ``LANGGRAPH_AES_KEY`` — never the wrapped form),
encrypts its UTF-8 bytes under ``LANGGRAPH_AES_KEY_KMS_KEY_ID`` with purpose
``agent_runtime_aes_key``, decrypts the result again and compares it (constant
time) with the original, and only then writes the ciphertext to stdout. That
output becomes ``LANGGRAPH_AES_KEY_WRAPPED`` in the compose. Wrapping the same
key value, not a new one, is what keeps every existing checkpoint, conversation
file, source and scratch row decryptable.

Output contract: exactly the ciphertext and a newline on stdout, exit 0; or a
short error on stderr, exit 1. The key itself is never written anywhere. It
writes to the streams directly rather than logging, because its stdout *is* the
result an operator copies.
"""
from __future__ import annotations

import hmac
import os
import sys

from core.security.kms import KmsError, get_key_provider
from core.settings import _resolve_file_backed_secret

_NAME = "LANGGRAPH_AES_KEY"
_PURPOSE = "agent_runtime_aes_key"
_AES_KEY_LENGTHS = (16, 24, 32)


class WrapError(Exception):
    """The key could not be wrapped; the message is safe to show (no key material)."""


def wrap_existing_key() -> str:
    """Wrap the plaintext agent_runtime key and return the verified ciphertext."""
    try:
        current = _resolve_file_backed_secret(_NAME)
    except RuntimeError as exc:
        # The resolver's message names the path, never the content.
        raise WrapError(f"{_NAME}_FILE could not be read.") from exc
    if not current:
        raise WrapError(f"No plaintext {_NAME} is configured ({_NAME}_FILE / {_NAME}).")
    plaintext = current.encode("utf-8")
    if len(plaintext) not in _AES_KEY_LENGTHS:
        raise WrapError(f"{_NAME} must be 16, 24, or 32 bytes long.")

    # Read like unwrap_secret reads it at boot: the same env var, the same key.
    key_id = (os.getenv(f"{_NAME}_KMS_KEY_ID") or "").strip()
    if not key_id:
        raise WrapError(f"{_NAME}_KMS_KEY_ID is not set.")

    provider = get_key_provider()
    ciphertext = provider.encrypt(key_id=key_id, plaintext=plaintext, purpose=_PURPOSE)
    # Prove the round trip before anyone puts this in the compose: a ciphertext
    # that does not unwrap to the same key would make every old checkpoint unreadable.
    roundtrip = provider.decrypt(key_id=key_id, ciphertext_b64=ciphertext, purpose=_PURPOSE)
    if not hmac.compare_digest(roundtrip, plaintext):
        raise WrapError("The wrapped key did not decrypt back to the original key.")
    return ciphertext


def main() -> int:
    """Entry point: ciphertext on stdout (0) or a short error on stderr (1)."""
    try:
        ciphertext = wrap_existing_key()
    except (WrapError, KmsError) as exc:
        sys.stderr.write(f"kms_wrap_existing: {exc}\n")
        return 1
    sys.stdout.write(f"{ciphertext}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
