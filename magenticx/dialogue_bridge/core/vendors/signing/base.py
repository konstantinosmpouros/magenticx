"""What a JWT signer is: the ``Signer`` interface and its errors.

It signs the bridge's own session tokens, and the token requests Google wants
before it delivers a notification (``core.vendors.push.fcm``), each with a key
of its own. A signer turns the JWT signing input (``header.payload``) into a raw RS256
signature — RSASSA-PKCS1-v1_5 over SHA-256. The HSM backends hash locally and
send only the 32-byte digest, so token claims (user ids, session ids) never
leave our infrastructure.
"""
from __future__ import annotations

from typing import Protocol


class SigningError(Exception):
    """A token could not be signed. Callers fail closed: no token is issued."""


class SigningConfigError(Exception):
    """The signer or keyring cannot be built from the configuration. Raised at boot."""


class Signer(Protocol):
    """Produces a raw RS256 signature over the JWT signing input."""

    async def sign(self, signing_input: bytes) -> bytes:
        """The signature over ``signing_input``; raises ``SigningError`` on any failure."""
        ...
