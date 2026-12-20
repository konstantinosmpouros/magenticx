"""Prepare a local Keycloak to sign in to mAgenticX through the generic OIDC provider (plan 55).

Proves ``IDENTITY_PROVIDER=oidc`` end to end on a laptop: a real IdP, a real
authorization-code + PKCE flow, real id_token checks, and the bridge's group
gate. Everything it writes goes to ``.local/`` next to this file (gitignored):

* ``ca.pem`` / ``tls.crt`` / ``tls.key`` — a throwaway CA and a certificate for
  ``keycloak.localhost``. The OIDC provider refuses a non-https issuer, so
  Keycloak serves https; the browser reaches it on 127.0.0.1 (every ``*.localhost``
  name is loopback) and the bridge through a network alias, so both see the
  same issuer.
* ``ca-bundle.pem`` — the public CAs plus ours: the bridge's ``SSL_CERT_FILE``,
  so it still trusts every public endpoint as well.
* ``realm.json`` — realm ``magenticx``: confidential client ``magenticx-bridge``
  (PKCE S256, a ``groups`` claim), user ``kc-tester`` in ``magenticx-users`` and
  user ``kc-outsider`` in ``outsiders`` (to see the group gate refuse).
* ``client_secret`` / ``users.json`` / ``keycloak.env`` — random secrets: the
  client secret the bridge reads (``OIDC_CLIENT_SECRET_FILE``), the two test
  users' passwords and Keycloak's bootstrap admin.

Run it once (again to rotate everything), then start the stack as the README
says. Nothing here is for any environment but a developer's machine.
"""
from __future__ import annotations

import datetime as dt
import json
import secrets
import sys
from pathlib import Path

import certifi
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

HOSTNAME = "keycloak.localhost"
REALM = "magenticx"
CLIENT_ID = "magenticx-bridge"
REDIRECT_URI = "http://localhost:8050/api/v1/auth/oidc/callback"
ALLOWED_GROUP = "magenticx-users"
OUT = Path(__file__).resolve().parent / ".local"


def _pem(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())


def _certificates() -> tuple[bytes, bytes, bytes]:
    """A CA valid 30 days and a leaf for HOSTNAME it signed: (ca, leaf, leaf key)."""
    now = dt.datetime.now(dt.timezone.utc)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "mAgenticX local Keycloak CA")])
    ca = (
        x509.CertificateBuilder()
        .subject_name(ca_name)
        .issuer_name(ca_name)
        .public_key(ca_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.KeyUsage(False, False, False, False, False, True, True, False, False), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    leaf_key = ec.generate_private_key(ec.SECP256R1())
    leaf = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOSTNAME)]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(HOSTNAME)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(
            x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False
        )
        .sign(ca_key, hashes.SHA256())
    )
    return (
        ca.public_bytes(serialization.Encoding.PEM),
        leaf.public_bytes(serialization.Encoding.PEM),
        _pem(leaf_key),
    )


def _user(username: str, password: str, group: str) -> dict:
    return {
        "username": username,
        "enabled": True,
        "email": f"{username}@{HOSTNAME}",
        "emailVerified": True,
        "firstName": "Keycloak",
        "lastName": username.removeprefix("kc-").title(),
        "credentials": [{"type": "password", "value": password, "temporary": False}],
        "groups": [f"/{group}"],
    }


def _realm(client_secret: str, passwords: dict[str, str]) -> dict:
    return {
        "realm": REALM,
        "enabled": True,
        "sslRequired": "external",
        "groups": [{"name": ALLOWED_GROUP}, {"name": "outsiders"}],
        "clients": [
            {
                "clientId": CLIENT_ID,
                "enabled": True,
                "protocol": "openid-connect",
                "publicClient": False,
                "clientAuthenticatorType": "client-secret",
                "secret": client_secret,
                "standardFlowEnabled": True,
                "directAccessGrantsEnabled": False,
                "implicitFlowEnabled": False,
                "redirectUris": [REDIRECT_URI],
                "webOrigins": ["http://localhost:8050"],
                "attributes": {"pkce.code.challenge.method": "S256", "post.logout.redirect.uris": "+"},
                "protocolMappers": [
                    {
                        "name": "groups",
                        "protocol": "openid-connect",
                        "protocolMapper": "oidc-group-membership-mapper",
                        "consentRequired": False,
                        "config": {
                            "claim.name": "groups",
                            "full.path": "false",
                            "id.token.claim": "true",
                            "access.token.claim": "false",
                            "userinfo.token.claim": "true",
                        },
                    }
                ],
            }
        ],
        "users": [
            _user("kc-tester", passwords["kc-tester"], ALLOWED_GROUP),
            _user("kc-outsider", passwords["kc-outsider"], "outsiders"),
        ],
    }


def _write(name: str, data: bytes | str) -> None:
    path = OUT / name
    path.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))


def main() -> int:
    OUT.mkdir(exist_ok=True)
    ca, leaf, leaf_key = _certificates()
    client_secret = secrets.token_urlsafe(32)
    passwords = {name: secrets.token_urlsafe(18) for name in ("kc-tester", "kc-outsider")}

    _write("ca.pem", ca)
    _write("tls.crt", leaf + ca)
    _write("tls.key", leaf_key)
    _write("ca-bundle.pem", Path(certifi.where()).read_bytes() + b"\n" + ca)
    _write("client_secret", client_secret)
    _write("users.json", json.dumps(passwords, indent=2))
    _write("realm.json", json.dumps(_realm(client_secret, passwords), indent=2))
    _write(
        "keycloak.env",
        f"KC_BOOTSTRAP_ADMIN_USERNAME=admin\nKC_BOOTSTRAP_ADMIN_PASSWORD={secrets.token_urlsafe(18)}\n",
    )
    print(f"Wrote the Keycloak dev files to {OUT} (secrets stay there; nothing is printed).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
