"""Prepare local self-hosted identity providers to sign in to mAgenticX (plan 55).

Proves the generic OIDC provider (``core/vendors/identity/oidc.py``) against
real IdPs on a laptop: discovery, authorization code + PKCE, id_token checks,
the group gate and linking a second IdP to the same account. Each IdP runs as a
compose profile of ``docker-compose.idp.yaml``; see the README for the list.

Everything it writes goes to ``.local/`` next to this file (gitignored):

* ``ca.pem`` / ``tls.crt`` / ``tls.key`` — one throwaway CA and one certificate
  for every IdP host (``<idp>.localhost``). The OIDC provider refuses a
  non-https issuer, so every IdP serves https; the browser reaches it on
  127.0.0.1 (every ``*.localhost`` name is loopback) and the bridge through a
  network alias, so both see the same issuer.
* ``ca-bundle.pem`` — the public CAs plus ours: the bridge's ``SSL_CERT_FILE``.
* ``users.json`` — every test user's password; ``<idp>/`` — that IdP's own
  configuration and secrets (client secrets the bridge reads through
  ``OIDC_<ID>_CLIENT_SECRET_FILE``, admin bootstrap, database passwords).

Running it again keeps every secret and password it already wrote and adds
what is missing (a new IdP, a new user); ``--rotate`` starts from nothing (then
recreate the IdPs, whose stored state keeps the old values). Some IdPs get
their client from their own API once they run: ``provision.py``. Nothing here is
for any environment but a developer's machine, and nothing secret is printed.
"""
from __future__ import annotations

import base64
import datetime as dt
import hashlib
import json
import secrets
import shutil
import sys
from pathlib import Path

import certifi
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

#: Every IdP host; each one's certificate SAN and network alias.
HOSTS = ("keycloak.localhost", "authentik.localhost", "zitadel.localhost", "authelia.localhost")
CLIENT_ID = "magenticx-bridge"
REDIRECT_URI = "http://localhost:8050/api/v1/auth/oidc/callback"
ALLOWED_GROUP = "magenticx-users"
OUT = Path(__file__).resolve().parent / ".local"

#: Each IdP's test users → their group. "*-tester" is allowed in, "*-outsider" is refused.
USERS = {
    "keycloak": {"kc-tester": ALLOWED_GROUP, "kc-outsider": "outsiders"},
    "authentik": {"ak-tester": ALLOWED_GROUP, "ak-outsider": "outsiders"},
    "zitadel": {"zt-tester": ALLOWED_GROUP, "zt-outsider": "outsiders"},
    "authelia": {"au-tester": ALLOWED_GROUP, "au-outsider": "outsiders"},
}


def _pem(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())


def _certificates() -> tuple[bytes, bytes, bytes]:
    """A CA valid 30 days and one leaf for every host it signed: (ca, leaf, leaf key)."""
    now = dt.datetime.now(dt.timezone.utc)
    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca_name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "mAgenticX local IdP CA")])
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
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, HOSTS[0])]))
        .issuer_name(ca_name)
        .public_key(leaf_key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(minutes=5))
        .not_valid_after(now + dt.timedelta(days=30))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(h) for h in HOSTS]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    return (
        ca.public_bytes(serialization.Encoding.PEM),
        leaf.public_bytes(serialization.Encoding.PEM),
        _pem(leaf_key),
    )


def _write(name: str, data: bytes | str) -> None:
    path = OUT / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))


def _secret() -> str:
    return secrets.token_urlsafe(32)


def _keep(name: str, make) -> str:
    """The value already in ``.local/<name>``, or a new one from ``make()`` written there."""
    path = OUT / name
    if path.exists():
        return path.read_text(encoding="utf-8")
    value = make()
    _write(name, value)
    return value


def _password() -> str:
    # Every IdP's default policy is met: upper, lower, digit and symbol, 28 characters.
    return secrets.token_urlsafe(18) + "Aa1!"


def _leaf_covers_hosts() -> bool:
    try:
        leaf = x509.load_pem_x509_certificate((OUT / "tls.crt").read_bytes())
        names = leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.DNSName)
    except (OSError, ValueError, x509.ExtensionNotFound):
        return False
    return set(HOSTS) <= set(names) and leaf.not_valid_after_utc > dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=2)


# ---------------------------------------------------------------------------
# Keycloak: one realm, the IdP `keycloak`
# ---------------------------------------------------------------------------
def _keycloak_realm(realm: str, client_secret: str, users: dict[str, str], passwords: dict[str, str]) -> dict:
    return {
        "realm": realm,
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
            {
                "username": name,
                "enabled": True,
                "email": f"{name}@keycloak.localhost",
                "emailVerified": True,
                "firstName": "Keycloak",
                "lastName": name.split("-", 1)[-1].title(),
                "credentials": [{"type": "password", "value": passwords[name], "temporary": False}],
                "groups": [f"/{group}"],
            }
            for name, group in users.items()
        ],
    }


def _keycloak(passwords: dict[str, str]) -> None:
    client_secret = _keep("keycloak/keycloak_client_secret", _secret)
    realm = _keycloak_realm("magenticx", client_secret, USERS["keycloak"], passwords)
    _write("keycloak/realm-magenticx.json", json.dumps(realm, indent=2))
    _keep("keycloak/keycloak.env", lambda: f"KC_BOOTSTRAP_ADMIN_USERNAME=admin\nKC_BOOTSTRAP_ADMIN_PASSWORD={_secret()}\n")


# ---------------------------------------------------------------------------
# Authentik: one OAuth2 provider + application from a blueprint
# ---------------------------------------------------------------------------
def _authentik(passwords: dict[str, str]) -> None:
    client_secret = _keep("authentik/client_secret", _secret)
    db_password = _keep("authentik/db_password", lambda: secrets.token_hex(24))
    _keep(
        "authentik/authentik.env",
        lambda: "\n".join(
            [
                f"AUTHENTIK_SECRET_KEY={secrets.token_urlsafe(48)}",
                "AUTHENTIK_POSTGRESQL__HOST=authentik_postgres",
                "AUTHENTIK_POSTGRESQL__USER=authentik",
                "AUTHENTIK_POSTGRESQL__NAME=authentik",
                f"AUTHENTIK_POSTGRESQL__PASSWORD={db_password}",
                f"AUTHENTIK_BOOTSTRAP_PASSWORD={_secret()}",
                "AUTHENTIK_BOOTSTRAP_EMAIL=admin@authentik.localhost",
                "AUTHENTIK_ERROR_REPORTING__ENABLED=false",
                "AUTHENTIK_DISABLE_UPDATE_CHECK=true",
                "AUTHENTIK_DISABLE_STARTUP_ANALYTICS=true",
                "",
            ]
        ),
    )
    _keep("authentik/postgres.env", lambda: f"POSTGRES_USER=authentik\nPOSTGRES_DB=authentik\nPOSTGRES_PASSWORD={db_password}\n")

    def scope(name: str) -> str:
        return f"!Find [authentik_providers_oauth2.scopemapping, [managed, goauthentik.io/providers/oauth2/scope-{name}]]"

    users = "".join(
        f"""
  - model: authentik_core.user
    identifiers: {{username: {name}}}
    attrs:
      name: Authentik {name.split('-', 1)[-1].title()}
      email: {name}@authentik.localhost
      password: {json.dumps(passwords[name])}
      groups: [!KeyOf group-{group}]
"""
        for name, group in USERS["authentik"].items()
    )
    blueprint = f"""# Generated by dev/idp/setup.py: the OIDC application mAgenticX signs in with.
version: 1
metadata:
  name: magenticx-dev
entries:
  - model: authentik_core.group
    id: group-{ALLOWED_GROUP}
    identifiers: {{name: {ALLOWED_GROUP}}}
  - model: authentik_core.group
    id: group-outsiders
    identifiers: {{name: outsiders}}
  # Authentik's own email mapping says email_verified=false, so the bridge drops the
  # address. These dev users' addresses are ours; only do this where emails are verified.
  - model: authentik_providers_oauth2.scopemapping
    id: scope-email
    identifiers: {{name: "mAgenticX dev: email (verified)"}}
    attrs:
      scope_name: email
      description: Email address
      expression: |
        return {{"email": request.user.email, "email_verified": True}}
{users}
  - model: authentik_providers_oauth2.oauth2provider
    id: provider
    identifiers: {{name: magenticx}}
    attrs:
      authorization_flow: !Find [authentik_flows.flow, [slug, default-provider-authorization-implicit-consent]]
      invalidation_flow: !Find [authentik_flows.flow, [slug, default-provider-invalidation-flow]]
      client_type: confidential
      client_id: {CLIENT_ID}
      client_secret: {json.dumps(client_secret)}
      redirect_uris:
        - matching_mode: strict
          url: {REDIRECT_URI}
      # Asymmetric (RS256): without a key Authentik signs with the client secret (HS256), which the bridge refuses.
      signing_key: !Find [authentik_crypto.certificatekeypair, [name, authentik Self-signed Certificate]]
      issuer_mode: per_provider
      sub_mode: hashed_user_id
      include_claims_in_id_token: true
      property_mappings:
        - {scope("openid")}
        - !KeyOf scope-email
        - {scope("profile")}
  - model: authentik_core.application
    identifiers: {{slug: magenticx}}
    attrs:
      name: mAgenticX
      provider: !KeyOf provider
"""
    _write("authentik/blueprints/magenticx.yaml", blueprint)


# ---------------------------------------------------------------------------
# Zitadel: an instance from env; the project, app and users come from provision.py
# ---------------------------------------------------------------------------
def _zitadel() -> None:
    db_password = _keep("zitadel/db_password", lambda: secrets.token_hex(24))
    admin_db_password = _keep("zitadel/admin_db_password", lambda: secrets.token_hex(24))
    _keep("zitadel/postgres.env", lambda: f"POSTGRES_PASSWORD={admin_db_password}\n")
    _keep(
        "zitadel/zitadel.env",
        lambda: "\n".join(
            [
                f"ZITADEL_MASTERKEY={secrets.token_hex(16)}",
                "ZITADEL_PORT=20443",
                "ZITADEL_EXTERNALDOMAIN=zitadel.localhost",
                "ZITADEL_EXTERNALPORT=20443",
                "ZITADEL_EXTERNALSECURE=true",
                "ZITADEL_TLS_ENABLED=true",
                "ZITADEL_TLS_CERTPATH=/tls/tls.crt",
                "ZITADEL_TLS_KEYPATH=/tls/tls.key",
                "ZITADEL_DATABASE_POSTGRES_HOST=zitadel_postgres",
                "ZITADEL_DATABASE_POSTGRES_PORT=5432",
                "ZITADEL_DATABASE_POSTGRES_DATABASE=zitadel",
                "ZITADEL_DATABASE_POSTGRES_USER_USERNAME=zitadel",
                f"ZITADEL_DATABASE_POSTGRES_USER_PASSWORD={db_password}",
                "ZITADEL_DATABASE_POSTGRES_USER_SSL_MODE=disable",
                "ZITADEL_DATABASE_POSTGRES_ADMIN_USERNAME=postgres",
                f"ZITADEL_DATABASE_POSTGRES_ADMIN_PASSWORD={admin_db_password}",
                "ZITADEL_DATABASE_POSTGRES_ADMIN_SSL_MODE=disable",
                "ZITADEL_FIRSTINSTANCE_ORG_NAME=magenticx-dev",
                "ZITADEL_FIRSTINSTANCE_ORG_HUMAN_USERNAME=zitadel-admin",
                f"ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORD={_password()}",
                "ZITADEL_FIRSTINSTANCE_ORG_HUMAN_PASSWORDCHANGEREQUIRED=false",
                # A machine user whose token provision.py uses (written to machinekey/pat).
                "ZITADEL_FIRSTINSTANCE_ORG_MACHINE_MACHINE_USERNAME=provisioner",
                "ZITADEL_FIRSTINSTANCE_ORG_MACHINE_MACHINE_NAME=Provisioner",
                "ZITADEL_FIRSTINSTANCE_ORG_MACHINE_PAT_EXPIRATIONDATE=2030-01-01T00:00:00Z",
                "ZITADEL_FIRSTINSTANCE_PATPATH=/machinekey/pat",
                # No "set up a second factor?" page after each sign-in.
                "ZITADEL_DEFAULTINSTANCE_LOGINPOLICY_MFAINITSKIPLIFETIME=0s",
                "",
            ]
        ),
    )
    (OUT / "zitadel/machinekey").mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Authelia: file users, one OIDC client, the claims the bridge needs in the id_token
# ---------------------------------------------------------------------------
def _pbkdf2_sha512(password: str, rounds: int = 310_000) -> str:
    """A digest in the format Authelia reads (passlib's, base64 with '.' for '+')."""
    salt = secrets.token_bytes(16)
    key = hashlib.pbkdf2_hmac("sha512", password.encode("utf-8"), salt, rounds)

    def ab64(raw: bytes) -> str:
        return base64.b64encode(raw).decode("ascii").rstrip("=").replace("+", ".")

    return f"$pbkdf2-sha512${rounds}${ab64(salt)}${ab64(key)}"


def _authelia(passwords: dict[str, str]) -> None:
    client_secret = _keep("authelia/client_secret", _secret)
    signing_key = _keep(
        "authelia/oidc_signing_key.pem",
        lambda: rsa.generate_private_key(public_exponent=65537, key_size=2048)
        .private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
        .decode("ascii"),
    )
    keys = {name: _keep(f"authelia/{name}", lambda: secrets.token_hex(32)) for name in ("jwt_secret", "session_secret", "storage_key", "hmac_secret")}
    users = {
        "users": {
            name: {
                "disabled": False,
                "displayname": f"Authelia {name.split('-', 1)[-1].title()}",
                "password": _pbkdf2_sha512(passwords[name]),
                "email": f"{name}@authelia.localhost",
                "groups": [group],
            }
            for name, group in USERS["authelia"].items()
        }
    }
    _write("authelia/users.yml", json.dumps(users, indent=2))  # JSON is YAML
    indented_key = "\n".join("          " + line for line in signing_key.strip().splitlines())
    _write(
        "authelia/configuration.yml",
        f"""# Generated by dev/idp/setup.py.
server:
  address: 'tcp://0.0.0.0:21443/'
  tls:
    certificate: /tls/tls.crt
    key: /tls/tls.key
log:
  level: info
identity_validation:
  reset_password:
    jwt_secret: '{keys["jwt_secret"]}'
authentication_backend:
  password_reset:
    disable: true
  file:
    path: /config/users.yml
access_control:
  default_policy: one_factor
session:
  secret: '{keys["session_secret"]}'
  cookies:
    - domain: authelia.localhost
      authelia_url: 'https://authelia.localhost:21443'
storage:
  encryption_key: '{keys["storage_key"]}'
  local:
    path: /data/db.sqlite3
notifier:
  filesystem:
    filename: /data/notification.txt
identity_providers:
  oidc:
    hmac_secret: '{keys["hmac_secret"]}'
    jwks:
      - key_id: dev
        algorithm: RS256
        use: sig
        key: |
{indented_key}
    # By default Authelia puts these claims only in userinfo; the bridge reads the id_token.
    claims_policies:
      magenticx:
        id_token: [email, email_verified, groups, preferred_username, name]
    clients:
      - client_id: {CLIENT_ID}
        client_name: mAgenticX
        client_secret: '{_pbkdf2_sha512(client_secret)}'
        public: false
        authorization_policy: one_factor
        require_pkce: true
        pkce_challenge_method: S256
        consent_mode: implicit
        claims_policy: magenticx
        redirect_uris:
          - '{REDIRECT_URI}'
        scopes: [openid, profile, email, groups]
        response_types: [code]
        grant_types: [authorization_code]
        token_endpoint_auth_method: client_secret_basic
""",
    )



def main() -> int:
    if "--rotate" in sys.argv[1:]:
        shutil.rmtree(OUT, ignore_errors=True)
    OUT.mkdir(exist_ok=True)
    if not _leaf_covers_hosts():
        ca, leaf, leaf_key = _certificates()
        _write("ca.pem", ca)
        _write("tls.crt", leaf + ca)
        _write("tls.key", leaf_key)
    _write("ca-bundle.pem", Path(certifi.where()).read_bytes() + b"\n" + (OUT / "ca.pem").read_bytes())

    users_file = OUT / "users.json"
    passwords = json.loads(users_file.read_text()) if users_file.exists() else {}
    for users in USERS.values():
        for name in users:
            passwords.setdefault(name, _password())
    _write("users.json", json.dumps(passwords, indent=2))
    # Values only an IdP's own API can give (a generated client id): provision.py fills them in.
    _keep("bridge.env", lambda: "# Written by provision.py: client ids the IdPs generated.\n")

    _keycloak(passwords)
    _authentik(passwords)
    _zitadel()
    _authelia(passwords)
    print(f"Wrote the IdP dev files to {OUT} (secrets stay there; nothing is printed).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
