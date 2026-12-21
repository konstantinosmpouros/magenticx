"""Tests for rag's copy of ``core.vendors.keys`` and the KMS-wrapped log-redaction key (plan 48).

The OCI backend is exercised with a fake crypto client, so nothing here ever
reaches OCI. The file backend uses a throwaway dev key generated per test.
"""
from __future__ import annotations

import base64
import importlib
import logging
import os
import sys
from pathlib import Path
from types import SimpleNamespace

import oci
import pytest
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = Path(__file__).resolve().parents[2]
SERVICE_ROOT = ROOT / "magenticx" / "rag_service"
MAGENTICX_ROOT = ROOT / "magenticx"

_KMS_ENV = (
    "KMS_BACKEND",
    "KMS_DEV_KEY",
    "KMS_DEV_KEY_FILE",
    "OCI_KMS_CRYPTO_ENDPOINT",
    "OCI_USER_OCID",
    "OCI_TENANCY_OCID",
    "OCI_API_KEY_FINGERPRINT",
    "OCI_REGION",
    "OCI_API_PRIVATE_KEY",
    "OCI_API_PRIVATE_KEY_FILE",
    "OCI_KMS_CONNECT_TIMEOUT_SECONDS",
    "OCI_KMS_READ_TIMEOUT_SECONDS",
    "LOG_REDACTION_SECRET",
    "LOG_REDACTION_SECRET_FILE",
    "LOG_REDACTION_SECRET_WRAPPED",
    "LOG_REDACTION_SECRET_KMS_KEY_ID",
    "REDACTION_SECRET",
    "TEST_SECRET_WRAPPED",
    "TEST_SECRET_KMS_KEY_ID",
)


def _purge_service_modules() -> None:
    """Drop every module loaded from a service tree so ``core.*`` re-imports from rag.

    A plain prefix check, not ``Path.resolve``: resolving the thousands of
    modules ``oci`` loads costs about half a second per test on Windows.
    """
    root = os.path.normcase(str(MAGENTICX_ROOT.resolve())) + os.sep
    for name, module in list(sys.modules.items()):
        file_path = getattr(module, "__file__", None)
        if file_path and os.path.normcase(os.path.abspath(file_path)).startswith(root):
            sys.modules.pop(name, None)


@pytest.fixture
def kms(monkeypatch, tmp_path):
    """Freshly imported rag ``core.vendors.keys`` modules with a clean KMS environment."""
    for name in _KMS_ENV:
        monkeypatch.delenv(name, raising=False)
    # Settings read `.env` from the cwd; keep a stray one out of the tests.
    monkeypatch.chdir(tmp_path)
    # `core/__init__.py` builds the settings, which refuse to load without it.
    monkeypatch.setenv("INTERNAL_SERVICE_SECRET", "rag-test-secret")
    _purge_service_modules()
    monkeypatch.syspath_prepend(str(SERVICE_ROOT))
    module = SimpleNamespace(
        base=importlib.import_module("core.vendors.keys.base"),
        factory=importlib.import_module("core.vendors.keys.factory"),
        file=importlib.import_module("core.vendors.keys.file"),
        oci=importlib.import_module("core.vendors.keys.oci"),
        unwrap=importlib.import_module("core.vendors.keys.unwrap"),
    )
    module.factory.get_key_provider.cache_clear()
    yield module
    _purge_service_modules()


@pytest.fixture
def dev_key(monkeypatch) -> bytes:
    """Configure the file backend with a fresh 32-byte dev key."""
    key = os.urandom(32)
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY", base64.b64encode(key).decode("ascii"))
    return key


@pytest.fixture
def no_sleep(kms, monkeypatch) -> list[float]:
    """Record the boot-retry waits instead of sleeping through them."""
    delays: list[float] = []
    monkeypatch.setattr(kms.unwrap, "_sleep", delays.append)
    return delays


# --- file backend -----------------------------------------------------------


def test_associated_data_names_app_and_purpose_only(kms):
    assert kms.base.associated_data("log_redaction_key") == {
        "app": "magenticx",
        "purpose": "log_redaction_key",
        "v": "1",
    }


def test_file_backend_round_trip(kms, dev_key):
    provider = kms.factory.get_key_provider()
    assert isinstance(provider, kms.file.FileKeyProvider)
    assert kms.factory.get_key_provider() is provider  # cached process-wide

    ciphertext = provider.encrypt(key_id="ignored", plaintext=b"secret bytes", purpose="p1")
    raw = base64.b64decode(ciphertext, validate=True)
    assert raw[:1] == b"\x01"
    assert b"secret bytes" not in raw
    assert provider.decrypt(key_id="other", ciphertext_b64=ciphertext, purpose="p1") == b"secret bytes"


def test_file_backend_generate_data_key(kms, dev_key):
    provider = kms.factory.get_key_provider()
    dek, wrapped = provider.generate_data_key(key_id="k", purpose="p1")
    assert len(dek) == 32
    assert provider.decrypt(key_id="k", ciphertext_b64=wrapped, purpose="p1") == dek


def test_file_backend_ciphertext_matches_shared_format(kms, dev_key):
    """Any service's file backend must open what another one sealed (same spec)."""
    aad = b'{"app":"magenticx","purpose":"log_redaction_key","v":"1"}'
    nonce = os.urandom(12)
    sealed = AESGCM(dev_key).encrypt(nonce, b"cross-service", aad)
    ciphertext = base64.b64encode(b"\x01" + nonce + sealed).decode("ascii")
    provider = kms.factory.get_key_provider()
    assert (
        provider.decrypt(key_id="k", ciphertext_b64=ciphertext, purpose="log_redaction_key")
        == b"cross-service"
    )


def test_file_backend_refuses_other_purpose(kms, dev_key):
    provider = kms.factory.get_key_provider()
    ciphertext = provider.encrypt(key_id="k", plaintext=b"x" * 32, purpose="log_redaction_key")
    with pytest.raises(kms.base.KmsRefusedError):
        provider.decrypt(key_id="k", ciphertext_b64=ciphertext, purpose="session_hmac_key")


def test_file_backend_refuses_other_dev_key(kms, dev_key):
    ciphertext = kms.factory.get_key_provider().encrypt(key_id="k", plaintext=b"data", purpose="p")
    other = kms.file.FileKeyProvider(os.urandom(32))
    with pytest.raises(kms.base.KmsRefusedError):
        other.decrypt(key_id="k", ciphertext_b64=ciphertext, purpose="p")


@pytest.mark.parametrize(
    "mangle",
    [
        pytest.param(lambda raw: raw[:-1] + bytes([raw[-1] ^ 0x01]), id="flipped-tag-bit"),
        pytest.param(lambda raw: raw[:20] + bytes([raw[20] ^ 0x80]) + raw[21:], id="flipped-body-bit"),
        pytest.param(lambda raw: b"\x02" + raw[1:], id="wrong-version"),
        pytest.param(lambda raw: raw[:20], id="truncated"),
    ],
)
def test_file_backend_refuses_tampered_ciphertext(kms, dev_key, mangle):
    provider = kms.factory.get_key_provider()
    ciphertext = provider.encrypt(key_id="k", plaintext=b"payload-bytes", purpose="p")
    tampered = base64.b64encode(mangle(base64.b64decode(ciphertext))).decode("ascii")
    with pytest.raises(kms.base.KmsRefusedError):
        provider.decrypt(key_id="k", ciphertext_b64=tampered, purpose="p")


def test_file_backend_refuses_non_base64(kms, dev_key):
    with pytest.raises(kms.base.KmsRefusedError):
        kms.factory.get_key_provider().decrypt(key_id="k", ciphertext_b64="not base64!!", purpose="p")


def test_dev_key_from_file(kms, monkeypatch, tmp_path):
    key_file = tmp_path / "dev_kms_key"
    key_file.write_text(base64.b64encode(os.urandom(32)).decode("ascii") + "\n")
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY_FILE", str(key_file))
    assert isinstance(kms.factory.get_key_provider(), kms.file.FileKeyProvider)


@pytest.mark.parametrize(
    "value",
    [
        pytest.param(base64.b64encode(os.urandom(16)).decode("ascii"), id="16-bytes"),
        pytest.param("%%%not-base64%%%", id="not-base64"),
        pytest.param("", id="empty"),
    ],
)
def test_bad_dev_key_is_a_config_error(kms, monkeypatch, value):
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY", value)
    with pytest.raises(kms.base.KmsConfigError):
        kms.factory.get_key_provider()


def test_unreadable_dev_key_file_is_a_config_error(kms, monkeypatch, tmp_path):
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY_FILE", str(tmp_path / "missing"))
    with pytest.raises(kms.base.KmsConfigError):
        kms.factory.get_key_provider()


@pytest.mark.parametrize("backend", ["", "vault"])
def test_missing_or_unknown_backend_is_a_config_error(kms, monkeypatch, backend):
    monkeypatch.setenv("KMS_BACKEND", backend)
    with pytest.raises(kms.base.KmsConfigError):
        kms.factory.get_key_provider()


# --- unwrap_secret ----------------------------------------------------------


def _wrap(kms, plaintext: bytes, purpose: str) -> str:
    return kms.factory.get_key_provider().encrypt(key_id="k", plaintext=plaintext, purpose=purpose)


def test_unwrap_secret_returns_none_when_not_wrapped(kms, monkeypatch):
    # No provider is configured either: an unset *_WRAPPED must not need one.
    assert kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex") is None
    monkeypatch.setenv("TEST_SECRET_WRAPPED", "   ")
    assert kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex") is None


def test_unwrap_secret_hex(kms, dev_key, monkeypatch, caplog):
    key = os.urandom(32)
    monkeypatch.setenv("TEST_SECRET_WRAPPED", _wrap(kms, key, "log_redaction_key"))
    monkeypatch.setenv("TEST_SECRET_KMS_KEY_ID", "ocid1.key.oc1..test")
    with caplog.at_level(logging.DEBUG, logger=kms.unwrap.__name__):
        value = kms.unwrap.unwrap_secret("TEST_SECRET", purpose="log_redaction_key", encoding="hex")
    assert value == key.hex()

    records = [r for r in caplog.records if getattr(r, "event", None) == "kms_secret_unwrapped"]
    assert len(records) == 1
    assert records[0].event_data == {"key_name": "TEST_SECRET", "kms_purpose": "log_redaction_key"}
    # The key never reaches a log record, in any form.
    for record in caplog.records:
        text = f"{record.getMessage()} {getattr(record, 'event_data', '')}"
        assert key.hex() not in text
        assert os.environ["TEST_SECRET_WRAPPED"] not in text


def test_unwrap_secret_utf8(kms, dev_key, monkeypatch):
    monkeypatch.setenv("TEST_SECRET_WRAPPED", _wrap(kms, b"a string key", "p"))
    monkeypatch.setenv("TEST_SECRET_KMS_KEY_ID", "k")
    assert kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="utf8") == "a string key"


def test_unwrap_secret_wrong_purpose_is_refused(kms, dev_key, monkeypatch, no_sleep):
    monkeypatch.setenv("TEST_SECRET_WRAPPED", _wrap(kms, os.urandom(32), "session_hmac_key"))
    monkeypatch.setenv("TEST_SECRET_KMS_KEY_ID", "k")
    with pytest.raises(kms.base.KmsRefusedError):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="log_redaction_key", encoding="hex")
    assert no_sleep == []


def test_unwrap_secret_needs_key_id(kms, dev_key, monkeypatch):
    """A real key service never guesses a key: an unset id is refused."""
    monkeypatch.setenv("TEST_SECRET_WRAPPED", _wrap(kms, os.urandom(32), "p"))
    monkeypatch.setenv("KMS_BACKEND", "oci")
    with pytest.raises(kms.base.KmsConfigError, match="TEST_SECRET_KMS_KEY_ID"):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex")


def test_the_file_backend_needs_no_key_id(kms, dev_key, monkeypatch):
    """It has one dev key and ignores ids, so the local compose names none."""
    secret = os.urandom(32)
    monkeypatch.setenv("TEST_SECRET_WRAPPED", _wrap(kms, secret, "p"))
    monkeypatch.setenv("KMS_BACKEND", "file")
    assert kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex") == secret.hex()


def test_unwrap_secret_needs_a_provider(kms, monkeypatch):
    monkeypatch.setenv("TEST_SECRET_WRAPPED", "QUFBQQ==")
    monkeypatch.setenv("TEST_SECRET_KMS_KEY_ID", "k")
    with pytest.raises(kms.base.KmsConfigError):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex")


class _FlakyProvider:
    """Raises the queued errors in order, then returns the plaintext."""

    def __init__(self, errors: list[Exception], plaintext: bytes = b"\x07" * 32) -> None:
        self.errors = list(errors)
        self.plaintext = plaintext
        self.calls: list[dict[str, str]] = []

    def decrypt(self, *, key_id: str, ciphertext_b64: str, purpose: str) -> bytes:
        self.calls.append({"key_id": key_id, "ciphertext_b64": ciphertext_b64, "purpose": purpose})
        if self.errors:
            raise self.errors.pop(0)
        return self.plaintext


@pytest.fixture
def wrapped_env(monkeypatch):
    monkeypatch.setenv("TEST_SECRET_WRAPPED", "d3JhcHBlZA==")
    monkeypatch.setenv("TEST_SECRET_KMS_KEY_ID", "ocid1.key.oc1..test")


def test_unwrap_secret_retries_unavailable_then_succeeds(kms, monkeypatch, no_sleep, wrapped_env):
    provider = _FlakyProvider([kms.base.KmsUnavailableError("down"), kms.base.KmsUnavailableError("down")])
    monkeypatch.setattr(kms.factory, "get_key_provider", lambda: provider)

    value = kms.unwrap.unwrap_secret("TEST_SECRET", purpose="log_redaction_key", encoding="hex")

    assert value == provider.plaintext.hex()
    assert len(provider.calls) == 3
    assert provider.calls[0] == {
        "key_id": "ocid1.key.oc1..test",
        "ciphertext_b64": "d3JhcHBlZA==",
        "purpose": "log_redaction_key",
    }
    # Two waits, ~2 s then ~4 s, each jittered by at most ±25 %.
    assert len(no_sleep) == 2
    assert 1.5 <= no_sleep[0] <= 2.5
    assert 3.0 <= no_sleep[1] <= 5.0


def test_unwrap_secret_gives_up_after_five_attempts(kms, monkeypatch, no_sleep, wrapped_env):
    provider = _FlakyProvider([kms.base.KmsUnavailableError("down")] * 5)
    monkeypatch.setattr(kms.factory, "get_key_provider", lambda: provider)

    with pytest.raises(kms.base.KmsUnavailableError):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex")

    assert len(provider.calls) == 5
    assert len(no_sleep) == 4
    assert sum(no_sleep) <= 60


@pytest.mark.parametrize("error_cls", ["KmsRefusedError", "KmsConfigError"])
def test_unwrap_secret_does_not_retry_refusals(kms, monkeypatch, no_sleep, wrapped_env, error_cls):
    error = getattr(kms.base, error_cls)("no")
    provider = _FlakyProvider([error])
    monkeypatch.setattr(kms.factory, "get_key_provider", lambda: provider)

    with pytest.raises(type(error)):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="hex")

    assert len(provider.calls) == 1
    assert no_sleep == []


def test_unwrap_secret_utf8_refuses_non_text(kms, monkeypatch, wrapped_env):
    monkeypatch.setattr(kms.factory, "get_key_provider", lambda: _FlakyProvider([], plaintext=b"\xff\xfe"))
    with pytest.raises(kms.base.KmsRefusedError):
        kms.unwrap.unwrap_secret("TEST_SECRET", purpose="p", encoding="utf8")


# --- OCI backend (fake client, no network) ----------------------------------


class _FakeCryptoClient:
    """Stands in for ``KmsCryptoClient``: records details, returns or raises."""

    def __init__(self, *, data=None, error: Exception | None = None) -> None:
        self.data = data
        self.error = error
        self.calls: list[tuple[str, object]] = []

    def _respond(self, operation: str, details: object):
        self.calls.append((operation, details))
        if self.error is not None:
            raise self.error
        return SimpleNamespace(data=self.data)

    def decrypt(self, details):
        return self._respond("decrypt", details)

    def encrypt(self, details):
        return self._respond("encrypt", details)

    def generate_data_encryption_key(self, details):
        return self._respond("generate_data_encryption_key", details)


def _service_error(status: int, code: str) -> oci.exceptions.ServiceError:
    return oci.exceptions.ServiceError(status, code, {}, "service message with request details")


def test_oci_decrypt_sends_aad_and_decodes_plaintext(kms):
    key = os.urandom(32)
    client = _FakeCryptoClient(data=SimpleNamespace(plaintext=base64.b64encode(key).decode()))
    provider = kms.oci.OciKeyProvider(client)

    assert provider.decrypt(key_id="ocid1.key", ciphertext_b64="Q1RYVA==", purpose="log_redaction_key") == key

    operation, details = client.calls[0]
    assert operation == "decrypt"
    assert details.key_id == "ocid1.key"
    assert details.ciphertext == "Q1RYVA=="
    assert details.associated_data == kms.base.associated_data("log_redaction_key")


def test_oci_encrypt_sends_base64_plaintext(kms):
    client = _FakeCryptoClient(data=SimpleNamespace(ciphertext="V1JBUFBFRA=="))
    provider = kms.oci.OciKeyProvider(client)

    assert provider.encrypt(key_id="k", plaintext=b"raw", purpose="p") == "V1JBUFBFRA=="

    _, details = client.calls[0]
    assert details.plaintext == base64.b64encode(b"raw").decode()
    assert details.associated_data == kms.base.associated_data("p")


def test_oci_generate_data_key(kms):
    dek = os.urandom(32)
    client = _FakeCryptoClient(
        data=SimpleNamespace(plaintext=base64.b64encode(dek).decode(), ciphertext="V1JBUA==")
    )
    provider = kms.oci.OciKeyProvider(client)

    assert provider.generate_data_key(key_id="k", purpose="p") == (dek, "V1JBUA==")

    operation, details = client.calls[0]
    assert operation == "generate_data_encryption_key"
    assert details.include_plaintext_key is True
    assert details.key_shape.algorithm == "AES"
    assert details.key_shape.length == 32
    assert details.associated_data == kms.base.associated_data("p")


def test_oci_malformed_plaintext_is_an_error(kms):
    provider = kms.oci.OciKeyProvider(_FakeCryptoClient(data=SimpleNamespace(plaintext="not base64!!")))
    with pytest.raises(kms.base.KmsError):
        provider.decrypt(key_id="k", ciphertext_b64="Q1RYVA==", purpose="p")


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        pytest.param(_service_error(500, "InternalServerError"), "KmsUnavailableError", id="500"),
        pytest.param(_service_error(503, "ServiceUnavailable"), "KmsUnavailableError", id="503"),
        pytest.param(_service_error(429, "TooManyRequests"), "KmsUnavailableError", id="429"),
        pytest.param(_service_error(404, "NotAuthorizedOrNotFound"), "KmsRefusedError", id="404"),
        pytest.param(_service_error(400, "InvalidParameter"), "KmsRefusedError", id="400"),
        pytest.param(_service_error(401, "NotAuthenticated"), "KmsRefusedError", id="401"),
        pytest.param(oci.exceptions.RequestException("boom"), "KmsUnavailableError", id="oci-request"),
        pytest.param(oci.exceptions.ConnectTimeout("slow"), "KmsUnavailableError", id="oci-timeout"),
        pytest.param(requests.exceptions.ConnectionError("down"), "KmsUnavailableError", id="requests"),
        pytest.param(oci.exceptions.ClientError("client"), "KmsUnavailableError", id="oci-client"),
    ],
)
@pytest.mark.parametrize("operation", ["decrypt", "encrypt", "generate_data_key"])
def test_oci_error_mapping(kms, error, expected, operation):
    provider = kms.oci.OciKeyProvider(_FakeCryptoClient(error=error))
    calls = {
        "decrypt": lambda: provider.decrypt(key_id="k", ciphertext_b64="U0VDUkVU", purpose="p"),
        "encrypt": lambda: provider.encrypt(key_id="k", plaintext=b"SECRET", purpose="p"),
        "generate_data_key": lambda: provider.generate_data_key(key_id="k", purpose="p"),
    }
    with pytest.raises(getattr(kms.base, expected)) as caught:
        calls[operation]()
    message = str(caught.value)
    # Status and code only: never the service message, ciphertext or plaintext.
    assert "service message" not in message
    assert "U0VDUkVU" not in message
    assert "SECRET" not in message


def _oci_env(monkeypatch, tmp_path) -> None:
    private_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    key_file = tmp_path / "oci_api_key.pem"
    key_file.write_bytes(
        private_key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )
    )
    monkeypatch.setenv("KMS_BACKEND", "oci")
    monkeypatch.setenv("OCI_KMS_CRYPTO_ENDPOINT", "https://example-crypto.kms.eu-frankfurt-1.oraclecloud.com")
    monkeypatch.setenv("OCI_USER_OCID", "ocid1.user.oc1..aaaaaaaatest")
    monkeypatch.setenv("OCI_TENANCY_OCID", "ocid1.tenancy.oc1..aaaaaaaatest")
    monkeypatch.setenv("OCI_API_KEY_FINGERPRINT", ":".join(["ab"] * 16))
    monkeypatch.setenv("OCI_REGION", "eu-frankfurt-1")
    monkeypatch.setenv("OCI_API_PRIVATE_KEY_FILE", str(key_file))


def test_oci_backend_builds_client_without_network(kms, monkeypatch, tmp_path):
    _oci_env(monkeypatch, tmp_path)
    monkeypatch.setenv("OCI_KMS_CONNECT_TIMEOUT_SECONDS", "3")
    monkeypatch.setenv("OCI_KMS_READ_TIMEOUT_SECONDS", "7")
    provider = kms.factory.get_key_provider()
    assert isinstance(provider, kms.oci.OciKeyProvider)
    assert repr(provider) == "OciKeyProvider()"


@pytest.mark.parametrize(
    "unset", ["OCI_KMS_CRYPTO_ENDPOINT", "OCI_USER_OCID", "OCI_REGION", "OCI_API_PRIVATE_KEY_FILE"]
)
def test_oci_backend_missing_config(kms, monkeypatch, tmp_path, unset):
    _oci_env(monkeypatch, tmp_path)
    monkeypatch.delenv(unset)
    with pytest.raises(kms.base.KmsConfigError, match=unset):
        kms.factory.get_key_provider()


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("OCI_KMS_CRYPTO_ENDPOINT", "http://plaintext.example"),
        ("OCI_API_KEY_FINGERPRINT", "not-a-fingerprint"),
        ("OCI_KMS_READ_TIMEOUT_SECONDS", "soon"),
        ("OCI_KMS_CONNECT_TIMEOUT_SECONDS", "0"),
    ],
)
def test_oci_backend_invalid_config(kms, monkeypatch, tmp_path, name, value):
    _oci_env(monkeypatch, tmp_path)
    monkeypatch.setenv(name, value)
    with pytest.raises(kms.base.KmsConfigError):
        kms.factory.get_key_provider()


# --- settings: LOG_REDACTION_SECRET ----------------------------------------


@pytest.fixture
def load_settings(kms, monkeypatch):
    """Import rag's ``core.settings`` fresh, against the current environment."""

    def _load():
        sys.modules.pop("core.settings", None)
        kms.factory.get_key_provider.cache_clear()
        return importlib.import_module("core.settings")

    return _load


def test_settings_wrapped_redaction_key_wins(kms, dev_key, monkeypatch, tmp_path, load_settings):
    key = os.urandom(32)
    monkeypatch.setenv("LOG_REDACTION_SECRET_WRAPPED", _wrap(kms, key, "log_redaction_key"))
    monkeypatch.setenv("LOG_REDACTION_SECRET_KMS_KEY_ID", "ocid1.key.oc1..redaction")
    legacy = tmp_path / "log_redaction_secret"
    legacy.write_text("legacy-plaintext-key")
    monkeypatch.setenv("LOG_REDACTION_SECRET_FILE", str(legacy))
    monkeypatch.setenv("LOG_REDACTION_SECRET", "env-plaintext-key")

    settings_module = load_settings()

    assert settings_module.settings.logging.redaction_secret.get_secret_value() == key.hex()
    assert key.hex() not in repr(settings_module.settings)


def test_settings_legacy_file_still_used_without_wrapped(kms, monkeypatch, tmp_path, load_settings):
    legacy = tmp_path / "log_redaction_secret"
    legacy.write_text("legacy-plaintext-key\n")
    monkeypatch.setenv("LOG_REDACTION_SECRET_FILE", str(legacy))

    settings_module = load_settings()

    assert settings_module.settings.logging.redaction_secret.get_secret_value() == "legacy-plaintext-key"


def test_settings_random_fallback_when_nothing_is_set(kms, load_settings):
    first = load_settings().settings.logging.redaction_secret.get_secret_value()
    second = load_settings().settings.logging.redaction_secret.get_secret_value()

    assert len(first) == 64
    assert first != second  # random per process, never the "rag-log-redaction" sentinel


def test_settings_refuse_to_start_when_unwrap_fails(kms, dev_key, monkeypatch, load_settings):
    monkeypatch.setenv("LOG_REDACTION_SECRET_WRAPPED", _wrap(kms, os.urandom(32), "session_hmac_key"))
    monkeypatch.setenv("LOG_REDACTION_SECRET_KMS_KEY_ID", "k")
    monkeypatch.setenv("LOG_REDACTION_SECRET", "env-plaintext-key")

    with pytest.raises(kms.base.KmsRefusedError):
        load_settings()
