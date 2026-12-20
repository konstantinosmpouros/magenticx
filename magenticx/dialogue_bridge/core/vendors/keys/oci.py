"""The ``oci`` key backend: Oracle Cloud Infrastructure Vault (KMS). Production on Dennis.

The master keys never leave OCI's HSMs. The client authenticates with an API
key held in memory (``key_content``, read from ``OCI_API_PRIVATE_KEY_FILE``),
gets explicit connect/read timeouts and has the SDK's own retries off, so
failures surface fast and typed; ``core.vendors.keys.unwrap`` owns the only retry
loop, at boot. The OCI client builder here is also how the bridge's session
signer (``core.vendors.signing.oci``) reaches the same service.
"""
from __future__ import annotations

import base64
import binascii
from collections.abc import Callable

import oci
import requests

from core.vendors.keys import config
from core.vendors.keys.base import (
    DEK_BYTES,
    KmsConfigError,
    KmsError,
    KmsRefusedError,
    KmsUnavailableError,
    associated_data,
)

# Every way the SDK reports "the call never completed". Spelled out because the
# hierarchy does not nest: the SDK wraps a connect timeout in its own
# ConnectTimeout, which is NOT a subclass of its RequestException, and raw
# `requests` errors can surface too. Missing one would let an outage escape as
# an unhandled error instead of a typed one.
TRANSPORT_ERRORS: tuple[type[BaseException], ...] = (
    oci.exceptions.RequestException,
    oci.exceptions.ConnectTimeout,
    requests.exceptions.RequestException,
    oci.exceptions.ClientError,
)


def make_crypto_client(
    *,
    endpoint: str,
    user: str,
    tenancy: str,
    fingerprint: str,
    region: str,
    api_key: str,
    timeout: tuple[float, float],
) -> oci.key_management.KmsCryptoClient:
    """An OCI KMS crypto client: API key in memory, explicit timeouts, no SDK retries.

    Raises ``KmsConfigError`` naming the problem's type only, so no config value
    can leak into a log.
    """
    if not endpoint.startswith("https://"):
        raise KmsConfigError("OCI_KMS_CRYPTO_ENDPOINT must be an https:// URL.")
    oci_config = {
        "user": user,
        "tenancy": tenancy,
        "fingerprint": fingerprint,
        "region": region,
        # key_content keeps the API key in memory; never written where the SDK
        # would look for a key file.
        "key_content": api_key,
    }
    try:
        oci.config.validate_config(oci_config)
        return oci.key_management.KmsCryptoClient(
            oci_config,
            service_endpoint=endpoint,
            timeout=timeout,
            retry_strategy=oci.retry.NoneRetryStrategy(),
        )
    except oci.exceptions.ClientError as exc:
        # InvalidConfig / InvalidPrivateKey: the type names the problem.
        raise KmsConfigError(f"OCI KMS client configuration is invalid ({type(exc).__name__}).") from exc


class OciKeyProvider:
    """OCI KMS crypto operations. The master keys never leave the HSM."""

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
                raise KmsUnavailableError(f"OCI KMS {operation} failed with status {exc.status} ({exc.code}).") from exc
            raise KmsRefusedError(f"OCI KMS {operation} was refused with status {exc.status} ({exc.code}).") from exc
        except TRANSPORT_ERRORS as exc:
            raise KmsUnavailableError(f"OCI KMS could not be reached for {operation} ({type(exc).__name__}).") from exc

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
            key_shape=oci.key_management.models.KeyShape(algorithm="AES", length=DEK_BYTES),
            associated_data=associated_data(purpose),
        )
        data = self._call("generate_data_key", self._client.generate_data_encryption_key, details)
        wrapped = getattr(data, "ciphertext", None)
        if not isinstance(wrapped, str) or not wrapped:
            raise KmsError("OCI KMS generate_data_key returned no wrapped key.")
        dek = self._b64_bytes(getattr(data, "plaintext", None), "generate_data_key")
        if len(dek) != DEK_BYTES:
            raise KmsError("OCI KMS generate_data_key returned a key of the wrong length.")
        return dek, wrapped


def build_oci_provider() -> OciKeyProvider:
    """The OCI provider from ``OCI_*`` environment variables."""
    required = {
        "OCI_KMS_CRYPTO_ENDPOINT": config.env("OCI_KMS_CRYPTO_ENDPOINT"),
        "OCI_USER_OCID": config.env("OCI_USER_OCID"),
        "OCI_TENANCY_OCID": config.env("OCI_TENANCY_OCID"),
        "OCI_API_KEY_FINGERPRINT": config.env("OCI_API_KEY_FINGERPRINT"),
        "OCI_REGION": config.env("OCI_REGION"),
        "OCI_API_PRIVATE_KEY_FILE": config.env_secret("OCI_API_PRIVATE_KEY"),
    }
    config.require(required, "oci")
    client = make_crypto_client(
        endpoint=required["OCI_KMS_CRYPTO_ENDPOINT"],
        user=required["OCI_USER_OCID"],
        tenancy=required["OCI_TENANCY_OCID"],
        fingerprint=required["OCI_API_KEY_FINGERPRINT"],
        region=required["OCI_REGION"],
        api_key=required["OCI_API_PRIVATE_KEY_FILE"],
        timeout=(
            config.positive_float("OCI_KMS_CONNECT_TIMEOUT_SECONDS", 5.0),
            config.positive_float("OCI_KMS_READ_TIMEOUT_SECONDS", 10.0),
        ),
    )
    return OciKeyProvider(client)
