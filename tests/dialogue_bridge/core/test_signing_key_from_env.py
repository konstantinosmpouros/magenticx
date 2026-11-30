"""The local dev signing key can live in `.env` as a one-line PEM (plan 48).

A `.env` value can't span lines, so `.env.example` documents the PEM with
literal `\\n`s; settings must turn them back into line breaks, and the keyring
must then sign with it exactly as it would with a PEM file.
"""
from __future__ import annotations

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from core.auth.signing import build_keyring
from core.settings import SigningSettings

_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PEM = _KEY.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
).decode("ascii").strip()


def test_a_one_line_pem_from_the_environment_gets_its_line_breaks_back(monkeypatch, tmp_path):
    monkeypatch.delenv("SESSION_SIGNING_PRIVATE_KEY_FILE", raising=False)
    monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", _PEM.replace("\n", "\\n"))

    cfg = SigningSettings(
        _env_file=None,
        SESSION_SIGNING_BACKEND="file",
        SESSION_SIGNING_ACTIVE_KID=100,
        SESSION_SIGNING_PUBLIC_KEYS_DIR=str(tmp_path),
    )

    assert cfg.private_key.get_secret_value() == _PEM
    keyring = build_keyring(cfg)
    assert keyring.active_kid == 100


def test_a_multi_line_pem_is_left_as_it_is(monkeypatch, tmp_path):
    monkeypatch.delenv("SESSION_SIGNING_PRIVATE_KEY_FILE", raising=False)
    monkeypatch.setenv("SESSION_SIGNING_PRIVATE_KEY", _PEM)

    cfg = SigningSettings(
        _env_file=None,
        SESSION_SIGNING_BACKEND="file",
        SESSION_SIGNING_ACTIVE_KID=100,
        SESSION_SIGNING_PUBLIC_KEYS_DIR=str(tmp_path),
    )

    assert cfg.private_key.get_secret_value() == _PEM
