"""Azure Key Vault as the key and signing backend (``core.vendors.keys.azure``, ``core.vendors.signing.azure``).

Nothing here reaches Azure. ``CryptographyClient`` is replaced by a fake that
wraps, unwraps and signs with a real local RSA key — RSA-OAEP-256 and
RSASSA-PKCS1-v1_5 over SHA-256, the same operations Key Vault performs — and
raises the SDK's own exception types, so the envelope format, the purpose
binding, the error mapping and the JWT signatures all run for real.

The same contract the OCI and file backends meet: a round trip, the purpose
bound into every ciphertext, typed errors with no service text, and a client
with explicit timeouts and no SDK retries.
"""
from __future__ import annotations

import base64
import os
from pathlib import Path
from types import SimpleNamespace

import pytest
from azure.core.exceptions import HttpResponseError, ServiceRequestError
from azure.identity import ClientSecretCredential, CredentialUnavailableError, ManagedIdentityCredential
from azure.keyvault.keys.crypto import KeyWrapAlgorithm, SignatureAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa, utils
from pydantic import ValidationError

import core.auth.signing as signing
from core.auth.signing import build_keyring
from core.auth.tokens import ACCESS_TYPE, mint_tokens, verify
from core.settings import SigningSettings
from core.vendors.keys import azure as azure_keys
from core.vendors.keys import factory as key_factory
from core.vendors.keys.base import KmsConfigError, KmsRefusedError, KmsUnavailableError
from core.vendors.keys.file import FileKeyProvider
from core.vendors.signing.azure import AzureKeyVaultSigner
from core.vendors.signing.base import SigningConfigError, SigningError

_VAULT_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_KEY_ID = "https://magenticx-test.vault.azure.net/keys/bridge/0123456789abcdef"
_OAEP = padding.OAEP(mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


class _FakeVault:
    """Stands in for ``CryptographyClient``: real RSA operations, recorded calls."""

    def __init__(self, key: rsa.RSAPrivateKey = _VAULT_KEY) -> None:
        self.key = key
        self.calls: list[tuple[str, object]] = []
        self.built: list[dict] = []
        self.error: Exception | None = None

    def factory(self, key_id, credential, **kwargs):
        self.built.append({"key_id": key_id, "credential": credential, **kwargs})
        return self

    def _check(self, name: str, algorithm) -> None:
        self.calls.append((name, algorithm))
        if self.error is not None:
            raise self.error

    def wrap_key(self, algorithm, key: bytes):
        self._check("wrap_key", algorithm)
        return SimpleNamespace(encrypted_key=self.key.public_key().encrypt(key, _OAEP))

    def unwrap_key(self, algorithm, encrypted_key: bytes):
        self._check("unwrap_key", algorithm)
        return SimpleNamespace(key=self.key.decrypt(encrypted_key, _OAEP))

    def sign(self, algorithm, digest: bytes):
        self._check("sign", algorithm)
        self.calls[-1] = ("sign", (algorithm, digest))
        return SimpleNamespace(signature=self.key.sign(digest, padding.PKCS1v15(), utils.Prehashed(hashes.SHA256())))


@pytest.fixture
def vault(monkeypatch) -> _FakeVault:
    fake = _FakeVault()
    monkeypatch.setattr(azure_keys, "CryptographyClient", fake.factory)
    return fake


@pytest.fixture
def provider(vault) -> azure_keys.AzureKeyVaultProvider:
    credential = ClientSecretCredential("tenant", "client", "not-a-real-secret")
    return azure_keys.AzureKeyVaultProvider(credential, timeout=(5.0, 10.0))


def _http_error(status: int) -> HttpResponseError:
    error = HttpResponseError(message="the vault said something secret")
    error.status_code = status
    return error


# --------------------------------------------------------------------------
# Keys: the envelope
# --------------------------------------------------------------------------
def test_round_trip_wraps_only_the_data_key(provider, vault):
    ciphertext = provider.encrypt(key_id=_KEY_ID, plaintext=b"the payload", purpose="session_hmac_key")

    assert provider.decrypt(key_id=_KEY_ID, ciphertext_b64=ciphertext, purpose="session_hmac_key") == b"the payload"
    raw = base64.b64decode(ciphertext)
    assert raw[:1] == b"\x02"
    assert b"the payload" not in raw
    assert [name for name, _ in vault.calls] == ["wrap_key", "unwrap_key"]
    assert all(algorithm == KeyWrapAlgorithm.rsa_oaep_256 for _, algorithm in vault.calls)


def test_every_ciphertext_has_its_own_data_key(provider):
    first = provider.encrypt(key_id=_KEY_ID, plaintext=b"same", purpose="p")
    second = provider.encrypt(key_id=_KEY_ID, plaintext=b"same", purpose="p")
    assert first != second


def test_a_ciphertext_does_not_open_under_another_purpose(provider):
    ciphertext = provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="async_launch_key")
    with pytest.raises(KmsRefusedError):
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64=ciphertext, purpose="log_redaction_key")


def test_generate_data_key_returns_a_wrapped_key_bound_to_its_purpose(provider):
    dek, wrapped = provider.generate_data_key(key_id=_KEY_ID, purpose="parked_dek")

    assert len(dek) == 32
    assert provider.decrypt(key_id=_KEY_ID, ciphertext_b64=wrapped, purpose="parked_dek") == dek
    with pytest.raises(KmsRefusedError):
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64=wrapped, purpose="user_secret_dek")


@pytest.mark.parametrize(
    "ciphertext",
    [
        "not base64!",
        base64.b64encode(b"\x02").decode(),
        base64.b64encode(b"\x02\x01\x00short").decode(),
        base64.b64encode(b"\x02\x00\x00" + os.urandom(40)).decode(),
    ],
)
def test_malformed_ciphertexts_are_refused(provider, ciphertext):
    with pytest.raises(KmsRefusedError):
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64=ciphertext, purpose="p")


def test_a_file_backend_ciphertext_is_not_mistaken_for_an_azure_one(provider):
    # Moving between backends must fail closed, never decrypt garbage.
    local = FileKeyProvider(os.urandom(32)).encrypt(key_id="dev", plaintext=b"k", purpose="p")
    with pytest.raises(KmsRefusedError, match="Azure envelope"):
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64=local, purpose="p")


def test_a_tampered_wrapped_key_is_refused(provider):
    raw = bytearray(base64.b64decode(provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")))
    raw[10] ^= 0x01  # inside the wrapped data key
    with pytest.raises((KmsRefusedError, ValueError)):
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64=base64.b64encode(bytes(raw)).decode(), purpose="p")


def test_the_client_has_explicit_timeouts_and_no_sdk_retries(provider, vault):
    provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")
    provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")

    # One client per key id, reused.
    assert len(vault.built) == 1
    built = vault.built[0]
    assert built["key_id"] == _KEY_ID
    assert (built["connection_timeout"], built["read_timeout"], built["retry_total"]) == (5.0, 10.0, 0)


@pytest.mark.parametrize("key_id", ["http://vault.example/keys/k/1", "ocid1.key.oc1..x", "https://vault.example/secrets/k/1"])
def test_a_key_id_must_be_a_key_vault_key_identifier(provider, key_id):
    with pytest.raises(KmsConfigError):
        provider.encrypt(key_id=key_id, plaintext=b"k", purpose="p")


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (_http_error(500), KmsUnavailableError),
        (_http_error(503), KmsUnavailableError),
        (_http_error(429), KmsUnavailableError),
        (_http_error(403), KmsRefusedError),
        (_http_error(404), KmsRefusedError),
        (_http_error(400), KmsRefusedError),
        (ServiceRequestError("connection refused"), KmsUnavailableError),
        (CredentialUnavailableError("no managed identity here"), KmsConfigError),
    ],
)
def test_azure_errors_map_to_typed_errors_without_detail(provider, vault, error, expected):
    vault.error = error
    with pytest.raises(expected) as info:
        provider.encrypt(key_id=_KEY_ID, plaintext=b"SECRET-PLAINTEXT", purpose="p")
    message = str(info.value)
    for detail in ("SECRET-PLAINTEXT", "something secret", "connection refused", "managed identity here"):
        assert detail not in message


# --------------------------------------------------------------------------
# Keys: configuration
# --------------------------------------------------------------------------
@pytest.fixture
def azure_env(monkeypatch, vault):
    for name in ("AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET", "AZURE_CLIENT_SECRET_FILE"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("KMS_BACKEND", "azure")
    key_factory.get_key_provider.cache_clear()
    yield monkeypatch
    key_factory.get_key_provider.cache_clear()


def test_the_factory_builds_the_azure_backend_with_a_service_principal(azure_env):
    azure_env.setenv("AZURE_TENANT_ID", "tenant")
    azure_env.setenv("AZURE_CLIENT_ID", "client")
    azure_env.setenv("AZURE_CLIENT_SECRET", "secret")

    provider = key_factory.get_key_provider()

    assert isinstance(provider, azure_keys.AzureKeyVaultProvider)
    assert isinstance(provider._credential, ClientSecretCredential)
    assert "secret" not in repr(provider)


def test_no_secret_means_the_managed_identity(azure_env):
    provider = key_factory.get_key_provider()
    assert isinstance(provider._credential, ManagedIdentityCredential)


def test_a_secret_without_its_tenant_and_client_is_refused(azure_env):
    azure_env.setenv("AZURE_CLIENT_SECRET", "secret")
    with pytest.raises(KmsConfigError, match="AZURE_TENANT_ID"):
        key_factory.get_key_provider()


# --------------------------------------------------------------------------
# Signing: session JWTs signed in Key Vault
# --------------------------------------------------------------------------
def _public_pem(key: rsa.RSAPrivateKey) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo)


def _azure_signing(tmp_path: Path, **overrides) -> SigningSettings:
    values = {
        "SESSION_SIGNING_BACKEND": "azure",
        "SESSION_SIGNING_ACTIVE_KID": 100,
        "SESSION_SIGNING_KEYS": f"100:{_KEY_ID}",
        "SESSION_SIGNING_PUBLIC_KEYS_DIR": str(tmp_path),
        "AZURE_TENANT_ID": "tenant",
        "AZURE_CLIENT_ID": "client",
        "azure_client_secret": "secret",
    }
    values.update(overrides)
    return SigningSettings(_env_file=None, **values)


async def test_a_session_token_is_signed_in_the_vault_and_verifies(tmp_path, vault, monkeypatch):
    (tmp_path / "100.pem").write_bytes(_public_pem(_VAULT_KEY))
    keyring = build_keyring(_azure_signing(tmp_path))
    monkeypatch.setattr(signing, "_keyring", keyring)

    issued = await mint_tokens("user-with-a-recognisable-id")

    signs = [args for name, args in vault.calls if name == "sign"]
    assert len(signs) == 2
    for algorithm, digest in signs:
        # Only a SHA-256 digest leaves the process, never the claims.
        assert algorithm == SignatureAlgorithm.rs256
        assert len(digest) == 32
    assert vault.built[0]["key_id"] == _KEY_ID
    assert vault.built[0]["retry_total"] == 0
    claims = await verify(issued.access_token, ACCESS_TYPE)
    assert claims["sub"] == "user-with-a-recognisable-id"


async def test_a_vault_failure_issues_no_token(vault):
    vault.error = _http_error(503)
    signer = AzureKeyVaultSigner(vault)
    with pytest.raises(SigningError) as info:
        await signer.sign(b"header.claims")
    assert "something secret" not in str(info.value)


def test_azure_signing_needs_key_identifiers_not_ocids(tmp_path):
    with pytest.raises(ValidationError, match="not Azure Key Vault key identifiers"):
        _azure_signing(tmp_path, SESSION_SIGNING_KEYS="100:ocid1.keyversion.oc1..x")


def test_azure_signing_with_a_secret_needs_its_tenant_and_client(tmp_path):
    with pytest.raises(ValidationError, match="AZURE_TENANT_ID"):
        _azure_signing(tmp_path, AZURE_TENANT_ID=None)


def test_azure_signing_refuses_a_bad_public_key_file(tmp_path, vault):
    (tmp_path / "100.pem").write_bytes(b"not a pem")
    with pytest.raises(SigningConfigError):
        build_keyring(_azure_signing(tmp_path))
