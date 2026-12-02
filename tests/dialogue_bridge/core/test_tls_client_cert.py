from __future__ import annotations

import pytest
from pydantic import SecretStr

from core.settings import settings
from core.security.tls import get_httpx_client_cert, get_httpx_verify


@pytest.mark.parametrize(
    ("cert", "key", "expected"),
    [
        (None, None, None),
        (SecretStr("/app/tls/tls.crt"), SecretStr("/app/tls/tls.key"), ("/app/tls/tls.crt", "/app/tls/tls.key")),
        (SecretStr("/app/tls/tls.crt"), None, None),
        (SecretStr(""), SecretStr(""), None),
    ],
    ids=["none-when-unset", "pair-when-both-set", "none-when-only-cert-set", "none-when-empty-secret"],
)
def test_client_cert(monkeypatch, cert, key, expected):
    monkeypatch.setattr(settings.tls, "client_cert_path", cert)
    monkeypatch.setattr(settings.tls, "client_key_path", key)
    result = get_httpx_client_cert()
    if expected is None:
        assert result is None
    else:
        assert result == expected


@pytest.mark.parametrize(
    ("ca_cert_path", "expected"),
    [(None, True), ("/app/tls/ca.crt", "/app/tls/ca.crt")],
    ids=["falls-back-to-true-without-ca", "returns-ca-path-when-set"],
)
def test_verify(monkeypatch, ca_cert_path, expected):
    monkeypatch.setattr(settings.tls, "ca_cert_path", ca_cert_path)
    result = get_httpx_verify()
    if expected is True:
        assert result is True
    else:
        assert result == expected
