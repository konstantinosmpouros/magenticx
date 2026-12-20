"""The ``file`` signer: an RSA private key in process memory. Local development only.

This is precisely the custody model plan 29 rejected for production — a foothold
in the process could copy the key and mint tokens offline — which is why
settings refuse it outside development/test and a test pins the Dennis compose
to an HSM backend.
"""
from __future__ import annotations

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from core.settings import SigningSettings
from core.vendors.signing.base import SigningConfigError

#: Same floor as the Transit key this replaced.
MIN_RSA_KEY_BITS = 2048


class FileSigner:
    """Signs with an RSA private key held in process memory."""

    def __init__(self, private_key: rsa.RSAPrivateKey) -> None:
        self._key = private_key

    async def sign(self, signing_input: bytes) -> bytes:
        # ~1ms for RSA-2048; not worth a thread hop.
        return self._key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())


def build_file_signer(cfg: SigningSettings) -> tuple[FileSigner, rsa.RSAPublicKey]:
    """The dev signer and its public half, which is derived so it can never drift."""
    try:
        key = serialization.load_pem_private_key(cfg.private_key.get_secret_value().encode("utf-8"), password=None)
    except (ValueError, TypeError) as exc:
        # TypeError covers a passphrase-protected key: the dev key must be unencrypted.
        raise SigningConfigError("SESSION_SIGNING_PRIVATE_KEY is not an unencrypted PEM private key.") from exc
    if not isinstance(key, rsa.RSAPrivateKey):
        raise SigningConfigError("SESSION_SIGNING_PRIVATE_KEY is not an RSA key; RS256 needs RSA.")
    if key.key_size < MIN_RSA_KEY_BITS:
        raise SigningConfigError(f"SESSION_SIGNING_PRIVATE_KEY must be at least {MIN_RSA_KEY_BITS} bits.")
    return FileSigner(key), key.public_key()
