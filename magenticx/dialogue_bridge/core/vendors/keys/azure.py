"""The ``azure`` key backend: Azure Key Vault (or Managed HSM) holding an RSA key.

Key Vault's RSA keys cannot encrypt arbitrary payloads with associated data, and
it has no "generate data key" call. So this backend is an **envelope**: every
``encrypt`` draws a fresh 32-byte data key, seals the payload locally with
AES-256-GCM bound to the purpose (``core.vendors.keys.envelope``), and asks Key
Vault only to wrap that data key with ``RSA-OAEP-256``. The private half of the
RSA key never leaves the vault; the purpose binding lives in the GCM AAD, so a
blob copied to another purpose still fails to open, as on OCI.

Ciphertext is ``base64(0x02 || len(wrapped) u16 || wrapped || nonce(12) || AESGCM)``.
The ``0x02`` keeps it apart from the file backend's ``0x01``.

``key_id`` is the full Key Vault key identifier, version included
(``https://<vault>.vault.azure.net/keys/<name>/<version>``), so a rotation is a
new id, never a silent change under an existing one. The client authenticates as
a service principal (``AZURE_TENANT_ID`` / ``AZURE_CLIENT_ID`` /
``AZURE_CLIENT_SECRET_FILE``) or, with no secret set, as the host's managed
identity. SDK retries are off and timeouts explicit, like the OCI backend; the
credential and client builders here are also what the bridge's session signer
(``core.vendors.signing.azure``) uses.
"""
from __future__ import annotations

import base64
import binascii
import os
import threading

from azure.core.credentials import TokenCredential
from azure.core.exceptions import (
    AzureError,
    ClientAuthenticationError,
    HttpResponseError,
    ServiceRequestError,
    ServiceResponseError,
)
from azure.identity import ClientSecretCredential, CredentialUnavailableError, ManagedIdentityCredential
from azure.keyvault.keys.crypto import CryptographyClient, KeyWrapAlgorithm

from core.vendors.keys import config, envelope
from core.vendors.keys.base import (
    DEK_BYTES,
    KmsConfigError,
    KmsError,
    KmsRefusedError,
    KmsUnavailableError,
)

AZURE_FORMAT_VERSION = b"\x02"
_WRAP_ALGORITHM = KeyWrapAlgorithm.rsa_oaep_256
_LENGTH_BYTES = 2


def make_credential(*, tenant_id: str, client_id: str, client_secret: str) -> TokenCredential:
    """A service-principal credential, or the managed identity when no secret is given.

    A service principal needs all three values; a managed identity needs none,
    though ``client_id`` picks a user-assigned one.
    """
    if client_secret:
        if not tenant_id or not client_id:
            raise KmsConfigError("AZURE_CLIENT_SECRET is set but AZURE_TENANT_ID / AZURE_CLIENT_ID are not.")
        return ClientSecretCredential(tenant_id, client_id, client_secret)
    return ManagedIdentityCredential(client_id=client_id or None)


def make_crypto_client(key_id: str, credential: TokenCredential, *, timeout: tuple[float, float]) -> CryptographyClient:
    """A Key Vault crypto client for one versioned key: explicit timeouts, no SDK retries."""
    if not key_id.startswith("https://") or "/keys/" not in key_id:
        raise KmsConfigError("An Azure key id must be the https:// Key Vault key identifier, version included.")
    connect, read = timeout
    try:
        return CryptographyClient(
            key_id, credential, connection_timeout=connect, read_timeout=read, retry_total=0
        )
    except ValueError as exc:
        raise KmsConfigError("The Azure key id is not a valid Key Vault key identifier.") from exc


def map_error(operation: str, exc: AzureError) -> KmsError:
    """The typed ``KmsError`` for one Azure failure: status and type only, never the message.

    429 / 5xx and transport failures are worth a retry; a missing or refused
    credential is configuration; everything else is a refusal.
    """
    if isinstance(exc, CredentialUnavailableError):
        return KmsConfigError(f"Azure Key Vault {operation}: no usable credential ({type(exc).__name__}).")
    if isinstance(exc, (ServiceRequestError, ServiceResponseError)):
        return KmsUnavailableError(f"Azure Key Vault could not be reached for {operation} ({type(exc).__name__}).")
    status = exc.status_code if isinstance(exc, HttpResponseError) and isinstance(exc.status_code, int) else 0
    if status == 429 or status >= 500:
        return KmsUnavailableError(f"Azure Key Vault {operation} failed with status {status}.")
    if isinstance(exc, ClientAuthenticationError) and not status:
        # The token request itself failed (no HTTP status from the vault).
        return KmsUnavailableError(f"Azure Key Vault {operation}: authentication could not complete.")
    return KmsRefusedError(f"Azure Key Vault {operation} was refused with status {status or type(exc).__name__}.")


class AzureKeyVaultProvider:
    """Envelope encryption with the data key wrapped by an Azure Key Vault RSA key."""

    def __init__(self, credential: TokenCredential, *, timeout: tuple[float, float]) -> None:
        self._credential = credential
        self._timeout = timeout
        self._clients: dict[str, CryptographyClient] = {}
        self._lock = threading.Lock()

    def __repr__(self) -> str:
        return "AzureKeyVaultProvider()"

    def _client(self, key_id: str) -> CryptographyClient:
        """One client per key id, reused: each caches the vault's public key."""
        with self._lock:
            client = self._clients.get(key_id)
            if client is None:
                client = make_crypto_client(key_id, self._credential, timeout=self._timeout)
                self._clients[key_id] = client
            return client

    def _wrap(self, key_id: str, dek: bytes) -> bytes:
        try:
            wrapped = self._client(key_id).wrap_key(_WRAP_ALGORITHM, dek).encrypted_key
        except AzureError as exc:
            raise map_error("wrap", exc) from exc
        if not wrapped or len(wrapped) >= 1 << (8 * _LENGTH_BYTES):
            raise KmsError("Azure Key Vault wrap returned no usable wrapped key.")
        return wrapped

    def _unwrap(self, key_id: str, wrapped: bytes) -> bytes:
        try:
            dek = self._client(key_id).unwrap_key(_WRAP_ALGORITHM, wrapped).key
        except AzureError as exc:
            raise map_error("unwrap", exc) from exc
        if len(dek) != DEK_BYTES:
            raise KmsRefusedError("Azure Key Vault unwrapped a key of the wrong length.")
        return dek

    def encrypt(self, *, key_id: str, plaintext: bytes, purpose: str) -> str:
        dek = os.urandom(DEK_BYTES)
        sealed = envelope.seal(dek, plaintext, purpose)
        wrapped = self._wrap(key_id, dek)
        blob = AZURE_FORMAT_VERSION + len(wrapped).to_bytes(_LENGTH_BYTES, "big") + wrapped + sealed
        return base64.b64encode(blob).decode("ascii")

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        try:
            raw = base64.b64decode(ciphertext_b64, validate=True)
        except (binascii.Error, ValueError) as exc:
            raise KmsRefusedError("The ciphertext is not valid base64.") from exc
        header = 1 + _LENGTH_BYTES
        if len(raw) < header or raw[:1] != AZURE_FORMAT_VERSION:
            raise KmsRefusedError("The ciphertext is not in the Azure envelope format.")
        length = int.from_bytes(raw[1:header], "big")
        wrapped, sealed = raw[header : header + length], raw[header + length :]
        if len(wrapped) != length or not length:
            raise KmsRefusedError("The ciphertext is truncated.")
        return envelope.open_sealed(self._unwrap(key_id, wrapped), sealed, purpose)

    def generate_data_key(self, *, key_id: str, purpose: str) -> tuple[bytes, str]:
        # The wrapped form is a whole envelope around the key, so it is bound to
        # the purpose like every other ciphertext of this backend.
        dek = os.urandom(DEK_BYTES)
        return dek, self.encrypt(key_id=key_id, plaintext=dek, purpose=purpose)


def build_azure_provider() -> AzureKeyVaultProvider:
    """The Azure provider from ``AZURE_*`` environment variables."""
    credential = make_credential(
        tenant_id=config.env("AZURE_TENANT_ID"),
        client_id=config.env("AZURE_CLIENT_ID"),
        client_secret=config.env_secret("AZURE_CLIENT_SECRET"),
    )
    timeout = (
        config.positive_float("AZURE_KEY_VAULT_CONNECT_TIMEOUT_SECONDS", 5.0),
        config.positive_float("AZURE_KEY_VAULT_READ_TIMEOUT_SECONDS", 10.0),
    )
    return AzureKeyVaultProvider(credential, timeout=timeout)
