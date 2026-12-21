"""The agents copy of ``core.vendors.keys`` (plan 48, K1): file + OCI backends, the AAD binding, boot unwrap.

Nothing here reaches OCI: the file backend runs for real, and the OCI backend
is driven through a fake ``KmsCryptoClient`` that records the request details
and raises the SDK's own exception types, so the error mapping is checked
against the classes production sees.
"""
from __future__ import annotations

import base64
import importlib
import json
import logging
from types import SimpleNamespace

import oci
import pytest
import requests
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

DEV_KEY = bytes(range(32))
KEY_ID = "ocid1.key.oc1..test"


def _keys_namespace() -> SimpleNamespace:
    """The service's ``core.vendors.keys`` modules, imported against the current ``sys.path``."""
    return SimpleNamespace(
        base=importlib.import_module("core.vendors.keys.base"),
        factory=importlib.import_module("core.vendors.keys.factory"),
        file=importlib.import_module("core.vendors.keys.file"),
        oci=importlib.import_module("core.vendors.keys.oci"),
        unwrap=importlib.import_module("core.vendors.keys.unwrap"),
    )
_KMS_ENV = (
    "KMS_BACKEND", "KMS_DEV_KEY", "KMS_DEV_KEY_FILE",
    "OCI_KMS_CRYPTO_ENDPOINT", "OCI_USER_OCID", "OCI_TENANCY_OCID", "OCI_API_KEY_FINGERPRINT",
    "OCI_REGION", "OCI_API_PRIVATE_KEY", "OCI_API_PRIVATE_KEY_FILE",
    "TEST_KEY_WRAPPED", "TEST_KEY_KMS_KEY_ID",
)


@pytest.fixture
def kms(agents_service, monkeypatch):
    """The key modules on the file backend, with a clean provider cache and env."""
    module = _keys_namespace()
    for name in _KMS_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("KMS_BACKEND", "file")
    monkeypatch.setenv("KMS_DEV_KEY", base64.b64encode(DEV_KEY).decode())
    # Held directly: a test may monkeypatch the module attribute, and that patch
    # is still in place when this fixture tears down.
    get_key_provider = module.factory.get_key_provider
    get_key_provider.cache_clear()
    sleeps: list[float] = []
    monkeypatch.setattr(module.unwrap, "_sleep", sleeps.append)
    module.test_sleeps = sleeps  # read by the retry tests
    yield module
    get_key_provider.cache_clear()


# ---------------------------------------------------------------------------
# File backend
# ---------------------------------------------------------------------------
def test_file_backend_round_trip(kms):
    provider = kms.factory.get_key_provider()
    ciphertext = provider.encrypt(key_id=KEY_ID, plaintext=b"hello key", purpose="p1")
    assert provider.decrypt(key_id=KEY_ID, ciphertext_b64=ciphertext, purpose="p1") == b"hello key"
    # Fresh nonce every time.
    assert provider.encrypt(key_id=KEY_ID, plaintext=b"hello key", purpose="p1") != ciphertext


def test_file_backend_format_is_the_shared_spec(kms):
    """base64(0x01 || nonce12 || AESGCM(ct||tag)) with the canonical JSON AAD —
    the format the bridge and rag_service read too."""
    provider = kms.factory.get_key_provider()
    raw = base64.b64decode(provider.encrypt(key_id=KEY_ID, plaintext=b"abc", purpose="log_redaction_key"))
    assert raw[0] == 1
    assert len(raw) == 1 + 12 + 3 + 16
    aad = b'{"app":"magenticx","purpose":"log_redaction_key","v":"1"}'
    assert AESGCM(DEV_KEY).decrypt(raw[1:13], raw[13:], aad) == b"abc"
    assert json.loads(aad) == kms.base.associated_data("log_redaction_key")


def test_file_backend_refuses_another_purpose(kms):
    provider = kms.factory.get_key_provider()
    ciphertext = provider.encrypt(key_id=KEY_ID, plaintext=b"k", purpose="async_launch_key")
    with pytest.raises(kms.base.KmsRefusedError):
        provider.decrypt(key_id=KEY_ID, ciphertext_b64=ciphertext, purpose="log_redaction_key")


@pytest.mark.parametrize("mangle", ["flip", "version", "short", "not_b64"])
def test_file_backend_refuses_tampered_input(kms, mangle):
    provider = kms.factory.get_key_provider()
    raw = bytearray(base64.b64decode(provider.encrypt(key_id=KEY_ID, plaintext=b"secret", purpose="p")))
    if mangle == "flip":
        raw[-1] ^= 0x01
        text = base64.b64encode(bytes(raw)).decode()
    elif mangle == "version":
        raw[0] = 2
        text = base64.b64encode(bytes(raw)).decode()
    elif mangle == "short":
        text = base64.b64encode(bytes(raw[:20])).decode()
    else:
        text = "not base64 !!"
    with pytest.raises(kms.base.KmsRefusedError):
        provider.decrypt(key_id=KEY_ID, ciphertext_b64=text, purpose="p")


def test_file_backend_generates_data_keys(kms):
    provider = kms.factory.get_key_provider()
    dek, wrapped = provider.generate_data_key(key_id=KEY_ID, purpose="parked_dek")
    assert len(dek) == 32
    assert provider.decrypt(key_id=KEY_ID, ciphertext_b64=wrapped, purpose="parked_dek") == dek


def test_dev_key_from_file(kms, monkeypatch, tmp_path):
    key_file = tmp_path / "dev_kms_key"
    key_file.write_text(base64.b64encode(DEV_KEY).decode() + "\n")
    monkeypatch.delenv("KMS_DEV_KEY")
    monkeypatch.setenv("KMS_DEV_KEY_FILE", str(key_file))
    assert isinstance(kms.factory.get_key_provider(), kms.file.FileKeyProvider)
    assert repr(kms.factory.get_key_provider()) == "FileKeyProvider()"


@pytest.mark.parametrize(
    ("backend", "dev_key"),
    [
        ("", base64.b64encode(DEV_KEY).decode()),  # no provider configured
        ("vault", base64.b64encode(DEV_KEY).decode()),  # unknown backend
        ("file", ""),  # no dev key
        ("file", base64.b64encode(b"short").decode()),  # wrong length
        ("file", "%%%not-base64%%%"),
    ],
)
def test_bad_provider_config_is_a_config_error(kms, monkeypatch, backend, dev_key):
    monkeypatch.setenv("KMS_BACKEND", backend)
    monkeypatch.setenv("KMS_DEV_KEY", dev_key)
    with pytest.raises(kms.base.KmsConfigError):
        kms.factory.get_key_provider()


# ---------------------------------------------------------------------------
# unwrap_secret
# ---------------------------------------------------------------------------
def _wrap(kms, plaintext: bytes, purpose: str) -> str:
    return kms.factory.get_key_provider().encrypt(key_id=KEY_ID, plaintext=plaintext, purpose=purpose)


def test_unwrap_returns_none_when_not_wrapped(kms, monkeypatch):
    monkeypatch.setenv("KMS_BACKEND", "")  # not even consulted
    assert kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex") is None
    monkeypatch.setenv("TEST_KEY_WRAPPED", "   ")
    assert kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex") is None


def test_unwrap_hex_and_utf8(kms, monkeypatch):
    monkeypatch.setenv("TEST_KEY_KMS_KEY_ID", KEY_ID)
    random_key = bytes(range(100, 132))
    monkeypatch.setenv("TEST_KEY_WRAPPED", _wrap(kms, random_key, "p"))
    assert kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex") == random_key.hex()

    string_key = "0123456789abcdefABCDEF0123456789"
    monkeypatch.setenv("TEST_KEY_WRAPPED", _wrap(kms, string_key.encode("utf-8"), "p"))
    assert kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="utf8") == string_key


def test_unwrap_needs_a_key_id(kms, monkeypatch):
    """A real key service never guesses a key: an unset id is refused."""
    monkeypatch.setenv("TEST_KEY_WRAPPED", _wrap(kms, b"k" * 32, "p"))
    monkeypatch.setenv("KMS_BACKEND", "oci")
    with pytest.raises(kms.base.KmsConfigError, match="TEST_KEY_KMS_KEY_ID"):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex")


def test_the_file_backend_needs_no_key_id(kms, monkeypatch):
    """It has one dev key and ignores ids, so the local compose names none."""
    monkeypatch.setenv("TEST_KEY_WRAPPED", _wrap(kms, b"k" * 32, "p"))
    monkeypatch.setenv("KMS_BACKEND", "file")
    assert kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex") == (b"k" * 32).hex()


def test_unwrap_without_a_provider_fails_closed(kms, monkeypatch):
    wrapped = _wrap(kms, b"k" * 32, "p")
    kms.factory.get_key_provider.cache_clear()
    monkeypatch.delenv("KMS_BACKEND")
    monkeypatch.setenv("TEST_KEY_WRAPPED", wrapped)
    monkeypatch.setenv("TEST_KEY_KMS_KEY_ID", KEY_ID)
    with pytest.raises(kms.base.KmsConfigError):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex")


def test_unwrap_with_the_wrong_purpose_is_refused(kms, monkeypatch):
    monkeypatch.setenv("TEST_KEY_WRAPPED", _wrap(kms, b"k" * 32, "async_launch_key"))
    monkeypatch.setenv("TEST_KEY_KMS_KEY_ID", KEY_ID)
    with pytest.raises(kms.base.KmsRefusedError):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="log_redaction_key", encoding="hex")
    assert kms.test_sleeps == []


class _FlakyProvider:
    """Fails with the given errors, in order, then answers ``plaintext``."""

    def __init__(self, errors, plaintext=b"\x01" * 32):
        self.errors = list(errors)
        self.plaintext = plaintext
        self.calls = []

    def decrypt(self, *, key_id, ciphertext_b64, purpose):
        self.calls.append((key_id, ciphertext_b64, purpose))
        if self.errors:
            raise self.errors.pop(0)
        return self.plaintext


def _use_provider(kms, monkeypatch, provider):
    monkeypatch.setattr(kms.factory, "get_key_provider", lambda: provider)
    monkeypatch.setenv("TEST_KEY_WRAPPED", "d3JhcHBlZA==")
    monkeypatch.setenv("TEST_KEY_KMS_KEY_ID", KEY_ID)


def test_unwrap_retries_unavailable_then_succeeds(kms, monkeypatch, caplog):
    provider = _FlakyProvider([kms.base.KmsUnavailableError("503"), kms.base.KmsUnavailableError("timeout")])
    _use_provider(kms, monkeypatch, provider)
    with caplog.at_level(logging.INFO, logger="core.vendors.keys.unwrap"):
        value = kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex")
    assert value == provider.plaintext.hex()
    assert len(provider.calls) == 3
    assert provider.calls[0] == (KEY_ID, "d3JhcHBlZA==", "p")
    # Jittered ±25 % around 2 s, then 4 s.
    assert 1.5 <= kms.test_sleeps[0] <= 2.5 and 3.0 <= kms.test_sleeps[1] <= 5.0
    events = [getattr(r, "event", None) for r in caplog.records]
    assert events.count("kms_secret_unwrap_retry") == 2
    assert "kms_secret_unwrapped" in events
    # Status only: neither the key nor the ciphertext reaches a log record.
    for record in caplog.records:
        text = f"{record.getMessage()} {getattr(record, 'event_data', '')}"
        assert value not in text and "d3JhcHBlZA==" not in text
    done = next(r for r in caplog.records if getattr(r, "event", None) == "kms_secret_unwrapped")
    assert done.event_data == {"key_name": "TEST_KEY", "kms_purpose": "p"}


def test_unwrap_gives_up_after_five_attempts(kms, monkeypatch):
    provider = _FlakyProvider([kms.base.KmsUnavailableError("503")] * 5)
    _use_provider(kms, monkeypatch, provider)
    with pytest.raises(kms.base.KmsUnavailableError):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex")
    assert len(provider.calls) == 5
    assert len(kms.test_sleeps) == 4
    assert sum(kms.test_sleeps) <= 60


@pytest.mark.parametrize("error_name", ["KmsRefusedError", "KmsConfigError"])
def test_unwrap_does_not_retry_refusals(kms, monkeypatch, error_name):
    error = getattr(kms.base, error_name)("no")
    provider = _FlakyProvider([error])
    _use_provider(kms, monkeypatch, provider)
    with pytest.raises(type(error)):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="hex")
    assert len(provider.calls) == 1
    assert kms.test_sleeps == []


def test_unwrap_utf8_refuses_non_text(kms, monkeypatch):
    _use_provider(kms, monkeypatch, _FlakyProvider([], plaintext=b"\xff\xfe\x00"))
    with pytest.raises(kms.base.KmsRefusedError):
        kms.unwrap.unwrap_secret("TEST_KEY", purpose="p", encoding="utf8")


# ---------------------------------------------------------------------------
# OCI backend (fake client — no network)
# ---------------------------------------------------------------------------
class _FakeCryptoClient:
    """Records each request's details; answers or raises what the test set."""

    def __init__(self, *, raises=None, data=None):
        self.raises = raises
        self.data = data
        self.requests = []

    def _answer(self, operation, details):
        self.requests.append((operation, details))
        if self.raises is not None:
            raise self.raises
        return SimpleNamespace(data=self.data)

    def decrypt(self, details):
        return self._answer("decrypt", details)

    def encrypt(self, details):
        return self._answer("encrypt", details)

    def generate_data_encryption_key(self, details):
        return self._answer("generate_data_encryption_key", details)


def test_oci_decrypt_sends_key_ciphertext_and_aad(kms):
    client = _FakeCryptoClient(data=SimpleNamespace(plaintext=base64.b64encode(b"k" * 32).decode()))
    provider = kms.oci.OciKeyProvider(client)
    assert provider.decrypt(key_id=KEY_ID, ciphertext_b64="Q1Q=", purpose="async_launch_key") == b"k" * 32
    operation, details = client.requests[0]
    assert operation == "decrypt"
    assert isinstance(details, oci.key_management.models.DecryptDataDetails)
    assert details.key_id == KEY_ID and details.ciphertext == "Q1Q="
    assert details.associated_data == {"app": "magenticx", "purpose": "async_launch_key", "v": "1"}
    assert repr(provider) == "OciKeyProvider()"


def test_oci_encrypt_and_generate_data_key(kms):
    client = _FakeCryptoClient(data=SimpleNamespace(ciphertext="V1JBUA=="))
    provider = kms.oci.OciKeyProvider(client)
    assert provider.encrypt(key_id=KEY_ID, plaintext=b"abc", purpose="p") == "V1JBUA=="
    _, details = client.requests[0]
    assert isinstance(details, oci.key_management.models.EncryptDataDetails)
    assert details.plaintext == base64.b64encode(b"abc").decode()
    assert details.associated_data == kms.base.associated_data("p")

    dek = bytes(range(32))
    client.data = SimpleNamespace(ciphertext="V1JBUA==", plaintext=base64.b64encode(dek).decode())
    assert provider.generate_data_key(key_id=KEY_ID, purpose="parked_dek") == (dek, "V1JBUA==")
    operation, details = client.requests[1]
    assert operation == "generate_data_encryption_key"
    assert isinstance(details, oci.key_management.models.GenerateKeyDetails)
    assert details.include_plaintext_key is True
    assert details.key_shape.algorithm == "AES" and details.key_shape.length == 32
    assert details.associated_data == kms.base.associated_data("parked_dek")


def _service_error(status: int, code: str) -> oci.exceptions.ServiceError:
    return oci.exceptions.ServiceError(status, code, {}, "service message with request detail")


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (_service_error(429, "TooManyRequests"), "KmsUnavailableError"),
        (_service_error(500, "InternalServerError"), "KmsUnavailableError"),
        (_service_error(503, "ServiceUnavailable"), "KmsUnavailableError"),
        (_service_error(404, "NotAuthorizedOrNotFound"), "KmsRefusedError"),
        (_service_error(400, "InvalidParameter"), "KmsRefusedError"),
        (oci.exceptions.RequestException("boom"), "KmsUnavailableError"),
        (oci.exceptions.ConnectTimeout("slow"), "KmsUnavailableError"),
        (requests.exceptions.ConnectionError("down"), "KmsUnavailableError"),
        (oci.exceptions.ClientError("client"), "KmsUnavailableError"),
    ],
)
def test_oci_error_mapping(kms, error, expected):
    provider = kms.oci.OciKeyProvider(_FakeCryptoClient(raises=error))
    with pytest.raises(getattr(kms.base, expected)) as caught:
        provider.decrypt(key_id=KEY_ID, ciphertext_b64="U0VDUkVUQ1Q=", purpose="p")
    message = str(caught.value)
    assert "U0VDUkVUQ1Q=" not in message and "request detail" not in message


def test_oci_malformed_answers_are_errors(kms):
    provider = kms.oci.OciKeyProvider(_FakeCryptoClient(data=SimpleNamespace(plaintext=None)))
    with pytest.raises(kms.base.KmsError):
        provider.decrypt(key_id=KEY_ID, ciphertext_b64="eA==", purpose="p")
    provider = kms.oci.OciKeyProvider(_FakeCryptoClient(data=SimpleNamespace(plaintext="%%%")))
    with pytest.raises(kms.base.KmsError):
        provider.decrypt(key_id=KEY_ID, ciphertext_b64="eA==", purpose="p")


def _set_oci_env(monkeypatch, tmp_path, *, endpoint="https://kms.example.oraclecloud.com"):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    )
    key_file = tmp_path / "oci_key.pem"
    key_file.write_bytes(pem)
    monkeypatch.setenv("KMS_BACKEND", "oci")
    monkeypatch.setenv("OCI_KMS_CRYPTO_ENDPOINT", endpoint)
    monkeypatch.setenv("OCI_USER_OCID", "ocid1.user.oc1..aaaa")
    monkeypatch.setenv("OCI_TENANCY_OCID", "ocid1.tenancy.oc1..aaaa")
    monkeypatch.setenv("OCI_API_KEY_FINGERPRINT", "aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99")
    monkeypatch.setenv("OCI_REGION", "eu-frankfurt-1")
    monkeypatch.setenv("OCI_API_PRIVATE_KEY_FILE", str(key_file))


def test_oci_backend_builds_from_env_without_network(kms, monkeypatch, tmp_path):
    _set_oci_env(monkeypatch, tmp_path)
    provider = kms.factory.get_key_provider()
    assert isinstance(provider, kms.oci.OciKeyProvider)
    assert kms.factory.get_key_provider() is provider  # cached, process-wide


def test_oci_backend_names_missing_config(kms, monkeypatch, tmp_path):
    _set_oci_env(monkeypatch, tmp_path)
    monkeypatch.delenv("OCI_REGION")
    with pytest.raises(kms.base.KmsConfigError, match="OCI_REGION"):
        kms.factory.get_key_provider()


def test_oci_backend_needs_https(kms, monkeypatch, tmp_path):
    _set_oci_env(monkeypatch, tmp_path, endpoint="http://kms.example.oraclecloud.com")
    with pytest.raises(kms.base.KmsConfigError, match="https"):
        kms.factory.get_key_provider()
