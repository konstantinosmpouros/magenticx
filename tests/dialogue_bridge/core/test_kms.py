"""The key package (plan 48): the bridge's key providers and boot unwrap.

The file backend is the real local-dev implementation and runs for real here.
OCI is replaced by a fake ``KmsCryptoClient`` that records every request and
raises the SDK's own exception types, so the real request construction and
error mapping run without a network call.

The file-backend ciphertext format and AAD are shared byte for byte with the
agents and rag_service copies of ``core.vendors.keys``; the interop tests pin
them, and ``test_vendor_keys_copies`` keeps the three copies identical. The
Azure backend has its own module, ``test_vendor_azure``.
"""
from __future__ import annotations

import base64
import json
import logging
import os
from types import SimpleNamespace

import oci
import pytest
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from engine.conversations.attachments import (
    generate_docx_preview_token,
    validate_docx_preview_token,
)

from core.vendors.keys import factory as key_factory
from core.vendors.keys import unwrap
from core.vendors.keys.base import KmsConfigError, KmsRefusedError, KmsUnavailableError, associated_data
from core.vendors.keys.file import FileKeyProvider
from core.vendors.keys.oci import OciKeyProvider
from core.settings import LoggingSettings, SessionSettings

_DEV_KEY = os.urandom(32)
_KEY_ID = "ocid1.key.oc1..test"


@pytest.fixture
def file_provider() -> FileKeyProvider:
    return FileKeyProvider(_DEV_KEY)


@pytest.fixture
def use_provider(monkeypatch):
    """Install a provider as the process-wide one for the duration of a test.

    ``None`` means "build it from the environment", through the real cached factory.
    """

    def install(provider):
        if provider is None:
            key_factory.get_key_provider.cache_clear()
        else:
            monkeypatch.setattr(key_factory, "get_key_provider", lambda: provider)
        return provider

    yield install
    getattr(key_factory.get_key_provider, "cache_clear", lambda: None)()


@pytest.fixture
def no_sleep(monkeypatch):
    """Record the boot-retry waits instead of sleeping through them."""
    delays: list[float] = []
    monkeypatch.setattr(unwrap, "_sleep", delays.append)
    return delays


# --------------------------------------------------------------------------
# AAD and the file backend's format
# --------------------------------------------------------------------------
def test_associated_data_names_app_and_purpose_only():
    assert associated_data("parked_dek") == {"app": "magenticx", "purpose": "parked_dek", "v": "1"}


def test_file_ciphertext_matches_the_shared_format(file_provider):
    """base64(0x01 || nonce || AESGCM) with the canonical JSON AAD — the format
    every service's copy reads, so a blob from one opens in another."""
    aad = json.dumps(associated_data("log_redaction_key"), sort_keys=True, separators=(",", ":")).encode()
    assert aad == b'{"app":"magenticx","purpose":"log_redaction_key","v":"1"}'

    raw = base64.b64decode(file_provider.encrypt(key_id=_KEY_ID, plaintext=b"secret", purpose="log_redaction_key"))
    assert raw[:1] == b"\x01"
    assert AESGCM(_DEV_KEY).decrypt(raw[1:13], raw[13:], aad) == b"secret"

    # And the other way: a hand-built blob in the format opens.
    nonce = os.urandom(12)
    blob = base64.b64encode(b"\x01" + nonce + AESGCM(_DEV_KEY).encrypt(nonce, b"other", aad)).decode()
    assert file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="log_redaction_key") == b"other"


def test_file_round_trip(file_provider):
    blob = file_provider.encrypt(key_id=_KEY_ID, plaintext=b"\x00key bytes\xff", purpose="session_hmac_key")
    assert file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="session_hmac_key") == b"\x00key bytes\xff"


def test_file_generate_data_key_wraps_what_it_returns(file_provider):
    dek, wrapped = file_provider.generate_data_key(key_id=_KEY_ID, purpose="parked_dek")
    assert len(dek) == 32
    assert file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=wrapped, purpose="parked_dek") == dek
    assert file_provider.generate_data_key(key_id=_KEY_ID, purpose="parked_dek")[0] != dek


def test_a_blob_for_another_purpose_is_refused(file_provider):
    blob = file_provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="session_hmac_key")
    with pytest.raises(KmsRefusedError):
        file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="log_redaction_key")


def test_a_blob_under_another_dev_key_is_refused(file_provider):
    blob = FileKeyProvider(os.urandom(32)).encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")
    with pytest.raises(KmsRefusedError):
        file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="p")


@pytest.mark.parametrize("position", [0, 5, 20, -1])
def test_a_tampered_blob_is_refused(file_provider, position):
    raw = bytearray(base64.b64decode(file_provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")))
    raw[position] ^= 0x01
    with pytest.raises(KmsRefusedError):
        file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=base64.b64encode(bytes(raw)).decode(), purpose="p")


@pytest.mark.parametrize("blob", ["", "not base64!", base64.b64encode(b"\x01short").decode()])
def test_malformed_blobs_are_refused(file_provider, blob):
    with pytest.raises(KmsRefusedError):
        file_provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="p")


# --------------------------------------------------------------------------
# Building the provider from the environment
# --------------------------------------------------------------------------
def test_no_backend_means_no_provider(monkeypatch, use_provider):
    use_provider(None)
    monkeypatch.delenv("KMS_BACKEND", raising=False)
    with pytest.raises(KmsConfigError):
        key_factory.get_key_provider()


def test_an_unknown_backend_is_refused(monkeypatch, use_provider):
    use_provider(None)
    monkeypatch.setenv("KMS_BACKEND", "vault")
    with pytest.raises(KmsConfigError):
        key_factory.get_key_provider()


@pytest.mark.parametrize("value", ["", "!!!", base64.b64encode(os.urandom(16)).decode(), base64.b64encode(os.urandom(33)).decode()])
def test_the_dev_key_must_be_exactly_32_bytes_of_base64(monkeypatch, use_provider, value):
    use_provider(None)
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.delenv("KMS_DEV_KEY_FILE", raising=False)
    monkeypatch.setenv("KMS_DEV_KEY", value)
    with pytest.raises(KmsConfigError):
        key_factory.get_key_provider()


def test_the_dev_key_file_is_read_and_the_provider_cached(monkeypatch, use_provider, tmp_path):
    use_provider(None)
    key_file = tmp_path / "dev_kms_key"
    key_file.write_text(base64.b64encode(_DEV_KEY).decode() + "\n")
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY_FILE", str(key_file))

    provider = key_factory.get_key_provider()
    assert isinstance(provider, FileKeyProvider)
    assert key_factory.get_key_provider() is provider
    blob = FileKeyProvider(_DEV_KEY).encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="p")
    assert provider.decrypt(key_id=_KEY_ID, ciphertext_b64=blob, purpose="p") == b"k"


def test_providers_never_show_key_material(file_provider):
    assert base64.b64encode(_DEV_KEY).decode() not in repr(file_provider)
    assert _DEV_KEY.hex() not in repr(file_provider)


# --------------------------------------------------------------------------
# The OCI backend, against a fake client
# --------------------------------------------------------------------------
_API_KEY_PEM = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
).decode("ascii")


class _FakeCryptoClient:
    """Stands in for ``KmsCryptoClient``: answers like OCI and records requests."""

    def __init__(self) -> None:
        self.requests: list = []
        self.error: Exception | None = None
        self.client_kwargs: dict = {}
        self.dek = os.urandom(32)

    def factory(self, config, service_endpoint, **kwargs):
        self.client_kwargs = {"config": config, "service_endpoint": service_endpoint, **kwargs}
        return self

    def _answer(self, details, **data):
        self.requests.append(details)
        if self.error is not None:
            raise self.error
        return SimpleNamespace(data=SimpleNamespace(**data))

    def decrypt(self, details):
        return self._answer(details, plaintext=base64.b64encode(b"unwrapped").decode())

    def encrypt(self, details):
        return self._answer(details, ciphertext="CIPHERTEXT==")

    def generate_data_encryption_key(self, details):
        return self._answer(details, plaintext=base64.b64encode(self.dek).decode(), ciphertext="WRAPPED==")


@pytest.fixture
def oci_env(monkeypatch, use_provider):
    use_provider(None)
    env = {
        "KMS_BACKEND": "oci",
        "OCI_KMS_CRYPTO_ENDPOINT": "https://test-crypto.kms.eu-frankfurt-1.oraclecloud.com",
        "OCI_USER_OCID": "ocid1.user.oc1..signer",
        "OCI_TENANCY_OCID": "ocid1.tenancy.oc1..tenancy",
        "OCI_API_KEY_FINGERPRINT": ":".join(["ab"] * 16),
        "OCI_REGION": "eu-frankfurt-1",
        "OCI_API_PRIVATE_KEY": _API_KEY_PEM,
    }
    monkeypatch.delenv("OCI_API_PRIVATE_KEY_FILE", raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return env


@pytest.fixture
def fake_client(monkeypatch, oci_env):
    client = _FakeCryptoClient()
    monkeypatch.setattr(oci.key_management, "KmsCryptoClient", client.factory)
    return client


def test_the_oci_client_is_built_like_the_signer(fake_client):
    provider = key_factory.get_key_provider()

    assert isinstance(provider, OciKeyProvider)
    kwargs = fake_client.client_kwargs
    assert kwargs["service_endpoint"] == "https://test-crypto.kms.eu-frankfurt-1.oraclecloud.com"
    assert kwargs["timeout"] == (5.0, 10.0)
    assert isinstance(kwargs["retry_strategy"], oci.retry.NoneRetryStrategy)
    assert kwargs["config"]["key_content"] == _API_KEY_PEM.strip()


def test_the_oci_backend_names_missing_config(monkeypatch, oci_env):
    monkeypatch.delenv("OCI_REGION")
    monkeypatch.delenv("OCI_API_PRIVATE_KEY")
    with pytest.raises(KmsConfigError, match="OCI_REGION") as info:
        key_factory.get_key_provider()
    assert "OCI_API_PRIVATE_KEY_FILE" in str(info.value)


def test_the_oci_endpoint_must_be_https(monkeypatch, oci_env):
    monkeypatch.setenv("OCI_KMS_CRYPTO_ENDPOINT", "http://kms.example")
    with pytest.raises(KmsConfigError):
        key_factory.get_key_provider()


def test_oci_requests_carry_key_id_and_purpose_aad(fake_client):
    provider = key_factory.get_key_provider()

    assert provider.decrypt(key_id=_KEY_ID, ciphertext_b64="WRAPPED==", purpose="session_hmac_key") == b"unwrapped"
    assert provider.encrypt(key_id=_KEY_ID, plaintext=b"k", purpose="agent_runtime_aes_key") == "CIPHERTEXT=="
    dek, wrapped = provider.generate_data_key(key_id=_KEY_ID, purpose="parked_dek")
    assert (dek, wrapped) == (fake_client.dek, "WRAPPED==")

    decrypt, encrypt, generate = fake_client.requests
    assert decrypt.key_id == _KEY_ID
    assert decrypt.ciphertext == "WRAPPED=="
    assert decrypt.associated_data == associated_data("session_hmac_key")
    assert encrypt.plaintext == base64.b64encode(b"k").decode()
    assert encrypt.associated_data == associated_data("agent_runtime_aes_key")
    assert generate.include_plaintext_key is True
    assert (generate.key_shape.algorithm, generate.key_shape.length) == ("AES", 32)
    assert generate.associated_data == associated_data("parked_dek")


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (oci.exceptions.ServiceError(500, "InternalServerError", {}, "boom"), KmsUnavailableError),
        (oci.exceptions.ServiceError(503, "ServiceUnavailable", {}, "boom"), KmsUnavailableError),
        (oci.exceptions.ServiceError(429, "TooManyRequests", {}, "slow down"), KmsUnavailableError),
        (oci.exceptions.ServiceError(404, "NotAuthorizedOrNotFound", {}, "no"), KmsRefusedError),
        (oci.exceptions.ServiceError(400, "InvalidParameter", {}, "bad aad"), KmsRefusedError),
        (oci.exceptions.RequestException("reset"), KmsUnavailableError),
        (oci.exceptions.ConnectTimeout("timeout"), KmsUnavailableError),
        (requests.exceptions.ConnectionError("refused"), KmsUnavailableError),
        (oci.exceptions.ClientError("client"), KmsUnavailableError),
    ],
)
def test_oci_errors_map_to_typed_errors_without_detail(fake_client, error, expected):
    provider = key_factory.get_key_provider()
    fake_client.error = error

    with pytest.raises(expected) as info:
        provider.decrypt(key_id=_KEY_ID, ciphertext_b64="SECRET-CIPHERTEXT", purpose="p")
    message = str(info.value)
    assert "SECRET-CIPHERTEXT" not in message
    for detail in ("boom", "slow down", "bad aad"):
        assert detail not in message


# --------------------------------------------------------------------------
# unwrap_secret — the boot path
# --------------------------------------------------------------------------
class _FlakyProvider:
    """A provider that fails ``failures`` times with ``error``, then answers."""

    def __init__(self, plaintext: bytes, *, failures: int = 0, error: Exception | None = None) -> None:
        self.plaintext = plaintext
        self.failures = failures
        self.error = error or KmsUnavailableError("down")
        self.calls: list[dict] = []

    def decrypt(self, **kwargs):
        self.calls.append(kwargs)
        if len(self.calls) <= self.failures:
            raise self.error
        return self.plaintext


def _set_wrapped(monkeypatch, name: str, *, key_id: str | None = _KEY_ID, wrapped: str = "WRAPPED==") -> None:
    monkeypatch.setenv(f"{name}_WRAPPED", wrapped)
    if key_id is None:
        monkeypatch.delenv(f"{name}_KMS_KEY_ID", raising=False)
    else:
        monkeypatch.setenv(f"{name}_KMS_KEY_ID", key_id)


def test_unwrap_returns_none_when_nothing_is_wrapped(monkeypatch, use_provider):
    provider = use_provider(_FlakyProvider(b"k"))
    monkeypatch.delenv("MY_SECRET_WRAPPED", raising=False)

    assert unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex") is None
    assert provider.calls == []


def test_unwrap_hex(monkeypatch, use_provider):
    key = os.urandom(32)
    provider = use_provider(_FlakyProvider(key))
    _set_wrapped(monkeypatch, "MY_SECRET")

    assert unwrap.unwrap_secret("MY_SECRET", purpose="session_hmac_key", encoding="hex") == key.hex()
    assert provider.calls == [{"key_id": _KEY_ID, "ciphertext_b64": "WRAPPED==", "purpose": "session_hmac_key"}]


def test_unwrap_utf8(monkeypatch, use_provider):
    use_provider(_FlakyProvider(b"an-existing-string-key"))
    _set_wrapped(monkeypatch, "MY_SECRET")

    assert unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="utf8") == "an-existing-string-key"


def test_unwrap_needs_a_key_id(monkeypatch, use_provider):
    """A real key service never guesses a key: an unset id is refused."""
    use_provider(_FlakyProvider(b"k"))
    monkeypatch.setenv("KMS_BACKEND", "oci")
    _set_wrapped(monkeypatch, "MY_SECRET", key_id=None)

    with pytest.raises(KmsConfigError):
        unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex")


def test_the_file_backend_needs_no_key_id(monkeypatch, use_provider):
    """It has one dev key and ignores ids, so the local compose names none."""
    use_provider(_FlakyProvider(b"k"))
    monkeypatch.setenv("KMS_BACKEND", "file")
    _set_wrapped(monkeypatch, "MY_SECRET", key_id=None)

    assert unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex") == b"k".hex()


def test_unwrap_retries_an_unavailable_kms_then_succeeds(monkeypatch, use_provider, no_sleep):
    provider = use_provider(_FlakyProvider(b"k", failures=2))
    _set_wrapped(monkeypatch, "MY_SECRET")

    assert unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex") == b"k".hex()
    assert len(provider.calls) == 3
    assert len(no_sleep) == 2
    assert 1.5 <= no_sleep[0] <= 2.5
    assert 3.0 <= no_sleep[1] <= 5.0


def test_unwrap_gives_up_after_five_attempts(monkeypatch, use_provider, no_sleep):
    provider = use_provider(_FlakyProvider(b"k", failures=99))
    _set_wrapped(monkeypatch, "MY_SECRET")

    with pytest.raises(KmsUnavailableError):
        unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex")
    assert len(provider.calls) == 5
    assert len(no_sleep) == 4
    assert sum(no_sleep) <= 60


@pytest.mark.parametrize("error", [KmsRefusedError("no"), KmsConfigError("bad")])
def test_unwrap_does_not_retry_a_refusal(monkeypatch, use_provider, no_sleep, error):
    provider = use_provider(_FlakyProvider(b"k", failures=99, error=error))
    _set_wrapped(monkeypatch, "MY_SECRET")

    with pytest.raises(type(error)):
        unwrap.unwrap_secret("MY_SECRET", purpose="p", encoding="hex")
    assert len(provider.calls) == 1
    assert no_sleep == []


def test_unwrap_logs_names_never_values(monkeypatch, use_provider, caplog):
    key = os.urandom(32)
    use_provider(_FlakyProvider(key))
    _set_wrapped(monkeypatch, "MY_SECRET", wrapped="WRAPPED-CIPHERTEXT==")

    with caplog.at_level(logging.INFO, logger=unwrap.__name__):
        unwrap.unwrap_secret("MY_SECRET", purpose="session_hmac_key", encoding="hex")

    record = next(r for r in caplog.records if getattr(r, "event", None) == "kms_secret_unwrapped")
    assert record.event_data == {"key_name": "MY_SECRET", "kms_purpose": "session_hmac_key"}
    dumped = " ".join(f"{r.getMessage()} {getattr(r, 'event_data', '')}" for r in caplog.records)
    assert key.hex() not in dumped
    assert "WRAPPED-CIPHERTEXT" not in dumped


# --------------------------------------------------------------------------
# Settings: a wrapped key wins over the plaintext form
# --------------------------------------------------------------------------
@pytest.fixture
def dev_kms(use_provider):
    return use_provider(FileKeyProvider(_DEV_KEY))


def test_a_wrapped_session_secret_wins_over_the_plaintext_one(monkeypatch, dev_kms):
    key = os.urandom(32)
    wrapped = dev_kms.encrypt(key_id=_KEY_ID, plaintext=key, purpose="session_hmac_key")
    _set_wrapped(monkeypatch, "SESSION_TOKEN_SECRET", wrapped=wrapped)
    monkeypatch.setenv("SESSION_TOKEN_SECRET", "the-old-plaintext-secret")

    assert SessionSettings(_env_file=None).token_secret.get_secret_value() == key.hex()


def test_a_wrapped_redaction_secret_wins_over_the_plaintext_one(monkeypatch, dev_kms):
    key = os.urandom(32)
    wrapped = dev_kms.encrypt(key_id=_KEY_ID, plaintext=key, purpose="log_redaction_key")
    _set_wrapped(monkeypatch, "LOG_REDACTION_SECRET", wrapped=wrapped)
    monkeypatch.setenv("LOG_REDACTION_SECRET", "the-old-plaintext-secret")

    assert LoggingSettings(_env_file=None).redaction_secret.get_secret_value() == key.hex()


def test_without_a_wrapped_value_the_plaintext_form_still_works(monkeypatch, dev_kms):
    """Release R1 accepts both forms."""
    monkeypatch.delenv("SESSION_TOKEN_SECRET_WRAPPED", raising=False)
    monkeypatch.delenv("LOG_REDACTION_SECRET_WRAPPED", raising=False)
    monkeypatch.delenv("SESSION_TOKEN_SECRET_FILE", raising=False)
    monkeypatch.delenv("LOG_REDACTION_SECRET_FILE", raising=False)
    monkeypatch.setenv("SESSION_TOKEN_SECRET", "plain-session")
    monkeypatch.setenv("LOG_REDACTION_SECRET", "plain-redaction")

    assert SessionSettings(_env_file=None).token_secret.get_secret_value() == "plain-session"
    assert LoggingSettings(_env_file=None).redaction_secret.get_secret_value() == "plain-redaction"


def test_a_key_wrapped_for_another_purpose_stops_the_boot(monkeypatch, dev_kms):
    """The redaction blob pasted into the session slot must not load."""
    wrapped = dev_kms.encrypt(key_id=_KEY_ID, plaintext=os.urandom(32), purpose="log_redaction_key")
    _set_wrapped(monkeypatch, "SESSION_TOKEN_SECRET", wrapped=wrapped)

    with pytest.raises(KmsRefusedError):
        SessionSettings(_env_file=None)


def test_preview_tokens_sign_and_verify_with_the_unwrapped_key(monkeypatch, dev_kms):
    """The HMAC consumers read the same field, so they need no change."""
    wrapped = dev_kms.encrypt(key_id=_KEY_ID, plaintext=os.urandom(32), purpose="session_hmac_key")
    _set_wrapped(monkeypatch, "SESSION_TOKEN_SECRET", wrapped=wrapped)
    secret = SessionSettings(_env_file=None).token_secret.get_secret_value()

    token = generate_docx_preview_token("blob-1", "application/vnd.ms-powerpoint", secret, ttl=60)
    assert validate_docx_preview_token(token, secret) == ("blob-1", "application/vnd.ms-powerpoint")
    assert validate_docx_preview_token(token, "the-old-plaintext-secret") is None
