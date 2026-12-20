"""The ``oci`` signer: an HSM-protected RSA key in OCI Vault (KMS). Production on Dennis.

The SDK is synchronous (``requests`` underneath), so the call runs in a worker
thread with the client's explicit connect/read timeouts. The SDK does not retry
``sign`` and we keep it that way: a login should fail fast and visibly rather
than stall through a backoff schedule. The client is built by the key package's
OCI builder, so both reach OCI the same way.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib

import oci

from core.logging import get_logger
from core.settings import SigningSettings
from core.vendors.keys import oci as oci_keys
from core.vendors.keys.base import KmsConfigError
from core.vendors.signing.base import SigningConfigError, SigningError

logger = get_logger(__name__)

# RS256 is RSASSA-PKCS1-v1_5 over SHA-256 — exactly OCI's SHA_256_RSA_PKCS1_V1_5.
# PSS would produce PS256, which `verify()` (algorithms=["RS256"]) rejects.
OCI_SIGNING_ALGORITHM = "SHA_256_RSA_PKCS1_V1_5"


class OciSigner:
    """Signs inside an OCI KMS HSM; the private key never reaches this process."""

    def __init__(self, client: oci.key_management.KmsCryptoClient, *, key_id: str, key_version_id: str) -> None:
        self._client = client
        self._key_id = key_id
        self._key_version_id = key_version_id

    async def sign(self, signing_input: bytes) -> bytes:
        # Only the digest goes over the wire; the claims never leave.
        digest = hashlib.sha256(signing_input).digest()
        details = oci.key_management.models.SignDataDetails(
            message=base64.b64encode(digest).decode("ascii"),
            key_id=self._key_id,
            key_version_id=self._key_version_id,
            signing_algorithm=OCI_SIGNING_ALGORITHM,
            message_type="DIGEST",
        )
        try:
            response = await asyncio.to_thread(self._client.sign, details)
        except oci.exceptions.ServiceError as exc:
            # Status and service code only: the service message can echo request
            # details, and nothing about a signing request belongs in a log line.
            logger.error(
                "session_signing_kms_rejected",
                "OCI KMS refused to sign a session token",
                kms_status=exc.status,
                kms_code=exc.code,
                failure_reason="kms_service_error",
            )
            raise SigningError(f"OCI KMS sign failed with status {exc.status}.") from exc
        except oci_keys.TRANSPORT_ERRORS as exc:
            logger.error(
                "session_signing_kms_unreachable",
                "Could not reach OCI KMS to sign a session token",
                error_type=type(exc).__name__,
                failure_reason="kms_unreachable",
            )
            raise SigningError("OCI KMS could not be reached.") from exc

        encoded = getattr(response.data, "signature", None)
        if not encoded:
            raise SigningError("OCI KMS returned no signature.")
        try:
            return base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise SigningError("OCI KMS returned a malformed signature.") from exc


def build_oci_signer(cfg: SigningSettings) -> OciSigner:
    """The OCI signer for the active kid's key version. Makes no network call."""
    try:
        client = oci_keys.make_crypto_client(
            endpoint=cfg.oci_crypto_endpoint or "",
            user=cfg.oci_user or "",
            tenancy=cfg.oci_tenancy or "",
            fingerprint=cfg.oci_fingerprint or "",
            region=cfg.oci_region or "",
            # key_content keeps the API key in memory, read from the Swarm secret.
            api_key=cfg.oci_api_key.get_secret_value(),
            timeout=(cfg.oci_connect_timeout_seconds, cfg.oci_read_timeout_seconds),
        )
    except KmsConfigError as exc:
        raise SigningConfigError(str(exc)) from exc
    return OciSigner(client, key_id=cfg.oci_key_id or "", key_version_id=cfg.key_versions[cfg.active_kid])
