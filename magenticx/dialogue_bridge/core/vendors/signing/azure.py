"""The ``azure`` signer: an RSA key in Azure Key Vault (or Managed HSM).

Key Vault's ``RS256`` is RSASSA-PKCS1-v1_5 over a SHA-256 digest, the same
signature the OCI backend and PyJWT's verifier use. Only the 32-byte digest is
sent. The SDK is synchronous, so the call runs in a worker thread with explicit
timeouts and no SDK retries; the credential and client come from the key
package's Azure builders, so both reach Key Vault the same way.

``SESSION_SIGNING_KEYS`` maps each kid to the versioned key identifier
(``https://<vault>.vault.azure.net/keys/<name>/<version>``), so a rotation is a
new kid with a new version, exactly as on OCI.
"""
from __future__ import annotations

import asyncio
import hashlib

from azure.core.exceptions import AzureError
from azure.keyvault.keys.crypto import CryptographyClient, SignatureAlgorithm

from core.logging import get_logger
from core.settings import SigningSettings
from core.vendors.keys import azure as azure_keys
from core.vendors.keys.base import KmsConfigError, KmsUnavailableError
from core.vendors.signing.base import SigningConfigError, SigningError

logger = get_logger(__name__)


class AzureKeyVaultSigner:
    """Signs inside Azure Key Vault; the private key never reaches this process."""

    def __init__(self, client: CryptographyClient) -> None:
        self._client = client

    async def sign(self, signing_input: bytes) -> bytes:
        # Only the digest goes over the wire; the claims never leave.
        digest = hashlib.sha256(signing_input).digest()
        try:
            result = await asyncio.to_thread(self._client.sign, SignatureAlgorithm.rs256, digest)
        except AzureError as exc:
            mapped = azure_keys.map_error("sign", exc)
            # The mapped message carries status and type only, never the service text.
            event = "session_signing_kms_unreachable" if isinstance(mapped, KmsUnavailableError) else "session_signing_kms_rejected"
            logger.error(
                event,
                "Azure Key Vault did not sign a session token",
                error_type=type(exc).__name__,
                failure_reason=event.removeprefix("session_signing_"),
            )
            raise SigningError(str(mapped)) from exc
        signature = getattr(result, "signature", None)
        if not signature:
            raise SigningError("Azure Key Vault returned no signature.")
        return bytes(signature)


def build_azure_signer(cfg: SigningSettings) -> AzureKeyVaultSigner:
    """The Azure signer for the active kid's key version. Makes no network call."""
    try:
        credential = azure_keys.make_credential(
            tenant_id=cfg.azure_tenant_id or "",
            client_id=cfg.azure_client_id or "",
            client_secret=cfg.azure_client_secret.get_secret_value(),
        )
        client = azure_keys.make_crypto_client(
            cfg.key_versions[cfg.active_kid],
            credential,
            timeout=(cfg.azure_connect_timeout_seconds, cfg.azure_read_timeout_seconds),
        )
    except KmsConfigError as exc:
        raise SigningConfigError(str(exc)) from exc
    return AzureKeyVaultSigner(client)
