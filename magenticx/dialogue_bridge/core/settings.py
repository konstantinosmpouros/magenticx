from __future__ import annotations

import json
import os
import re
import secrets
from pathlib import Path
from typing import Annotated, Any, Literal, get_args
from urllib.parse import quote, urlsplit

import httpx
from pydantic import AliasChoices, Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from core.vendors.keys import config as keys_config
from core.vendors.keys import unwrap

_BASE_MODEL_CONFIG = SettingsConfigDict(
    env_file=".env",
    env_file_encoding="utf-8",
    extra="ignore",
    case_sensitive=False,
)


def _resolve_file_backed_secret(*env_names: str) -> str | None:
    """Resolve a secret from `<NAME>_FILE` indirection or the env var itself.

    Mirrors Docker/K8s file-mounted-secret convention. Raises on unreadable
    `*_FILE` paths instead of silently falling through to the plain env var.
    """
    for name in env_names:
        file_path = os.getenv(f"{name}_FILE")
        if file_path:
            try:
                value = Path(file_path).read_text().strip()
            except OSError as exc:
                raise RuntimeError(
                    f"{name}_FILE points to {file_path!r} but could not be read: {exc}"
                ) from exc
            if value:
                return value
        raw = os.getenv(name)
        if raw and raw.strip():
            return raw.strip()
    return None


def _resolve_pem(name: str) -> str:
    """A PEM from ``<name>_FILE`` or the variable, or ``""``.

    ``.env`` keeps it on one line with literal ``\\n``s (a value there cannot
    span lines); the line breaks are restored.
    """
    resolved = _resolve_file_backed_secret(name) or ""
    return resolved if "\n" in resolved else resolved.replace("\\n", "\n")


def _split_csv(raw: object) -> tuple[str, ...]:
    if raw is None:
        return ()
    if isinstance(raw, (list, tuple)):
        return tuple(str(item).strip() for item in raw if str(item).strip())
    if str(raw).strip().startswith("["):  # a JSON list is accepted too
        return _split_csv(json.loads(str(raw)))
    items: list[str] = []
    for part in str(raw).split(","):
        candidate = part.strip()
        if candidate:
            items.append(candidate)
    return tuple(items)


#: Where a sign-in returns on a developer's own machine: the development build of
#: the app, Expo Go, and the app opened in a browser to look at it.
_DEVELOPMENT_APP_RETURNS = (
    "dev=magenticx-dev://sign-in,"
    "expo-go=exp://127.0.0.1:8081/--/sign-in,"
    "web=http://localhost:8081/sign-in"
)


def _app_return(entry: str) -> tuple[str, str]:
    """One ``name=address`` of ``APP_SIGN_IN_RETURNS``. Raises on anything else."""
    name, _, address = entry.partition("=")
    parsed = urlsplit(address)
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", name) or not parsed.scheme or not parsed.netloc:
        raise ValueError(f"APP_SIGN_IN_RETURNS: {entry!r} is not name=address.")
    if parsed.query or parsed.fragment:
        raise ValueError(f"APP_SIGN_IN_RETURNS: the address of {name!r} takes no query or fragment.")
    return name, address


def _is_public_https_origin(origin: str) -> bool:
    """``https://host[:port]`` on a host that is not loopback."""
    parsed = urlsplit(origin.strip())
    host = (parsed.hostname or "").lower()
    return parsed.scheme == "https" and bool(host) and host not in {"localhost", "127.0.0.1", "::1", "0.0.0.0"}  # nosec B104


class AppSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    env: str = Field("development", validation_alias=AliasChoices("APP_ENV", "ENV"))
    version: str = Field("unknown", validation_alias=AliasChoices("APP_VERSION", "IMAGE_TAG"))
    service_name: str = Field("dialogue_bridge", validation_alias="LOG_SERVICE_NAME")


class DatabaseSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    url: SecretStr = Field(..., validation_alias="DATABASE_URL")
    echo: bool = Field(False, validation_alias="DATABASE_ECHO")
    pool_pre_ping: bool = Field(True, validation_alias="DATABASE_POOL_PRE_PING")
    pool_recycle: int = Field(1800, validation_alias="DATABASE_POOL_RECYCLE")
    pool_size: int = Field(5, validation_alias="DATABASE_POOL_SIZE")
    max_overflow: int = Field(20, validation_alias="DATABASE_MAX_OVERFLOW")

    @field_validator("url", mode="before")
    @classmethod
    def _inject_password(cls, value: object) -> object:
        """Splice a file/env-resolved password into a password-less DATABASE_URL.

        Lets the DB password come from a mounted secret (`DATABASE_PASSWORD_FILE`,
        e.g. a Swarm secret) instead of being inlined in the URL. An inline
        password in the URL always wins, so local dev (`...://admin:admin@...`
        with no `*_FILE` set) is untouched.
        """
        raw = value.get_secret_value() if isinstance(value, SecretStr) else value
        if not isinstance(raw, str) or "://" not in raw:
            return value
        password = _resolve_file_backed_secret("DATABASE_PASSWORD")
        if not password:
            return raw
        scheme, sep, rest = raw.partition("://")
        authority, slash, tail = rest.partition("/")
        if "@" not in authority:
            return raw
        userinfo, at, hostport = authority.rpartition("@")
        if ":" in userinfo:  # inline password already present — leave it
            return raw
        userinfo = f"{userinfo}:{quote(password, safe='')}"
        return f"{scheme}{sep}{userinfo}{at}{hostport}{slash}{tail}"
    # When True (default) the lifespan startup runs ``alembic upgrade head``
    # before the app accepts traffic. Set False to skip migrations on startup —
    # useful as an emergency knob if a buggy migration takes down the API and
    # you need to bring the container up to run a manual ``alembic`` command.
    run_migrations_on_startup: bool = Field(True, validation_alias="RUN_MIGRATIONS_ON_STARTUP")


class SessionSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    secure: bool = Field(True, validation_alias="SESSION_COOKIE_SECURE")
    samesite: str = Field("lax", validation_alias="SESSION_COOKIE_SAMESITE")
    domain: str | None = Field(None, validation_alias="SESSION_COOKIE_DOMAIN")
    access_cookie_name: str | None = Field(None, validation_alias="SESSION_COOKIE_NAME")
    refresh_cookie_name: str | None = Field(None, validation_alias="SESSION_REFRESH_COOKIE_NAME")
    csrf_cookie_name: str | None = Field(None, validation_alias="SESSION_CSRF_COOKIE_NAME")
    csrf_header_name: str = Field("X-CSRF-Token", validation_alias="SESSION_CSRF_HEADER_NAME")

    # --- multi-account (parked sessions) -------------------------------------
    # On by default. It does keep several live refresh tokens per browser, which
    # widens the blast radius of a stolen session from one account to N — bounded
    # by max_parked_accounts, at-rest encryption and per-switch rotation (see
    # plans/19). Set false to turn the whole surface off; every
    # /v1/auth/accounts* route then 404s.
    multi_account_enabled: bool = Field(True, validation_alias="MULTI_ACCOUNT_ENABLED")
    # Names the browser's parked-session index. Opaque random id, never a user id.
    device_cookie_name: str | None = Field(None, validation_alias="SESSION_DEVICE_COOKIE_NAME")
    # Ties a Microsoft sign-in to the browser that started it (login-CSRF defence):
    # a random value set at /oidc/login, whose hash rides with the flow state and
    # must come back with the callback.
    oidc_binding_cookie_name: str | None = Field(None, validation_alias="SESSION_OIDC_BINDING_COOKIE_NAME")
    # Hard ceiling on concurrently signed-in accounts. Each entry is a live bearer
    # credential, so this is a security bound, not a UI nicety — keep it as low as
    # the product allows. Two covers the common personal + work case; asking for a
    # third surfaces the "log out of one to continue" dialog.
    max_parked_accounts: int = Field(2, ge=1, le=10, validation_alias="MAX_PARKED_ACCOUNTS")

    # How many devices one account may be signed in on at once. One more sign-in
    # is never refused: the device unused the longest is signed out instead
    # (engine/account/devices.py). Bounds user_sessions, and keeps every live
    # session visible in Settings → Security.
    max_devices: int = Field(20, ge=2, le=200, validation_alias="MAX_DEVICES_PER_ACCOUNT")

    # General-purpose HMAC secret (used e.g. for short-lived DOCX-preview tokens);
    # no longer used for auth sessions, which are now stateless KMS-signed JWTs.
    token_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))

    # KMS key that wraps each parked token's data key (plan 48). Parking a
    # session needs it and a configured KMS_BACKEND; without them parking fails
    # closed: no token is ever stored in plaintext or under a local key.
    # Unset under KMS_BACKEND=file = the one dev key (keys_config.key_id).
    parked_token_kms_key_id: str = Field(
        default_factory=lambda: keys_config.key_id("PARKED_TOKEN_KMS_KEY_ID"),
        validation_alias="PARKED_TOKEN_KMS_KEY_ID",
    )

    @field_validator("token_secret", mode="before")
    @classmethod
    def _load_token_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        # A KMS-wrapped key (SESSION_TOKEN_SECRET_WRAPPED, plan 48) wins over the
        # plaintext file/env form (local dev; Dennis sets only the wrapped form).
        unwrapped = unwrap.unwrap_secret("SESSION_TOKEN_SECRET", purpose="session_hmac_key", encoding="hex")
        if unwrapped:
            return unwrapped
        resolved = _resolve_file_backed_secret("SESSION_TOKEN_SECRET")
        return resolved if resolved else ""

    @model_validator(mode="after")
    def _apply_cookie_name_defaults(self) -> "SessionSettings":
        host_locked = self.secure and self.domain is None
        defaults = {
            "access_cookie_name": "__Host-mx_session" if host_locked else "mx_session",
            "refresh_cookie_name": "__Host-mx_refresh" if host_locked else "mx_refresh",
            "csrf_cookie_name": "__Host-mx_csrf" if host_locked else "mx_csrf",
            "device_cookie_name": "__Host-mx_device" if host_locked else "mx_device",
            "oidc_binding_cookie_name": "__Host-mx_oidc" if host_locked else "mx_oidc",
        }
        for field_name, default in defaults.items():
            if getattr(self, field_name) is None:
                object.__setattr__(self, field_name, default)
        return self


class JWTSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    issuer: str = Field("magenticx-bridge", validation_alias="JWT_ISSUER")
    audience: str = Field("magenticx", validation_alias="JWT_AUDIENCE")
    access_ttl_seconds: int = Field(28800, validation_alias="JWT_ACCESS_TTL_SECONDS")     # 8 hours
    # Rolling refresh window. A refresh token lives IDLE seconds from issue and
    # slides forward on every refresh, but its expiry never exceeds ABSOLUTE
    # seconds from the original login. Net effect: an active user stays signed in
    # up to ABSOLUTE; being idle longer than IDLE logs them out; ABSOLUTE forces a
    # periodic full re-auth regardless of activity. IDLE should be <= ABSOLUTE; if
    # it isn't, the absolute cap simply dominates (min() below stays correct).
    #
    # Product target: a logged-in user is kept signed in silently for up to 20 days
    # (ABSOLUTE), after which they must re-authenticate; going 12 days (IDLE) without
    # the client managing to refresh (browser closed / device off the whole time)
    # logs them out early. The frontend refreshes proactively and on any 401, so an
    # active session slides toward the 20-day cap without ever prompting for login.
    refresh_idle_ttl_seconds: int = Field(1036800, validation_alias="JWT_REFRESH_IDLE_TTL_SECONDS")           # 12 days
    refresh_absolute_ttl_seconds: int = Field(1728000, validation_alias="JWT_REFRESH_ABSOLUTE_TTL_SECONDS")   # 20 days
    # Grace during which the just-rotated-FROM refresh jti is still accepted, so a
    # legitimate concurrent/retried refresh is not misread as stolen-token reuse.
    refresh_reuse_grace_seconds: int = Field(30, validation_alias="JWT_REFRESH_REUSE_GRACE_SECONDS")
    leeway_seconds: int = Field(30, validation_alias="JWT_LEEWAY_SECONDS")

    @field_validator(
        "leeway_seconds", "access_ttl_seconds",
        "refresh_idle_ttl_seconds", "refresh_absolute_ttl_seconds", "refresh_reuse_grace_seconds",
        mode="after",
    )
    @classmethod
    def _bound_durations(cls, v: int, info) -> int:
        bounds = {
            "leeway_seconds": (0, 300),
            "access_ttl_seconds": (60, 86400),
            "refresh_idle_ttl_seconds": (300, 2592000),           # 5 min .. 30 days
            "refresh_absolute_ttl_seconds": (3600, 15552000),     # 1 h .. 180 days
            "refresh_reuse_grace_seconds": (0, 300),
        }
        lo, hi = bounds[info.field_name]
        if v < lo or v > hi:
            raise ValueError(f"{info.field_name} must be between {lo} and {hi} seconds.")
        return v


# Bounds on a JWT `kid`. Mirrors the check in `core.auth.tokens.verify`, which
# rejects anything outside it before looking a key up — a configured kid that
# verify would refuse is a misconfiguration, so it fails at boot instead.
KID_MIN = 1
KID_MAX = 100_000


def _parse_kid(raw: str, source: str) -> int:
    candidate = raw.strip()
    if not candidate.isdigit():
        raise ValueError(f"{source}: key id {candidate!r} is not a positive integer.")
    kid = int(candidate)
    if not KID_MIN <= kid <= KID_MAX:
        raise ValueError(f"{source}: key id {kid} is outside {KID_MIN}..{KID_MAX}.")
    return kid


class SigningSettings(BaseSettings):
    """How session JWTs are signed, and which public keys verify them.

    Replaces Vault Transit (plan 29, Part B). Vault sealed itself on every
    reboot, and because minting a token needed ``transit/sign``, nobody could log
    in until a human unsealed it.

    **Production signs inside a cloud HSM**, chosen by ``SESSION_SIGNING_BACKEND``:
    ``oci`` (OCI Vault, Dennis today) or ``azure`` (Azure Key Vault / Managed
    HSM). The private key never exists outside the HSM, the bridge sends only a
    SHA-256 digest of ``header.payload``, and gets a signature back. The vendor
    code lives in ``core.vendors.signing``; nothing else names a vendor.

    **The ``file`` backend is for local development only.** A laptop cannot reach
    a cloud HSM and must never hold a production credential. It is refused unless
    selected explicitly, and a test fails CI if the Dennis compose ever selects it.

    **Verification never calls anything.** Every public key the bridge accepts is
    a PEM file loaded at boot (``<public_keys_dir>/<kid>.pem``). Public keys are
    not secret, and holding them locally means the request path stays free of
    network calls — and the bridge boots even while the HSM is unreachable.
    """

    model_config = _BASE_MODEL_CONFIG

    backend: Literal["oci", "azure", "file"] = Field("oci", validation_alias="SESSION_SIGNING_BACKEND")
    # The kid stamped on newly minted tokens. HSM kids start at 100 so they are
    # distinguishable at a glance from Vault Transit's 1, 2, … in logs.
    active_kid: int = Field(100, validation_alias="SESSION_SIGNING_ACTIVE_KID")
    public_keys_dir: str = Field("/app/signing_keys", validation_alias="SESSION_SIGNING_PUBLIC_KEYS_DIR")
    # "kid:key_version,kid:key_version" — the HSM key versions the bridge may
    # sign with: the key version OCID on OCI, the versioned key identifier URL
    # on Azure. Every listed kid also needs its public key file.
    key_versions_raw: str | None = Field(None, validation_alias="SESSION_SIGNING_KEYS")
    # Verify-only kids with no private key behind them anywhere we can reach:
    # used to keep tokens signed by a retired key (including the old Vault
    # Transit key) valid until they age out. Each needs its public key file.
    legacy_kids_raw: str | None = Field(None, validation_alias="SESSION_SIGNING_LEGACY_KIDS")

    # --- file backend (local development) ---
    private_key: SecretStr = Field(default_factory=lambda: SecretStr(""))

    # --- oci backend ---
    oci_crypto_endpoint: str | None = Field(None, validation_alias="OCI_KMS_CRYPTO_ENDPOINT")
    oci_key_id: str | None = Field(None, validation_alias="OCI_KMS_KEY_ID")
    oci_user: str | None = Field(None, validation_alias="OCI_USER_OCID")
    oci_tenancy: str | None = Field(None, validation_alias="OCI_TENANCY_OCID")
    oci_fingerprint: str | None = Field(None, validation_alias="OCI_API_KEY_FINGERPRINT")
    oci_region: str | None = Field(None, validation_alias="OCI_REGION")
    # The API key of a principal whose only permission is `use keys` on the one
    # signing key, and only from Dennis (IAM network source). Swarm secret.
    oci_api_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    oci_connect_timeout_seconds: float = Field(5.0, validation_alias="OCI_KMS_CONNECT_TIMEOUT_SECONDS")
    oci_read_timeout_seconds: float = Field(10.0, validation_alias="OCI_KMS_READ_TIMEOUT_SECONDS")

    # --- azure backend ---
    # A service principal allowed only `sign` on the signing key; with no
    # secret, the host's managed identity (client id picks a user-assigned one).
    azure_tenant_id: str | None = Field(None, validation_alias="AZURE_TENANT_ID")
    azure_client_id: str | None = Field(None, validation_alias="AZURE_CLIENT_ID")
    azure_client_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))
    azure_connect_timeout_seconds: float = Field(5.0, validation_alias="AZURE_KEY_VAULT_CONNECT_TIMEOUT_SECONDS")
    azure_read_timeout_seconds: float = Field(10.0, validation_alias="AZURE_KEY_VAULT_READ_TIMEOUT_SECONDS")

    @field_validator("private_key", mode="before")
    @classmethod
    def _load_private_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_pem("SESSION_SIGNING_PRIVATE_KEY")

    @field_validator("oci_api_key", mode="before")
    @classmethod
    def _load_oci_api_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_file_backed_secret("OCI_API_PRIVATE_KEY") or ""

    @field_validator("azure_client_secret", mode="before")
    @classmethod
    def _load_azure_client_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_file_backed_secret("AZURE_CLIENT_SECRET") or ""

    @field_validator("active_kid", mode="after")
    @classmethod
    def _bound_active_kid(cls, value: int) -> int:
        if not KID_MIN <= value <= KID_MAX:
            raise ValueError(f"SESSION_SIGNING_ACTIVE_KID must be within {KID_MIN}..{KID_MAX}.")
        return value

    @field_validator(
        "oci_connect_timeout_seconds",
        "oci_read_timeout_seconds",
        "azure_connect_timeout_seconds",
        "azure_read_timeout_seconds",
        mode="after",
    )
    @classmethod
    def _bound_timeouts(cls, value: float) -> float:
        # A login waits on this call; never let it hang, never make it instant-fail.
        if not 0.5 <= value <= 60.0:
            raise ValueError("Signing timeouts must be between 0.5 and 60 seconds.")
        return value

    @property
    def key_versions(self) -> dict[int, str]:
        """``SESSION_SIGNING_KEYS`` parsed into ``{kid: key_version}``."""
        versions: dict[int, str] = {}
        for entry in _split_csv(self.key_versions_raw):
            # Split at the first colon only: an Azure key version is a URL.
            kid_raw, sep, version = entry.partition(":")
            if not sep or not version.strip():
                raise ValueError(f"SESSION_SIGNING_KEYS entry {entry!r} is not 'kid:key_version'.")
            kid = _parse_kid(kid_raw, "SESSION_SIGNING_KEYS")
            if kid in versions:
                raise ValueError(f"SESSION_SIGNING_KEYS lists key id {kid} twice.")
            versions[kid] = version.strip()
        return versions

    @property
    def legacy_kids(self) -> tuple[int, ...]:
        """``SESSION_SIGNING_LEGACY_KIDS`` parsed into verify-only key ids."""
        return tuple(_parse_kid(raw, "SESSION_SIGNING_LEGACY_KIDS") for raw in _split_csv(self.legacy_kids_raw))

    def _vendor_requirements(self) -> tuple[tuple[str, bool], ...]:
        """The settings the selected HSM backend cannot sign without."""
        if self.backend == "oci":
            return (
                ("OCI_KMS_CRYPTO_ENDPOINT", bool(self.oci_crypto_endpoint)),
                ("OCI_KMS_KEY_ID", bool(self.oci_key_id)),
                ("OCI_USER_OCID", bool(self.oci_user)),
                ("OCI_TENANCY_OCID", bool(self.oci_tenancy)),
                ("OCI_API_KEY_FINGERPRINT", bool(self.oci_fingerprint)),
                ("OCI_REGION", bool(self.oci_region)),
                ("OCI_API_PRIVATE_KEY_FILE", bool(self.oci_api_key.get_secret_value())),
            )
        # azure: a service principal needs all three; a managed identity none.
        if self.azure_client_secret.get_secret_value():
            return (
                ("AZURE_TENANT_ID", bool(self.azure_tenant_id)),
                ("AZURE_CLIENT_ID", bool(self.azure_client_id)),
            )
        return ()

    @model_validator(mode="after")
    def _require_backend_config(self) -> SigningSettings:
        # Parsing here, not lazily, so a malformed list fails at boot rather
        # than on the first login.
        versions = self.key_versions
        legacy = self.legacy_kids
        if self.active_kid in legacy:
            raise ValueError("SESSION_SIGNING_ACTIVE_KID cannot also be a verify-only legacy kid.")
        overlap = set(versions) & set(legacy)
        if overlap:
            raise ValueError(f"Key ids {sorted(overlap)} are both signing and verify-only.")

        if self.backend == "file":
            if not self.private_key.get_secret_value():
                raise ValueError(
                    "SESSION_SIGNING_BACKEND=file needs SESSION_SIGNING_PRIVATE_KEY_FILE "
                    "(local development only)."
                )
            return self

        missing = [name for name, present in self._vendor_requirements() if not present]
        if not versions:
            missing.append("SESSION_SIGNING_KEYS")
        if missing:
            raise ValueError(
                f"Session signing uses SESSION_SIGNING_BACKEND={self.backend} but these are not set: "
                + ", ".join(missing)
                + ". Refusing to start: no token could ever be issued."
            )
        if self.backend == "oci" and not self.oci_crypto_endpoint.startswith("https://"):
            raise ValueError("OCI_KMS_CRYPTO_ENDPOINT must be an https:// URL.")
        if self.backend == "azure":
            bad = [kid for kid, version in versions.items() if not version.startswith("https://") or "/keys/" not in version]
            if bad:
                raise ValueError(
                    f"SESSION_SIGNING_KEYS kids {bad} are not Azure Key Vault key identifiers (https://…/keys/<name>/<version>)."
                )
        if self.active_kid not in versions:
            raise ValueError(
                f"SESSION_SIGNING_ACTIVE_KID={self.active_kid} has no key version in SESSION_SIGNING_KEYS."
            )
        return self


class EntraSettings(BaseSettings):
    """Microsoft Entra ID (provider id ``entra``): the bridge as an OIDC Relying Party through MSAL.

    Dennis signs in with Entra today. ``tenant_id``, ``client_id`` and
    ``client_secret`` are required when Entra is the identity provider: the root
    ``Settings`` refuses to start without them, because a bridge with no way to
    sign in would serve a login page with no way in at all.
    """

    model_config = _BASE_MODEL_CONFIG

    tenant_id: str | None = Field(None, validation_alias="ENTRA_TENANT_ID")
    client_id: str | None = Field(None, validation_alias="ENTRA_CLIENT_ID")
    client_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # Browser-facing callback URL, registered verbatim in the Entra app. Behind
    # nginx the request URL is the internal host, so this must be configured
    # explicitly (per environment) to exactly match the registered redirect URI.
    redirect_uri: str | None = Field(None, validation_alias="ENTRA_REDIRECT_URI")
    # Comma-separated Entra security-group Object IDs allowed to sign in. Empty =
    # no group restriction. Enforced fail-closed in the callback.
    allowed_group_ids: str | None = Field(None, validation_alias="ENTRA_ALLOWED_GROUP_IDS")
    authority_host: str = Field("https://login.microsoftonline.com", validation_alias="ENTRA_AUTHORITY_HOST")

    @field_validator("client_secret", mode="before")
    @classmethod
    def _load_client_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_file_backed_secret("ENTRA_CLIENT_SECRET") or ""

    @property
    def enabled(self) -> bool:
        return bool(self.tenant_id and self.client_id and self.client_secret.get_secret_value())

    @property
    def missing(self) -> list[str]:
        """The required settings that are not set, by env name."""
        return [
            name
            for name, present in (
                ("ENTRA_TENANT_ID", bool(self.tenant_id)),
                ("ENTRA_CLIENT_ID", bool(self.client_id)),
                ("ENTRA_CLIENT_SECRET", bool(self.client_secret.get_secret_value())),
            )
            if not present
        ]

    @property
    def authority(self) -> str:
        return f"{self.authority_host.rstrip('/')}/{self.tenant_id}"

    @property
    def issuer(self) -> str:
        """The ``iss`` of this tenant's v2 id_tokens — what its accounts are recorded under."""
        return f"{self.authority}/v2.0"

    @property
    def label(self) -> str:
        """The name the sign-in button shows."""
        return "Microsoft"

    @property
    def allowed_groups(self) -> set[str]:
        return {g.strip() for g in (self.allowed_group_ids or "").split(",") if g.strip()}


#: The OpenID Connect IdPs verified end to end against the bridge (see
#: ``docs/flows/authentication-and-session.md`` § Supported IdPs); each gets its
#: own sign-in button. Any other standard IdP still works, behind a neutral one.
OidcBrand = Literal["keycloak", "authentik", "zitadel", "authelia", "google", "aws", "oracle"]
SUPPORTED_OIDC_BRANDS: tuple[str, ...] = get_args(OidcBrand)


class OidcSettings(BaseSettings):
    """One standard OpenID Connect IdP: Okta, Keycloak, Auth0, Google, ….

    The bridge runs the authorization-code flow with PKCE itself and validates
    the id_token against the issuer's published keys (``core.vendors.identity.oidc``).
    ``issuer``, ``client_id`` and ``client_secret`` are required for every IdP
    listed in ``IDENTITY_PROVIDERS``; the issuer must be https.

    The provider id ``oidc`` reads the plain ``OIDC_*`` variables. Any other id
    reads its own ``OIDC_<ID>_*`` set (:func:`oidc_settings_for`), so several
    IdPs can sit side by side.
    """

    model_config = _BASE_MODEL_CONFIG

    #: The env-var prefix this section was read from (``OIDC_`` or ``OIDC_<ID>_``);
    #: only names the missing variables in the boot error.
    env_prefix: str = Field("OIDC_", exclude=True)
    #: The name the sign-in button shows ("Sign in with <label>").
    label: str | None = Field(None, max_length=40, validation_alias="OIDC_LABEL")
    #: Which supported IdP this is, for its own sign-in button (logo and face).
    #: Unset: the provider id when it names one (``keycloak``…), else a neutral button.
    brand: OidcBrand | None = Field(None, validation_alias="OIDC_BRAND")

    # Exactly as the IdP's discovery document names it (``iss`` must match it).
    issuer: str | None = Field(None, validation_alias="OIDC_ISSUER")
    # Where the discovery document lives, when it is not ``<issuer>/.well-known/…``:
    # OCI Identity Domains serve it on the domain's own host while every domain
    # names the one global issuer. The document must still name ``issuer`` exactly.
    discovery_url: str | None = Field(None, validation_alias="OIDC_DISCOVERY_URL")
    client_id: str | None = Field(None, validation_alias="OIDC_CLIENT_ID")
    client_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # Browser-facing callback URL, registered verbatim at the IdP.
    redirect_uri: str | None = Field(None, validation_alias="OIDC_REDIRECT_URI")
    # Who may sign in: at least one of the two lists, or ACCESS_BY_IDP, must be
    # set (fail closed), and matching either list lets the person in.
    # Comma-separated group values, matched against the id_token's ``groups_claim``.
    allowed_group_ids: str | None = Field(None, validation_alias="OIDC_ALLOWED_GROUPS")
    # Comma-separated verified emails (``ana@example.com``) or whole domains
    # (``@example.com``): for IdPs that send no groups claim, such as Google.
    allowed_emails_raw: str | None = Field(None, validation_alias="OIDC_ALLOWED_EMAILS")
    # The IdP itself decides who may sign in: it issues tokens only to the users
    # assigned to this app (OCI Identity Domains: "Enforce grants as
    # authorization"). An explicit opt-in, for an IdP whose user directory is
    # ours alone — never for one anyone can join (Google, a self-service pool).
    # A list set beside it still narrows who gets in.
    access_by_idp: bool = Field(False, validation_alias="OIDC_ACCESS_BY_IDP")
    groups_claim: str = Field("groups", min_length=1, max_length=128, validation_alias="OIDC_GROUPS_CLAIM")
    scopes: str = Field("openid profile email", validation_alias="OIDC_SCOPES")
    token_auth_method: Literal["client_secret_basic", "client_secret_post"] = Field(
        "client_secret_basic", validation_alias="OIDC_TOKEN_AUTH_METHOD"
    )
    timeout_seconds: float = Field(10.0, ge=1.0, le=60.0, validation_alias="OIDC_TIMEOUT_SECONDS")
    # How a re-authentication asks for the credentials again. ``login`` sends
    # ``prompt=login``; ``omit`` sends only ``max_age`` and relies on the
    # ``auth_time`` check, for IdPs that reject ``prompt=login`` (Google).
    reauth_prompt: Literal["login", "omit"] = Field("login", validation_alias="OIDC_REAUTH_PROMPT")
    # Whether an ordinary sign-in also asks for the credentials (``prompt=login``)
    # instead of riding the IdP's own session. For an IdP people are signed in to
    # for something else: the Oracle Cloud console shares our app's domain, so
    # without this the button signs in whoever has the console open.
    always_ask_login: bool = Field(False, validation_alias="OIDC_ALWAYS_ASK_LOGIN")
    # Where the IdP sends the browser back after it signed the person out there,
    # registered verbatim at the IdP (``…/api/v1/auth/oidc/signed-out``). Setting it
    # turns the account choice on: a sign-in first looks for an open session at the
    # IdP and, when there is one, asks whether to use that account or another
    # (``core.auth.account_choice``). For an IdP that has no account picker of its
    # own and refuses another person's password while a session is open (Oracle).
    post_logout_redirect_uri: str | None = Field(None, validation_alias="OIDC_POST_LOGOUT_REDIRECT_URI")

    @field_validator("brand", "discovery_url", "allowed_emails_raw", "post_logout_redirect_uri", mode="before")
    @classmethod
    def _blank_is_none(cls, value: object) -> object:
        # An empty OIDC_*= (the compose passes it through) means "not set".
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("reauth_prompt", mode="before")
    @classmethod
    def _blank_reauth_prompt_is_login(cls, value: object) -> object:
        return "login" if isinstance(value, str) and not value.strip() else value

    @field_validator("access_by_idp", "always_ask_login", mode="before")
    @classmethod
    def _blank_flag_is_off(cls, value: object) -> object:
        return False if isinstance(value, str) and not value.strip() else value

    @field_validator("discovery_url", mode="after")
    @classmethod
    def _discovery_url_is_https(cls, value: str | None) -> str | None:
        if value is not None and not value.startswith("https://"):
            raise ValueError("OIDC_DISCOVERY_URL must be an https:// URL.")
        return value

    @field_validator("post_logout_redirect_uri", mode="after")
    @classmethod
    def _post_logout_uri_is_absolute(cls, value: str | None) -> str | None:
        # http too: localhost in development, like the callback URL.
        if value is not None and not value.startswith(("https://", "http://")):
            raise ValueError("OIDC_POST_LOGOUT_REDIRECT_URI must be an absolute URL.")
        return value

    @field_validator("allowed_emails_raw", mode="after")
    @classmethod
    def _allowed_emails_are_well_formed(cls, value: str | None) -> str | None:
        for entry in _split_csv(value):
            _local, at, domain = entry.partition("@")
            if not at or "@" in domain or "." not in domain or " " in entry:
                raise ValueError(f"OIDC_ALLOWED_EMAILS entry {entry!r} is neither an email nor an @domain.")
        return value

    @field_validator("client_secret", mode="before")
    @classmethod
    def _load_client_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_file_backed_secret("OIDC_CLIENT_SECRET") or ""

    @field_validator("scopes", mode="after")
    @classmethod
    def _scopes_include_openid(cls, value: str) -> str:
        if "openid" not in value.split():
            raise ValueError("OIDC_SCOPES must include openid.")
        return value

    @property
    def enabled(self) -> bool:
        return bool(self.issuer and self.client_id and self.client_secret.get_secret_value())

    @property
    def missing(self) -> list[str]:
        """The required settings that are not set, by env name."""
        return [
            name
            for name, present in (
                (f"{self.env_prefix}ISSUER", bool(self.issuer)),
                (f"{self.env_prefix}CLIENT_ID", bool(self.client_id)),
                (f"{self.env_prefix}CLIENT_SECRET", bool(self.client_secret.get_secret_value())),
                # Fail closed: an IdP with no access rule would let in anyone it knows.
                (
                    f"{self.env_prefix}ALLOWED_GROUPS, {self.env_prefix}ALLOWED_EMAILS"
                    f" or {self.env_prefix}ACCESS_BY_IDP",
                    bool(self.allowed_groups or self.allowed_emails or self.access_by_idp),
                ),
            )
            if not present
        ]

    @property
    def allowed_groups(self) -> set[str]:
        return {g.strip() for g in (self.allowed_group_ids or "").split(",") if g.strip()}

    @property
    def allowed_emails(self) -> set[str]:
        """Lower-cased allowed emails and ``@domain`` entries."""
        return {entry.lower() for entry in _split_csv(self.allowed_emails_raw)}


#: The ``OidcSettings`` fields a named provider reads from ``OIDC_<ID>_<SUFFIX>``.
_OIDC_ENV_SUFFIXES = {
    "issuer": "ISSUER",
    "client_id": "CLIENT_ID",
    "redirect_uri": "REDIRECT_URI",
    "allowed_group_ids": "ALLOWED_GROUPS",
    "groups_claim": "GROUPS_CLAIM",
    "scopes": "SCOPES",
    "token_auth_method": "TOKEN_AUTH_METHOD",
    "timeout_seconds": "TIMEOUT_SECONDS",
    "label": "LABEL",
    "brand": "BRAND",
    "discovery_url": "DISCOVERY_URL",
    "allowed_emails_raw": "ALLOWED_EMAILS",
    "reauth_prompt": "REAUTH_PROMPT",
    "always_ask_login": "ALWAYS_ASK_LOGIN",
    "post_logout_redirect_uri": "POST_LOGOUT_REDIRECT_URI",
    "access_by_idp": "ACCESS_BY_IDP",
}
#: A provider id: what ``IDENTITY_PROVIDERS`` lists, the env prefix of its
#: section, and the value recorded on an account's sign-in methods.
_PROVIDER_ID_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
#: Upper bound on configured IdPs: each is a button and a trust decision.
MAX_IDENTITY_PROVIDERS = 8


def oidc_settings_for(provider_id: str) -> OidcSettings:
    """The ``OidcSettings`` of one generic OIDC provider.

    ``oidc`` is the plain ``OIDC_*`` set. Any other id reads only its own
    ``OIDC_<ID>_*`` variables: every field is passed explicitly, so a value the
    named set leaves out falls back to the field's default and never to the
    plain ``OIDC_*`` of a different IdP.
    """
    if provider_id == "oidc":
        return OidcSettings()
    prefix = f"OIDC_{provider_id.upper()}_"
    values: dict[str, Any] = {}
    for field_name, suffix in _OIDC_ENV_SUFFIXES.items():
        raw = os.getenv(f"{prefix}{suffix}")
        if raw is not None and raw.strip():
            values[field_name] = raw.strip()
        else:
            default = OidcSettings.model_fields[field_name].default
            values[field_name] = default
    return OidcSettings.model_validate(
        {
            **{OidcSettings.model_fields[k].validation_alias or k: v for k, v in values.items()},
            "client_secret": _resolve_file_backed_secret(f"{prefix}CLIENT_SECRET") or "",
            "env_prefix": prefix,
        }
    )


class IdentitySettings(BaseSettings):
    """Who signs people in, and where the browser lands afterwards.

    ``IDENTITY_PROVIDERS`` lists the IdPs people may sign in with, in the order
    the login page shows them (``core.vendors.identity``). ``entra`` is
    Microsoft Entra ID (the default, and Dennis today); any other id is a
    standard OpenID Connect IdP — ``oidc`` reads ``OIDC_*``, a named one such as
    ``keycloak`` reads ``OIDC_KEYCLOAK_*``. Every listed IdP must be fully
    configured: sign-in is the only way in (plan 29 removed username/password),
    so the root ``Settings`` refuses to start otherwise. The landing pages are
    the same for every IdP.

    A person may link more than one of them to one account (Settings →
    Security → Sign-in methods, ``engine.account.sign_in_methods``); a sign-in
    is still resolved only by its ``(issuer, subject)``.
    """

    model_config = _BASE_MODEL_CONFIG

    providers_raw: str = Field("entra", validation_alias="IDENTITY_PROVIDERS")
    # SPA path to land on after a successful sign-in.
    post_login_redirect: str = Field("/", validation_alias="LOGIN_POST_REDIRECT")
    # SPA path a brand-new account lands on after its first sign-in (the
    # first-visit welcome). Fixed config like the other redirects, never taken
    # from the request.
    welcome_redirect: str = Field("/login?welcome=1", validation_alias="LOGIN_WELCOME_REDIRECT")
    # SPA path (with an error query) to bounce to when a sign-in is denied/fails.
    login_error_redirect: str = Field("/login", validation_alias="LOGIN_ERROR_REDIRECT")
    entra: EntraSettings = Field(default_factory=EntraSettings)
    oidc: OidcSettings = Field(default_factory=OidcSettings)
    #: The named generic IdPs (every listed id but ``entra`` and ``oidc``), by id.
    #: Filled from ``OIDC_<ID>_*`` by the validator below unless given.
    named_oidc: dict[str, OidcSettings] = Field(default_factory=dict)

    #: Where the browser is sent to open the mobile app after an app sign-in, by
    #: name: ``name=address`` pairs, comma separated. The app names its entry and
    #: can never bring an address of its own. None listed = app sign-in is off,
    #: which is the default outside development.
    app_returns_raw: str | None = Field(None, validation_alias="APP_SIGN_IN_RETURNS")

    @property
    def app_returns(self) -> dict[str, str]:
        """The configured return addresses, by app name."""
        return dict(_app_return(entry) for entry in _split_csv(self.app_returns_raw))

    @property
    def provider_ids(self) -> tuple[str, ...]:
        """The configured IdP ids, in login-page order (validated, never empty)."""
        return tuple(p.strip().lower() for p in self.providers_raw.split(",") if p.strip())

    @property
    def default_provider(self) -> str:
        """The IdP a sign-in uses when none is named: the first listed."""
        return self.provider_ids[0]

    def provider_settings(self, provider_id: str) -> EntraSettings | OidcSettings:
        """The settings section of one configured IdP; ``KeyError`` for an unlisted id."""
        if provider_id not in self.provider_ids:
            raise KeyError(provider_id)
        if provider_id == "entra":
            return self.entra
        if provider_id == "oidc":
            return self.oidc
        return self.named_oidc[provider_id]

    def provider_kind(self, provider_id: str) -> Literal["entra", "oidc"]:
        return "entra" if provider_id == "entra" else "oidc"

    def provider_brand(self, provider_id: str) -> str | None:
        """Whose sign-in button an IdP gets: ``microsoft``, a supported OIDC brand, or ``None`` (neutral)."""
        cfg = self.provider_settings(provider_id)
        if isinstance(cfg, EntraSettings):
            return "microsoft"
        if cfg.brand:
            return cfg.brand
        return provider_id if provider_id in SUPPORTED_OIDC_BRANDS else None

    def provider_label(self, provider_id: str) -> str:
        """The name a sign-in button and a sign-in method show for an IdP."""
        cfg = self.provider_settings(provider_id)
        if isinstance(cfg, EntraSettings):
            return cfg.label
        if cfg.label:
            return cfg.label
        return "Single sign-on" if provider_id == "oidc" else provider_id.replace("_", " ").title()

    @property
    def enabled(self) -> bool:
        """Every listed IdP is fully configured."""
        return not self.missing

    @property
    def missing(self) -> list[str]:
        """The required settings any listed IdP lacks, by env name."""
        return [name for pid in self.provider_ids for name in self.provider_settings(pid).missing]

    @property
    def redirect_uri(self) -> str | None:
        """The default IdP's configured browser-facing callback URL (one callback serves every IdP)."""
        return self.provider_settings(self.default_provider).redirect_uri

    @model_validator(mode="after")
    def _validate_providers(self) -> IdentitySettings:
        # The old single-provider variable would otherwise be ignored silently
        # (extra="ignore") and the bridge would fall back to Entra.
        if os.getenv("IDENTITY_PROVIDER") and not os.getenv("IDENTITY_PROVIDERS"):
            raise ValueError("IDENTITY_PROVIDER was renamed to IDENTITY_PROVIDERS (a comma-separated list).")
        ids = self.provider_ids
        if not ids:
            raise ValueError("IDENTITY_PROVIDERS must name at least one identity provider.")
        if len(ids) > MAX_IDENTITY_PROVIDERS:
            raise ValueError(f"IDENTITY_PROVIDERS may name at most {MAX_IDENTITY_PROVIDERS} identity providers.")
        if len(set(ids)) != len(ids):
            raise ValueError("IDENTITY_PROVIDERS names an identity provider twice.")
        for pid in ids:
            if not _PROVIDER_ID_RE.fullmatch(pid):
                raise ValueError(f"IDENTITY_PROVIDERS: {pid!r} is not a valid id (a-z, 0-9, _; up to 32).")
            if pid not in ("entra", "oidc") and pid not in self.named_oidc:
                self.named_oidc[pid] = oidc_settings_for(pid)
        issuers: dict[str, str] = {}
        for pid in ids:
            cfg = self.provider_settings(pid)
            if not isinstance(cfg, OidcSettings) or not cfg.issuer:
                continue
            if not cfg.issuer.startswith("https://"):
                raise ValueError(f"{cfg.env_prefix}ISSUER must be an https:// URL.")
            # An account is found by (issuer, subject): two IdPs naming the same
            # issuer (every OCI Identity Domain names one global issuer) could
            # hand one account's subject to a person of the other.
            if cfg.issuer in issuers:
                raise ValueError(f"{issuers[cfg.issuer]} and {pid} name the same OIDC issuer.")
            issuers[cfg.issuer] = pid
        return self


class TlsSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    ca_cert_path: str | None = Field(None, validation_alias="INTERNAL_CA_CERT_PATH")
    # Wrapped in SecretStr (the key is private material) so the paths cannot surface
    # in a settings repr/dump; the CA cert is public, so ca_cert_path stays str.
    client_cert_path: SecretStr | None = Field(None, validation_alias="INTERNAL_CLIENT_CERT_PATH")
    client_key_path: SecretStr | None = Field(None, validation_alias="INTERNAL_CLIENT_KEY_PATH")


class UpstreamSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    agents_service_url: str = Field("https://agents:8003", validation_alias="AGENTS_SERVICE_URL")
    # Pause before the one retry of an upstream call that failed in transport
    # (`UpstreamErrorHandler.run_with_retries`): long enough to ride out a
    # connection reset during an agents-service restart, short enough not to
    # stall the request.
    retry_delay_seconds: float = Field(0.2, ge=0.0, le=5.0, validation_alias="UPSTREAM_RETRY_DELAY_SECONDS")


class InferenceSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # Cap stored TOOL_CALL_RESULT content in the per-run event log; oversized
    # results are cut and flagged with "truncated": true so the UI can say so.
    tool_result_max_chars: int = Field(16000, validation_alias="INFERENCE_TOOL_RESULT_MAX_CHARS")
    # The run's SSE stream sends a `: ping` comment after this long without a
    # frame, so a run that thinks (or waits at an approval) is not cut by an
    # idle proxy timeout — Cloudflare's is ~100 s, nginx's read timeout 3600 s.
    sse_heartbeat_seconds: float = Field(15.0, ge=1, le=60, validation_alias="INFERENCE_SSE_HEARTBEAT_SECONDS")
    # How many messages the composer may queue behind a running answer. One
    # more is refused (409) and stays in the composer.
    queue_max_messages: int = Field(5, ge=1, le=20, validation_alias="INFERENCE_QUEUE_MAX_MESSAGES")
    # Steering (SSE plan, phase 5): how long the "a message waits behind this
    # run" doorbell (Redis `run:{id}:steer`) may outlive a run that never
    # cleared it. Only a cap — a claim, a run-end send or a cancel clears it.
    steer_doorbell_ttl_seconds: int = Field(
        86400, ge=60, le=7 * 86400, validation_alias="INFERENCE_STEER_DOORBELL_TTL_SECONDS"
    )
    # Several approvals pending at once (parallel sub-agents) and answered
    # together go to the agents service in ONE resume, keyed by interrupt id.
    # Off: one resume per decision, in the order the run surfaced them — still
    # lossless, only slower. Needs an agents service that accepts `resumes`.
    batch_hitl_resume: bool = Field(True, validation_alias="INFERENCE_BATCH_HITL_RESUME")


class PricingSettings(BaseSettings):
    """Model prices for the Usage tab's cost figures (plan 41).

    The defaults live in ``utils/pricing.py``; this is only the operator's
    override, a JSON object of ``{model: {input, cached_input, output,
    long_context?}}`` in USD per 1M tokens, merged over them. From
    ``MODEL_PRICES_JSON_FILE`` (a mounted file, the repo's ``*_FILE``
    convention) or ``MODEL_PRICES_JSON`` itself. Parsed and validated when
    ``utils.pricing`` is imported at startup, so a bad value stops the
    bridge from starting rather than pricing every answer wrong.
    """
    model_config = _BASE_MODEL_CONFIG

    prices_json: str = Field("", validation_alias="MODEL_PRICES_JSON")

    @field_validator("prices_json", mode="before")
    @classmethod
    def _load_prices_json(cls, value: object) -> object:
        resolved = _resolve_file_backed_secret("MODEL_PRICES_JSON")
        if resolved:
            return resolved
        return value.strip() if isinstance(value, str) else ""


class SpeechSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    dictation_max_bytes: int = Field(25 * 1024 * 1024, validation_alias="SPEECH_DICTATION_MAX_BYTES")
    dictation_read_chunk_bytes: int = Field(1024 * 1024, validation_alias="SPEECH_DICTATION_READ_CHUNK_BYTES")
    # The most of an answer that is read aloud (about 20 minutes of sound); the
    # rest is left in the chat. The sound is streamed and made only as it is
    # listened to, so this bounds a forgotten tab, not the wait.
    read_aloud_max_chars: int = Field(20_000, ge=500, le=50_000, validation_alias="SPEECH_READ_ALOUD_MAX_CHARS")


class AttachmentSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    max_size_bytes: int = Field(25 * 1024 * 1024, validation_alias="ATTACHMENT_MAX_SIZE_BYTES")
    max_total_bytes: int = Field(25 * 1024 * 1024, validation_alias="ATTACHMENT_MAX_TOTAL_BYTES")
    max_per_message: int = Field(10, validation_alias="ATTACHMENT_MAX_PER_MESSAGE")
    docx_preview_token_ttl_seconds: int = Field(60, validation_alias="ATTACHMENT_DOCX_PREVIEW_TOKEN_TTL_SECONDS")
    inline_cache_max_age_seconds: int = Field(300, validation_alias="ATTACHMENT_INLINE_CACHE_MAX_AGE_SECONDS")
    stream_chunk_bytes: int = Field(512 * 1024, validation_alias="ATTACHMENT_STREAM_CHUNK_BYTES")
    # PDF previews of Office files (plan 44, Phase 4.5), rendered in the
    # sandbox box. The source cap is the runner's input cap (20 MiB); the PDF
    # cap bounds what is held in memory, served and cached.
    pdf_preview_max_source_bytes: int = Field(
        20 * 1024 * 1024, ge=1, validation_alias="ATTACHMENT_PDF_PREVIEW_MAX_SOURCE_BYTES"
    )
    pdf_preview_max_bytes: int = Field(30 * 1024 * 1024, ge=1, validation_alias="ATTACHMENT_PDF_PREVIEW_MAX_BYTES")
    # Artifacts-page thumbnails (GET /v1/attachments/thumbnail/…). The source
    # cap bounds what one request reads from the database (413 above it); the
    # pixel cap is checked from the header before a pixel is decoded, and is
    # also Pillow's process-wide MAX_IMAGE_PIXELS (decompression bombs). A
    # decoded 40 MP image is ~160 MB, so only a few decodes run at once.
    thumbnail_max_source_bytes: int = Field(
        25 * 1024 * 1024, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_MAX_SOURCE_BYTES"
    )
    thumbnail_max_pixels: int = Field(40_000_000, ge=65_536, validation_alias="ATTACHMENT_THUMBNAIL_MAX_PIXELS")
    thumbnail_max_concurrent: int = Field(2, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_MAX_CONCURRENT")
    # First-page thumbnails of PDF / Word / PowerPoint files. PDFium is not
    # thread-safe, so one page renders at a time; a request waits for its turn
    # and for the render at most this long (then 503, and the UI keeps the
    # icon). A PDF with more pages than the cap is not opened past its header.
    thumbnail_page_timeout_seconds: float = Field(
        20.0, gt=0, validation_alias="ATTACHMENT_THUMBNAIL_PAGE_TIMEOUT_SECONDS"
    )
    thumbnail_pdf_max_pages: int = Field(10_000, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_PDF_MAX_PAGES")
    # Office files with no cached PDF yet are converted in the sandbox box for
    # their thumbnail: at most this many at once from thumbnails, so a grid of
    # new Word files never fills the box for everyone else.
    thumbnail_office_max_concurrent: int = Field(
        2, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_OFFICE_MAX_CONCURRENT"
    )
    # A workbook's grid snippet: every zip part openpyxl reads whole (shared
    # strings, styles, the workbook) must unpack to at most the first cap, and
    # the whole archive to at most the second — a zip bomb is refused from
    # its directory before anything is inflated.
    thumbnail_sheet_max_part_bytes: int = Field(
        16 * 1024 * 1024, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_SHEET_MAX_PART_BYTES"
    )
    thumbnail_sheet_max_unpacked_bytes: int = Field(
        200 * 1024 * 1024, ge=1, validation_alias="ATTACHMENT_THUMBNAIL_SHEET_MAX_UNPACKED_BYTES"
    )
    # A thumbnail never changes for a given blob (blobs are immutable), so the
    # browser keeps it a day and revalidates with its ETag after that.
    thumbnail_cache_max_age_seconds: int = Field(
        86400, ge=0, validation_alias="ATTACHMENT_THUMBNAIL_CACHE_MAX_AGE_SECONDS"
    )


class OutputCaptureSettings(BaseSettings):
    """The run-end snapshot of the files an agent presented (engine/inference/output_capture.py)."""
    model_config = _BASE_MODEL_CONFIG

    # Files fetched per request; the agents service reads at most
    # OUTPUT_MAX_FILES (20) per request.
    batch_files: int = Field(20, ge=1, le=20, validation_alias="OUTPUT_CAPTURE_BATCH_FILES")


class ExportSettings(BaseSettings):
    """"Export my data" (plan 27): one streamed zip of everything a user owns.

    Every bound here exists because the export is the one operation that reads a
    user's whole history, on a box (Dennis) whose memory is shared by every stack.
    The archive is streamed — read a page or a slice, write it, drop it — so its
    size never reaches memory or disk; these numbers bound how much is in flight.
    """
    model_config = _BASE_MODEL_CONFIG

    # Kill switch, on by default: DATA_EXPORT_ENABLED=false stops new exports
    # (status reports it, token minting is refused) without a release.
    enabled: bool = Field(True, validation_alias="DATA_EXPORT_ENABLED")
    # One export per user per week, stored on users.last_export_at so it holds
    # even when Redis is down (rate limiting fails open; this must not). A week,
    # because a full export can be tens of GB of egress and disk reads on a VM
    # every other stack shares; an export that does not finish hands it back.
    cooldown_minutes: int = Field(7 * 24 * 60, validation_alias="EXPORT_COOLDOWN_MINUTES")
    # Exports running at once across the service. Each holds a database
    # connection only for one short query at a time, but runs for minutes.
    max_concurrent: int = Field(2, validation_alias="EXPORT_MAX_CONCURRENT")
    # Rows per keyset page; bounds the rows in memory at any moment.
    page_rows: int = Field(50, validation_alias="EXPORT_PAGE_ROWS")
    # Bytes per attachment slice read from Postgres.
    chunk_bytes: int = Field(1024 * 1024, validation_alias="EXPORT_CHUNK_BYTES")
    # Absolute ceiling on one export's duration. A backstop only: what actually
    # ends a dead download is the stall timeout below. At the rate cap, 6 h
    # covers ~500 GiB.
    max_seconds: int = Field(6 * 3600, validation_alias="EXPORT_MAX_SECONDS")
    # A download whose client accepts nothing for this long is ended, freeing its
    # slot and handing the cooldown back. Checked on every write to the client —
    # a client that stops reading blocks the write, and nothing else would notice.
    stall_seconds: int = Field(300, validation_alias="EXPORT_STALL_SECONDS")
    # Ceiling on one export's speed (~200 Mbit/s): a fast client cannot take most
    # of the uplink and the disk reads of a VM every other stack shares.
    max_bytes_per_second: int = Field(25 * 1024 * 1024, validation_alias="EXPORT_MAX_BYTES_PER_SECOND")
    # Lifetime of the one-time download token minted by the CSRF-protected POST.
    token_ttl_seconds: int = Field(60, validation_alias="EXPORT_TOKEN_TTL_SECONDS")

    @field_validator("page_rows", mode="after")
    @classmethod
    def _bound_page(cls, v: int) -> int:
        if v < 1 or v > 500:
            raise ValueError("EXPORT_PAGE_ROWS must be between 1 and 500.")
        return v

    @field_validator("chunk_bytes", mode="after")
    @classmethod
    def _bound_chunk(cls, v: int) -> int:
        if v < 64 * 1024 or v > 8 * 1024 * 1024:
            raise ValueError("EXPORT_CHUNK_BYTES must be between 64 KiB and 8 MiB.")
        return v

    @field_validator("max_concurrent", mode="after")
    @classmethod
    def _bound_concurrency(cls, v: int) -> int:
        if v < 1 or v > 4:
            raise ValueError("EXPORT_MAX_CONCURRENT must be between 1 and 4.")
        return v

    @field_validator("max_seconds", mode="after")
    @classmethod
    def _bound_duration(cls, v: int) -> int:
        if v < 600 or v > 24 * 3600:
            raise ValueError("EXPORT_MAX_SECONDS must be between 600 and 86400.")
        return v

    @field_validator("stall_seconds", mode="after")
    @classmethod
    def _bound_stall(cls, v: int) -> int:
        if v < 30 or v > 3600:
            raise ValueError("EXPORT_STALL_SECONDS must be between 30 and 3600.")
        return v

    @field_validator("max_bytes_per_second", mode="after")
    @classmethod
    def _bound_rate(cls, v: int) -> int:
        if v < 1024 * 1024 or v > 1024 * 1024 * 1024:
            raise ValueError("EXPORT_MAX_BYTES_PER_SECOND must be between 1 MiB and 1 GiB.")
        return v

    @field_validator("cooldown_minutes", mode="after")
    @classmethod
    def _bound_cooldown(cls, v: int) -> int:
        # Zero would remove the only bound on how often one user can pull their
        # whole history; past 30 days a user could not get their data in time.
        if v < 1 or v > 30 * 24 * 60:
            raise ValueError("EXPORT_COOLDOWN_MINUTES must be between 1 and 43200 (30 days).")
        return v


class ProfileSettings(BaseSettings):
    """Edit profile: the photo a user can upload.

    The upload is read in chunks and refused past ``avatar_max_upload_bytes``
    before it is decoded; the decoder refuses images over
    ``avatar_max_pixels`` (a decompression bomb is a few KB that expands to GBs).
    What is stored is always a fresh ``avatar_size_px`` square WebP.
    """
    model_config = _BASE_MODEL_CONFIG

    avatar_max_upload_bytes: int = Field(5 * 1024 * 1024, ge=1024, validation_alias="AVATAR_MAX_UPLOAD_BYTES")
    avatar_read_chunk_bytes: int = Field(64 * 1024, ge=1024, validation_alias="AVATAR_READ_CHUNK_BYTES")
    avatar_max_pixels: int = Field(40_000_000, ge=65_536, validation_alias="AVATAR_MAX_PIXELS")
    avatar_size_px: int = Field(256, ge=64, le=1024, validation_alias="AVATAR_SIZE_PX")


class ProblemReportSettings(BaseSettings):
    """The picture that may come with a reported bug.

    Refused above ``picture_max_bytes`` before it is decoded, and stored with its
    longest side at most ``picture_max_side_px``.
    """
    model_config = _BASE_MODEL_CONFIG

    picture_max_bytes: int = Field(5 * 1024 * 1024, ge=1024, validation_alias="PROBLEM_PICTURE_MAX_BYTES")
    picture_max_pixels: int = Field(40_000_000, ge=65_536, validation_alias="PROBLEM_PICTURE_MAX_PIXELS")
    picture_max_side_px: int = Field(2000, ge=256, validation_alias="PROBLEM_PICTURE_MAX_SIDE_PX")


class AccountDeletionSettings(BaseSettings):
    """"Delete account" (plan 32): a request, a grace period, then a resumable purge.

    The purge removes everything one user holds across chat_db, agent_runtime and
    the volume — up to tens of GB for one account — on a box every other stack
    shares, so it runs in the background in small, separately committed batches.
    These numbers bound one batch; none of them bounds the account's size.
    """
    model_config = _BASE_MODEL_CONFIG

    # Kill switch, on by default: false stops new requests and pauses the purger.
    enabled: bool = Field(True, validation_alias="ACCOUNT_DELETION_ENABLED")
    # Days between the request and the purge; signing in during them can cancel.
    grace_days: int = Field(14, validation_alias="ACCOUNT_DELETION_GRACE_DAYS")
    # A request needs a Microsoft sign-in at most this old (the session's `lat`).
    reauth_max_age_seconds: int = Field(600, validation_alias="ACCOUNT_DELETION_REAUTH_MAX_AGE_SECONDS")
    # How often the purger looks for a deletion whose grace period is over.
    purge_interval_seconds: int = Field(300, validation_alias="ACCOUNT_PURGE_INTERVAL_SECONDS")
    # Conversations taken per purge round; each is emptied, then deleted.
    conversation_batch: int = Field(25, validation_alias="ACCOUNT_PURGE_CONVERSATION_BATCH")
    # Messages deleted per transaction inside one conversation.
    message_batch: int = Field(1000, validation_alias="ACCOUNT_PURGE_MESSAGE_BATCH")
    # Attachment blobs deleted per transaction — at most this many, and at most
    # `blob_batch_bytes` of them (always at least one). Deleting a blob writes
    # roughly its own size to the WAL (full-page images after each checkpoint),
    # so bytes, not rows, are what make a delete transaction long: 20 × 25 MiB
    # measured 15 s each in the 50 GB load test.
    blob_batch: int = Field(20, validation_alias="ACCOUNT_PURGE_BLOB_BATCH")
    blob_batch_bytes: int = Field(64 * 1024 * 1024, validation_alias="ACCOUNT_PURGE_BLOB_BATCH_BYTES")
    # Ceiling on how fast the purge deletes attachment bytes — and so on the WAL
    # it writes. The disk on Dennis is shared by every stack, and the purge is a
    # background job with no deadline: a 50 GB account takes ~27 min at 32 MiB/s.
    max_bytes_per_second: int = Field(32 * 1024 * 1024, validation_alias="ACCOUNT_PURGE_MAX_BYTES_PER_SECOND")
    # Checkpoint thread ids sent to the agents service per call.
    thread_batch: int = Field(200, validation_alias="ACCOUNT_PURGE_THREAD_BATCH")
    # Ceiling for the retry backoff after a failed purge step.
    retry_max_seconds: int = Field(3600, validation_alias="ACCOUNT_PURGE_RETRY_MAX_SECONDS")

    @field_validator("grace_days", mode="after")
    @classmethod
    def _bound_grace(cls, v: int) -> int:
        # The grace period is the safety net (plan 32, decision 5): never zero.
        if v < 1 or v > 30:
            raise ValueError("ACCOUNT_DELETION_GRACE_DAYS must be between 1 and 30.")
        return v

    @field_validator("reauth_max_age_seconds", mode="after")
    @classmethod
    def _bound_reauth(cls, v: int) -> int:
        if v < 60 or v > 3600:
            raise ValueError("ACCOUNT_DELETION_REAUTH_MAX_AGE_SECONDS must be between 60 and 3600.")
        return v

    @field_validator("purge_interval_seconds", "retry_max_seconds", mode="after")
    @classmethod
    def _bound_interval(cls, v: int) -> int:
        if v < 10 or v > 86400:
            raise ValueError("Account purge intervals must be between 10 seconds and one day.")
        return v

    @field_validator("blob_batch_bytes", "max_bytes_per_second", mode="after")
    @classmethod
    def _bound_bytes(cls, v: int) -> int:
        if v < 1024 * 1024 or v > 1024 * 1024 * 1024:
            raise ValueError("Account purge byte limits must be between 1 MiB and 1 GiB.")
        return v

    @field_validator("conversation_batch", "message_batch", "blob_batch", "thread_batch", mode="after")
    @classmethod
    def _bound_batch(cls, v: int) -> int:
        if v < 1 or v > 5000:
            raise ValueError("Account purge batch sizes must be between 1 and 5000.")
        return v


class UserSecretsSettings(BaseSettings):
    """The per-user secrets store (plan 46 Part A): MCP credentials, provider keys.

    Every value is sealed under its own data key, generated and wrapped by the
    OCI KMS HSM key ``DenisUserSecretsKey`` (``core.vendors.keys``); the bridge
    never holds a key for them. Only ``engine.account.user_secrets`` reads these
    settings (a test pins that).

    ``kms_key_id`` is optional on purpose: without it the bridge still boots
    (sign-in is unaffected) and every secret write or open fails closed with
    ``secrets_unavailable``.

    ``kms_key_version`` is the label stored with each wrapped data key. OCI's
    GenerateDataEncryptionKey does not report which key version wrapped the key,
    so the operator names it: after rotating ``DenisUserSecretsKey`` in OCI, set
    this to the new key version's OCID and deploy; the re-wrap loop then moves
    every row still carrying the old label onto the new version. Rotate first,
    relabel second — the other order would mark rows as re-wrapped under a
    version that does not exist yet.
    """
    model_config = _BASE_MODEL_CONFIG

    # Unset under KMS_BACKEND=file = the one dev key (keys_config.key_id).
    kms_key_id: str = Field(
        default_factory=lambda: keys_config.key_id("USER_SECRETS_KMS_KEY_ID"),
        validation_alias="USER_SECRETS_KMS_KEY_ID",
    )
    kms_key_version: str = Field("1", min_length=1, max_length=255, validation_alias="USER_SECRETS_KMS_KEY_VERSION")
    # Opens allowed per minute (plan 46 §4.2, layer 5). Past any of them the
    # open fails with `secrets_rate_limited` and `secrets_open_anomaly` is logged.
    open_limit_per_purpose: int = Field(60, ge=1, validation_alias="USER_SECRETS_OPEN_LIMIT_PER_PURPOSE")
    open_limit_per_user: int = Field(300, ge=1, validation_alias="USER_SECRETS_OPEN_LIMIT_PER_USER")
    open_limit_global: int = Field(1000, ge=1, validation_alias="USER_SECRETS_OPEN_LIMIT_GLOBAL")
    # More distinct users than this opening secrets in one minute is unusual
    # for this platform's size, so it is logged (and alerted) as an anomaly.
    anomaly_distinct_users: int = Field(20, ge=1, validation_alias="USER_SECRETS_ANOMALY_DISTINCT_USERS")
    # How long a fresh Microsoft sign-in lets a session manage its secrets.
    step_up_window_seconds: int = Field(600, ge=60, le=3600, validation_alias="USER_SECRETS_STEP_UP_WINDOW_SECONDS")
    # Fresh sign-ins for secrets one user may start per hour (§6).
    step_up_starts_per_hour: int = Field(10, ge=1, validation_alias="USER_SECRETS_STEP_UP_STARTS_PER_HOUR")
    # Rows per re-wrap transaction after a key rotation.
    rewrap_batch: int = Field(500, ge=1, le=5000, validation_alias="USER_SECRETS_REWRAP_BATCH")
    # Daily use counts are kept this long ("14 uses today", the audit view).
    usage_retention_days: int = Field(90, ge=1, le=3650, validation_alias="USER_SECRETS_USAGE_RETENTION_DAYS")


class McpSettings(BaseSettings):
    """Per-user MCP servers (plan 46 Part D): the registry, test connection and OAuth.

    ``gateway_url`` is the ``mcp_gateway`` egress proxy (Smokescreen,
    ``http://mcp_gateway:4750``). Every connection the bridge makes to an
    address a user gave — the connection test, OAuth discovery, the token,
    refresh and revocation calls — goes through it and nowhere else
    (``core.security.mcp_egress``). Empty means MCP is off here: no remote MCP
    call is made at all, and the routes that need one answer with a clear error.

    ``oauth_redirect_uri`` is the callback every MCP authorization server sends
    the browser back to. Left empty it is derived from the sign-in callback
    (``ENTRA_REDIRECT_URI`` or ``OIDC_REDIRECT_URI``; same public origin and API prefix: ``…/api/v1/plugins/oauth/callback``),
    so Dennis and local need no extra line.

    ``oauth_clients`` holds pre-registered OAuth clients per catalogue entry
    (``{"<catalogue_id>": {"client_id": "…", "client_secret": "…"}}``), for
    the providers that offer neither a Client ID Metadata Document nor Dynamic
    Client Registration (Google, GitHub, Microsoft). File-backed like other secrets
    (``MCP_OAUTH_CLIENTS_FILE``).
    """
    model_config = _BASE_MODEL_CONFIG

    gateway_url: str = Field("", validation_alias="MCP_GATEWAY_URL")
    # The whole connection test (both transports) must finish within this.
    probe_timeout_seconds: float = Field(10.0, gt=0, le=60, validation_alias="MCP_PROBE_TIMEOUT_SECONDS")
    # One HTTP call of the OAuth client (discovery, token, revoke).
    oauth_http_timeout_seconds: float = Field(10.0, gt=0, le=60, validation_alias="MCP_OAUTH_HTTP_TIMEOUT_SECONDS")
    max_servers_per_user: int = Field(20, ge=1, le=100, validation_alias="MCP_MAX_SERVERS_PER_USER")
    max_tools_per_server: int = Field(100, ge=1, le=1000, validation_alias="MCP_MAX_TOOLS_PER_SERVER")
    oauth_redirect_uri: str = Field("", validation_alias="MCP_OAUTH_REDIRECT_URI")
    oauth_client_name: str = Field("magenticX", min_length=1, max_length=80, validation_alias="MCP_OAUTH_CLIENT_NAME")
    oauth_clients: dict[str, dict[str, str]] = Field(
        default_factory=dict, validate_default=True, validation_alias="MCP_OAUTH_CLIENTS"
    )
    # A started OAuth connection must come back within this.
    oauth_state_ttl_seconds: int = Field(600, ge=60, le=3600, validation_alias="MCP_OAUTH_STATE_TTL_SECONDS")
    # An access token with less than this left is refreshed before a run uses it.
    oauth_refresh_leeway_seconds: int = Field(300, ge=30, le=3600, validation_alias="MCP_OAUTH_REFRESH_LEEWAY_SECONDS")
    # The background sweep: token refreshes, and the daily tool re-list.
    sweep_interval_seconds: int = Field(300, ge=30, le=86400, validation_alias="MCP_SWEEP_INTERVAL_SECONDS")
    sweep_batch_size: int = Field(50, ge=1, le=1000, validation_alias="MCP_SWEEP_BATCH_SIZE")
    tools_recheck_hours: int = Field(24, ge=1, le=720, validation_alias="MCP_TOOLS_RECHECK_HOURS")
    # A background task's mirror row is written from a Redis stream, so it may
    # lag the task's first credentials request by a moment; wait this long.
    credentials_task_wait_seconds: float = Field(3.0, ge=0, le=30, validation_alias="MCP_CREDENTIALS_TASK_WAIT_SECONDS")

    @field_validator("oauth_clients", mode="before")
    @classmethod
    def _load_oauth_clients(cls, value: object) -> object:
        """``MCP_OAUTH_CLIENTS`` (or its ``_FILE``) as a JSON object; empty when unset."""
        # An empty object is only the field's default: the file still has to be looked at.
        if isinstance(value, dict) and value:
            return value
        raw = value if isinstance(value, str) and value.strip() else _resolve_file_backed_secret("MCP_OAUTH_CLIENTS")
        if not raw:
            return {}
        try:
            parsed = json.loads(raw)
        except ValueError as exc:
            raise ValueError("MCP_OAUTH_CLIENTS must be a JSON object.") from exc
        if not isinstance(parsed, dict):
            raise ValueError("MCP_OAUTH_CLIENTS must be a JSON object.")
        return parsed

    @property
    def enabled(self) -> bool:
        """Whether remote MCP calls may be made at all (a proxy is configured)."""
        return bool(self.gateway_url.strip())


#: An admin endpoint's id (``LLM_ENDPOINTS``); offered as provider ``endpoint:<id>``.
_ENDPOINT_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,39}")

class ProviderSettings(BaseSettings):
    """Model providers per user (plan 47): which ones are offered, and how they are checked.

    The four built-in providers (OpenAI, Anthropic, Google, xAI) are always
    offered. ``endpoints`` adds the admin-defined OpenAI-compatible endpoints
    (``LLM_ENDPOINTS``, the same JSON the agents service reads): the bridge
    keeps only each entry's ``id``, display name and whether a per-user key is
    needed — never its base URL, which only the agents service holds and uses,
    so no user can make anything connect to a host of their choosing. An
    endpoint id is offered as provider ``endpoint:<id>``; ids starting with
    ``custom-`` are refused, since ``endpoint:custom-…`` names the servers users
    add themselves (``custom_servers_max`` each, plan 47 §3.12).

    ``validate_timeout_seconds`` bounds the whole test call through the agents
    service (which gives the provider 10 s). The daily check re-tests every
    active provider whose last check is older than ``check_interval_hours``,
    ``check_batch_size`` rows a pass. ``catalog_cache_seconds`` is how long the
    agents service's model catalogue (refreshed there once a day) is kept here
    before it is asked again.
    """
    model_config = _BASE_MODEL_CONFIG

    endpoints: Annotated[list[dict[str, Any]], NoDecode] = Field(
        default_factory=list, validate_default=True, validation_alias="LLM_ENDPOINTS"
    )
    validate_timeout_seconds: float = Field(15.0, gt=0, le=60, validation_alias="PROVIDER_VALIDATE_TIMEOUT_SECONDS")
    check_interval_hours: int = Field(24, ge=1, le=168, validation_alias="PROVIDER_CHECK_INTERVAL_HOURS")
    check_loop_seconds: int = Field(3600, ge=60, le=86400, validation_alias="PROVIDER_CHECK_LOOP_SECONDS")
    check_batch_size: int = Field(50, ge=1, le=1000, validation_alias="PROVIDER_CHECK_BATCH_SIZE")
    catalog_cache_seconds: int = Field(60, ge=0, le=3600, validation_alias="MODEL_CATALOG_CACHE_SECONDS")
    # Custom model servers a user may add in Settings (plan 47 §3.12).
    custom_servers_max: int = Field(10, ge=0, le=50, validation_alias="CUSTOM_MODEL_SERVERS_MAX")
    # Private and local hosts (a laptop's own vLLM, the LAN) may be saved as
    # custom servers. Whether one is reached is the egress proxy's call: the
    # local stack's config allows private ranges, Dennis' strict one refuses
    # them (and loopback / metadata everywhere), so this check only shapes the URL.
    custom_servers_allow_private: bool = Field(True, validation_alias="CUSTOM_SERVERS_ALLOW_PRIVATE")

    @field_validator("endpoints", mode="before")
    @classmethod
    def _load_endpoints(cls, value: object) -> object:
        """``LLM_ENDPOINTS`` as a JSON list (or an object keyed by id); empty when unset.

        Each entry keeps ``id`` (``[A-Za-z0-9][A-Za-z0-9_.-]{0,39}``), ``name``
        (``display_name`` / ``label`` read too, else the id) and ``needs_key``
        (``requires_key`` / ``key_required`` read too, default true). Every
        other field — the base URL, the models — is the agents service's and
        is dropped here.
        """
        if value is None or (isinstance(value, str) and not value.strip()):
            return []
        parsed = value
        if isinstance(value, str):
            try:
                parsed = json.loads(value)
            except ValueError as exc:
                raise ValueError("LLM_ENDPOINTS must be a JSON list of endpoints.") from exc
        if isinstance(parsed, dict):
            parsed = [{"id": key, **(item if isinstance(item, dict) else {})} for key, item in parsed.items()]
        if not isinstance(parsed, list):
            raise ValueError("LLM_ENDPOINTS must be a JSON list of endpoints.")
        endpoints: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in parsed:
            if not isinstance(item, dict):
                raise ValueError("Each LLM_ENDPOINTS entry must be an object.")
            endpoint_id = str(item.get("id") or "").strip()
            if not _ENDPOINT_ID_RE.fullmatch(endpoint_id) or endpoint_id in seen:
                raise ValueError(f"LLM_ENDPOINTS has an invalid or repeated id: {endpoint_id!r}.")
            if endpoint_id.lower().startswith("custom-"):
                # ``endpoint:custom-…`` is the users' own servers (plan 47 §3.12).
                raise ValueError(f"LLM_ENDPOINTS ids may not start with 'custom-': {endpoint_id!r}.")
            seen.add(endpoint_id)
            name = next((str(item[k]).strip() for k in ("name", "display_name", "label")
                         if isinstance(item.get(k), str) and item[k].strip()), endpoint_id)
            needs_key = next((bool(item[k]) for k in ("needs_key", "requires_key", "key_required")
                              if k in item), True)
            endpoints.append({"id": endpoint_id, "name": name[:80], "needs_key": needs_key})
        return endpoints


class ConversationSettings(BaseSettings):
    """Limits on how a user organises their conversation list.

    ``max_pinned`` caps the sidebar's Pinned section. The UI loads every pin in
    a single page (the pagination ceiling is 100), so the cap is what keeps
    that request bounded — and a pinned list longer than a screen stops being
    a shortcut anyway. ``max_groups`` caps the groups a user makes there: the
    list of them is read and sent whole.
    """
    model_config = _BASE_MODEL_CONFIG

    max_pinned: int = Field(30, ge=1, le=100, validation_alias="MAX_PINNED_CONVERSATIONS")
    max_groups: int = Field(50, ge=1, le=200, validation_alias="MAX_CONVERSATION_GROUPS")


class AgentTrialSettings(BaseSettings):
    """The agent builder's "Try it" chat (plan 40).

    ``draft_ttl_seconds`` bounds the Redis copy of the draft a trial run reads
    (``trial:draft:{run_id}``) — the run reads it once at start, so this only
    has to outlast the gap between the start request and the task starting.
    ``conversation_ttl_hours`` is how long after it was started a trial
    conversation the builder never Reset is kept before the sweeper deletes
    it, checked every ``sweep_interval_seconds``.
    """
    model_config = _BASE_MODEL_CONFIG

    draft_ttl_seconds: int = Field(7200, ge=60, le=86400, validation_alias="AGENT_TRIAL_DRAFT_TTL_SECONDS")
    conversation_ttl_hours: int = Field(24, ge=1, le=720, validation_alias="AGENT_TRIAL_CONVERSATION_TTL_HOURS")
    sweep_interval_seconds: int = Field(3600, ge=30, le=86400, validation_alias="AGENT_TRIAL_SWEEP_INTERVAL_SECONDS")
    # Trials deleted per sweep transaction; the rest wait for the next pass.
    sweep_batch_size: int = Field(50, ge=1, le=1000, validation_alias="AGENT_TRIAL_SWEEP_BATCH_SIZE")


class WorkflowSettings(BaseSettings):
    """Workflow runs (plan 38, step 1): the bridge side of running a workflow.

    The agents service owns definitions and executes them; the bridge starts a
    run in the background, persists every AG-UI event it emits and fans them
    out live. These numbers bound what one user can make the bridge hold.
    """
    model_config = _BASE_MODEL_CONFIG

    # A run paused on an approval node (`waiting`) holds nothing but a row, so
    # it may wait long — but not forever: past this it is failed as expired and
    # its workflow is free to run again.
    approval_ttl_hours: int = Field(24, ge=1, le=720, validation_alias="WORKFLOW_APPROVAL_TTL_HOURS")
    # A streaming leg that has persisted nothing for this long is presumed dead
    # (agents service hung, bridge replica gone) and failed by the watchdog.
    # Above the agents read timeout, so a live-but-quiet node is not reaped.
    stream_idle_timeout_seconds: int = Field(
        900, ge=60, le=86400, validation_alias="WORKFLOW_RUN_STREAM_IDLE_TIMEOUT_SECONDS"
    )
    # Wall-clock ceiling on one streaming leg (start, or one resume): a runaway
    # loop node cannot hold a run slot and an agents connection indefinitely.
    stream_max_seconds: int = Field(3600, ge=60, le=86400, validation_alias="WORKFLOW_RUN_STREAM_MAX_SECONDS")
    # How often the watchdog looks for stalled and expired runs.
    watchdog_interval_seconds: int = Field(60, ge=5, le=3600, validation_alias="WORKFLOW_RUN_WATCHDOG_INTERVAL_SECONDS")
    # Runs kept per workflow; the oldest finished ones are pruned on each start.
    max_runs_per_workflow: int = Field(200, ge=1, le=10000, validation_alias="WORKFLOW_MAX_RUNS_PER_WORKFLOW")
    # Runs a user may have queued or streaming at once, across all workflows
    # (waiting runs hold no connection and are not counted).
    max_active_runs_per_user: int = Field(5, ge=1, le=100, validation_alias="WORKFLOW_MAX_ACTIVE_RUNS_PER_USER")
    # Events persisted per run. Past it only run-level events (RUN_*, the
    # approval interrupt) are still kept, after one truncation marker.
    max_events_per_run: int = Field(20000, ge=100, le=1_000_000, validation_alias="WORKFLOW_RUN_MAX_EVENTS")
    # One event's serialised size; a larger one is stored as a marker plus a
    # preview of this many bytes.
    max_event_bytes: int = Field(64 * 1024, ge=1024, le=4 * 1024 * 1024, validation_alias="WORKFLOW_RUN_MAX_EVENT_BYTES")
    # A run's `inputs`, serialised.
    max_input_bytes: int = Field(64 * 1024, ge=256, le=4 * 1024 * 1024, validation_alias="WORKFLOW_RUN_MAX_INPUT_BYTES")
    # A workflow spec as forwarded to the agents service (create/update/validate).
    max_spec_bytes: int = Field(512 * 1024, ge=1024, le=8 * 1024 * 1024, validation_alias="WORKFLOW_MAX_SPEC_BYTES")
    # Events written per transaction, and the longest an event waits in the
    # buffer before it is persisted and published to live viewers.
    persist_batch_size: int = Field(50, ge=1, le=1000, validation_alias="WORKFLOW_RUN_PERSIST_BATCH")
    persist_interval_ms: int = Field(250, ge=10, le=10000, validation_alias="WORKFLOW_RUN_PERSIST_INTERVAL_MS")
    # Runs per page of the run list.
    runs_page_size: int = Field(20, ge=1, le=100, validation_alias="WORKFLOW_RUNS_PAGE_SIZE")
    # Keep-alive comment on an idle live event stream, so proxies do not cut it.
    stream_heartbeat_seconds: int = Field(15, ge=1, le=120, validation_alias="WORKFLOW_RUN_STREAM_HEARTBEAT_SECONDS")
    # Plan 50 R9: workflows one source workflow may start when it finishes
    # (``trigger.workflow``), refused at Publish past it.
    trigger_max_dependents: int = Field(5, ge=1, le=50, validation_alias="WORKFLOW_TRIGGER_MAX_DEPENDENTS")
    # Defense in depth behind Publish's cycle check: a fire whose chain of
    # source runs is this long, or already holds the dependent, is refused.
    trigger_max_chain: int = Field(10, ge=1, le=100, validation_alias="WORKFLOW_TRIGGER_MAX_CHAIN")


class ShareSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    default_ttl_days: int = Field(30, validation_alias="SHARE_DEFAULT_TTL_DAYS")
    max_ttl_days: int = Field(365, validation_alias="SHARE_MAX_TTL_DAYS")


class FaviconSettings(BaseSettings):
    """Site icons for the source chips (plan 42), fetched by the bridge from one
    fixed icon service — never from the sites themselves (no SSRF surface) and
    never by the browser (no third party learns what the user researched)."""
    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="FAVICONS_ENABLED")
    # Comma-separated, tried in order; ``{host}`` is the validated hostname.
    # Fixed https services only: the bridge never connects to an address taken
    # from a search result. DuckDuckGo first; Google covers the hosts it lacks.
    service_urls: str = Field(
        "https://icons.duckduckgo.com/ip3/{host}.ico,https://www.google.com/s2/favicons?domain={host}&sz=64",
        validation_alias="FAVICON_SERVICE_URLS",
    )
    timeout_seconds: float = Field(4.0, validation_alias="FAVICON_TIMEOUT_SECONDS")
    max_bytes: int = Field(32 * 1024, validation_alias="FAVICON_MAX_BYTES")
    cache_ttl_seconds: int = Field(7 * 86400, validation_alias="FAVICON_CACHE_TTL_SECONDS")
    # A host with no icon is remembered too, so it is not asked for again soon.
    miss_ttl_seconds: int = Field(86400, validation_alias="FAVICON_MISS_TTL_SECONDS")
    # The in-process LRU in front of Redis (hits and misses, same TTLs), bounded
    # by host count and by the icons' total bytes. 0 hosts turns it off.
    memory_max_hosts: int = Field(512, validation_alias="FAVICON_MEMORY_MAX_HOSTS")
    memory_max_bytes: int = Field(4 * 1024 * 1024, validation_alias="FAVICON_MEMORY_MAX_BYTES")
    # The shared connection pool to the icon services.
    max_connections: int = Field(20, validation_alias="FAVICON_MAX_CONNECTIONS")


class RemoteImageSettings(BaseSettings):
    """Images from other sites shown in the chat (an answer's ``![…](https://…)``),
    fetched by the bridge through the ``mcp_gateway`` egress proxy, never by the
    browser (``engine.conversations.remote_images``)."""
    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="REMOTE_IMAGES_ENABLED")
    timeout_seconds: float = Field(8.0, validation_alias="REMOTE_IMAGE_TIMEOUT_SECONDS")
    # Sites refuse an anonymous client (Wikimedia answers 403 without one). It
    # names the platform only — never the user, the conversation or the page.
    user_agent: str = Field(
        "mAgenticX-ImageFetcher/1.0 (+https://magenticx.com)", validation_alias="REMOTE_IMAGE_USER_AGENT"
    )
    # Largest image passed on; past it the chat keeps the link chip.
    max_bytes: int = Field(5 * 1024 * 1024, validation_alias="REMOTE_IMAGE_MAX_BYTES")
    # Images up to this size are cached in Redis; larger ones are fetched again.
    cache_max_bytes: int = Field(1536 * 1024, validation_alias="REMOTE_IMAGE_CACHE_MAX_BYTES")
    cache_ttl_seconds: int = Field(86400, validation_alias="REMOTE_IMAGE_CACHE_TTL_SECONDS")
    miss_ttl_seconds: int = Field(3600, validation_alias="REMOTE_IMAGE_MISS_TTL_SECONDS")
    # Most images saved on one answer (origin "remote_image"): every saved copy
    # rides inline in the conversation's messages, so an answer that names
    # hundreds of pictures cannot grow its conversation without bound.
    per_message_max: int = Field(20, ge=1, validation_alias="REMOTE_IMAGE_PER_MESSAGE_MAX")


class GenerationSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    title_max_len: int = Field(120, validation_alias="GENERATION_TITLE_MAX_LEN")
    title_min_candidates: int = Field(3, validation_alias="GENERATION_TITLE_MIN_CANDIDATES")
    suggestion_max_len: int = Field(160, validation_alias="GENERATION_SUGGESTION_MAX_LEN")
    suggestion_min_candidates: int = Field(6, validation_alias="GENERATION_SUGGESTION_MIN_CANDIDATES")
    suggestion_count: int = Field(10, validation_alias="GENERATION_SUGGESTION_COUNT")
    suggestion_recent_context_count: int = Field(8, validation_alias="GENERATION_SUGGESTION_RECENT_CONTEXT_COUNT")
    # ``/rename`` with no text titles the branch on screen from a bounded
    # excerpt: its first user message plus the last few messages, each capped,
    # the whole capped (engine/conversations/titles.py::branch_excerpt).
    title_branch_tail_messages: int = Field(6, ge=1, le=40, validation_alias="GENERATION_TITLE_BRANCH_TAIL_MESSAGES")
    title_branch_message_max_chars: int = Field(
        1500, ge=100, le=20_000, validation_alias="GENERATION_TITLE_BRANCH_MESSAGE_MAX_CHARS"
    )
    title_branch_max_chars: int = Field(8000, ge=500, le=64_000, validation_alias="GENERATION_TITLE_BRANCH_MAX_CHARS")


class EmbeddingsSettings(BaseSettings):
    """Per-conversation message-embedding pipeline (pgvector).

    Embeddings are generated by the agents service on each message owner's own
    embedding model and key (plan 47 phase 4: the bridge chooses the model when
    OpenAI or Google turns on; it opens the key per call) and stored locally. A
    background sweeper fills them in off the request path and also backfills
    history, so nothing here touches the inference flow. Vectors of any length
    are stored; the dimension is the chosen model's.
    """
    model_config = _BASE_MODEL_CONFIG

    enabled: bool = Field(True, validation_alias="EMBEDDINGS_ENABLED")
    # Path on the agents service that returns one vector per input text.
    embed_path: str = Field("/embed", validation_alias="EMBEDDINGS_EMBED_PATH")
    # Longest content slice (chars) embedded per message — caps cost/latency on
    # very long messages; the head reliably carries the topic.
    max_chars_per_message: int = Field(8000, validation_alias="EMBEDDINGS_MAX_CHARS_PER_MESSAGE")
    # Sweeper: how many of one owner's unembedded messages to claim + embed per pass.
    sweeper_batch_size: int = Field(64, validation_alias="EMBEDDINGS_SWEEPER_BATCH_SIZE")
    # Pause between passes — short when a pass found work, longer when idle.
    sweeper_active_seconds: float = Field(0.75, validation_alias="EMBEDDINGS_SWEEPER_ACTIVE_SECONDS")
    sweeper_idle_seconds: float = Field(8.0, validation_alias="EMBEDDINGS_SWEEPER_IDLE_SECONDS")
    # Per-message content cap returned to the agent's memory-search tool (chars).
    tool_message_max_chars: int = Field(800, validation_alias="EMBEDDINGS_TOOL_MESSAGE_MAX_CHARS")
    # Max messages the agent's memory-search tool may request in one call.
    tool_max_limit: int = Field(20, validation_alias="EMBEDDINGS_TOOL_MAX_LIMIT")


class HttpTimeoutSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    agents_connect_seconds: float = Field(10.0, validation_alias="HTTP_AGENTS_CONNECT_SECONDS")
    agents_read_seconds: float = Field(30.0, validation_alias="HTTP_AGENTS_READ_SECONDS")
    agents_write_seconds: float = Field(30.0, validation_alias="HTTP_AGENTS_WRITE_SECONDS")
    agents_pool_seconds: float = Field(10.0, validation_alias="HTTP_AGENTS_POOL_SECONDS")

    generation_connect_seconds: float = Field(10.0, validation_alias="HTTP_GENERATION_CONNECT_SECONDS")
    generation_read_seconds: float = Field(120.0, validation_alias="HTTP_GENERATION_READ_SECONDS")
    generation_write_seconds: float = Field(120.0, validation_alias="HTTP_GENERATION_WRITE_SECONDS")
    generation_pool_seconds: float = Field(10.0, validation_alias="HTTP_GENERATION_POOL_SECONDS")

    skills_connect_seconds: float = Field(10.0, validation_alias="HTTP_SKILLS_CONNECT_SECONDS")
    skills_read_seconds: float = Field(15.0, validation_alias="HTTP_SKILLS_READ_SECONDS")
    skills_write_seconds: float = Field(10.0, validation_alias="HTTP_SKILLS_WRITE_SECONDS")
    skills_pool_seconds: float = Field(10.0, validation_alias="HTTP_SKILLS_POOL_SECONDS")
    # Adding a remote skill may download and verify up to 128 files upstream
    # before it answers (plan 30) — the agents service caps that at 60 s, so
    # this read timeout sits just above it rather than at the 15 s default.
    skills_remote_add_read_seconds: float = Field(75.0, validation_alias="HTTP_SKILLS_REMOTE_ADD_READ_SECONDS")

    inference_connect_seconds: float = Field(30.0, validation_alias="HTTP_INFERENCE_CONNECT_SECONDS")
    inference_read_seconds: float = Field(180.0, validation_alias="HTTP_INFERENCE_READ_SECONDS")
    inference_write_seconds: float = Field(180.0, validation_alias="HTTP_INFERENCE_WRITE_SECONDS")
    inference_pool_seconds: float = Field(30.0, validation_alias="HTTP_INFERENCE_POOL_SECONDS")
    # A manual compaction (plan 34) is one summary call over most of the
    # conversation, made while the user waits — bounded below nginx's 300 s on
    # /api/ so the browser always gets the bridge's own answer.
    compaction_read_seconds: float = Field(240.0, validation_alias="HTTP_COMPACTION_READ_SECONDS")
    # A document export or an Office PDF preview (plan 44, Phase 4.5): the
    # agents service runs it in the sandbox box with a 60 s wall clock and a
    # 75 s read timeout of its own, so the bridge waits just past that.
    conversion_read_seconds: float = Field(90.0, validation_alias="HTTP_CONVERSION_READ_SECONDS")

    embeddings_connect_seconds: float = Field(10.0, validation_alias="HTTP_EMBEDDINGS_CONNECT_SECONDS")
    embeddings_read_seconds: float = Field(60.0, validation_alias="HTTP_EMBEDDINGS_READ_SECONDS")
    embeddings_write_seconds: float = Field(30.0, validation_alias="HTTP_EMBEDDINGS_WRITE_SECONDS")
    embeddings_pool_seconds: float = Field(10.0, validation_alias="HTTP_EMBEDDINGS_POOL_SECONDS")

    @property
    def agents_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.agents_connect_seconds,
            read=self.agents_read_seconds,
            write=self.agents_write_seconds,
            pool=self.agents_pool_seconds,
        )

    @property
    def generation_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.generation_connect_seconds,
            read=self.generation_read_seconds,
            write=self.generation_write_seconds,
            pool=self.generation_pool_seconds,
        )

    @property
    def skills_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.skills_connect_seconds,
            read=self.skills_read_seconds,
            write=self.skills_write_seconds,
            pool=self.skills_pool_seconds,
        )

    @property
    def skills_remote_add_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.skills_connect_seconds,
            read=self.skills_remote_add_read_seconds,
            write=self.skills_write_seconds,
            pool=self.skills_pool_seconds,
        )

    @property
    def inference_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.inference_connect_seconds,
            read=self.inference_read_seconds,
            write=self.inference_write_seconds,
            pool=self.inference_pool_seconds,
        )

    @property
    def compaction_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.inference_connect_seconds,
            read=self.compaction_read_seconds,
            write=self.inference_write_seconds,
            pool=self.inference_pool_seconds,
        )

    @property
    def conversion_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.agents_connect_seconds,
            read=self.conversion_read_seconds,
            write=self.agents_write_seconds,
            pool=self.agents_pool_seconds,
        )

    @property
    def embeddings_timeout(self) -> httpx.Timeout:
        return httpx.Timeout(
            connect=self.embeddings_connect_seconds,
            read=self.embeddings_read_seconds,
            write=self.embeddings_write_seconds,
            pool=self.embeddings_pool_seconds,
        )


class VoiceSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    default_realtime_voice: str = Field("alloy", validation_alias="REALTIME_DEFAULT_VOICE")
    # Must stay in sync with REALTIME_VOICES in the frontend
    # (agentic_ui/src/shared/lib/consts/voice.ts) — this list also gates the
    # read-aloud voice, so a value the picker cannot display is a value the user
    # can never see or correct.
    #
    # `nova` was previously here: a leftover from when read-aloud had its own TTS
    # catalog. It is a classic TTS voice, not an OpenAI *realtime* voice, and the
    # frontend never offered it — so a `nova` written straight to the DB passed
    # validation here and then silently displayed as the first voice in the
    # picker instead.
    supported_realtime_voices: frozenset[str] = Field(
        default=frozenset(
            {"alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"}
        ),
        validation_alias="REALTIME_SUPPORTED_VOICES",
    )

    @field_validator("default_realtime_voice", mode="after")
    @classmethod
    def _normalize_voice(cls, v: str) -> str:
        normalized = v.strip().lower()
        return normalized or "alloy"

    @field_validator("supported_realtime_voices", mode="before")
    @classmethod
    def _parse_voices(cls, v: object) -> object:
        if isinstance(v, frozenset):
            return v
        items = _split_csv(v)
        return frozenset(items) if items else v

    # The languages a voice session falls back on when neither the conversation
    # nor the browser names one (comma-separated ISO 639-1 codes). Voice mode
    # has no language picker: the session is told the one or two languages the
    # user is likely to speak, inferred per session
    # (engine/inference/voice_languages.py); a code it does not know is ignored.
    default_voice_languages: str = Field("en", validation_alias="VOICE_MODE_DEFAULT_LANGUAGES")
    # The longest piece of an answer voice mode speaks in one call: the browser
    # sends the answer a sentence or a few at a time, as it streams.
    speak_max_chars: int = Field(600, ge=50, le=4000, validation_alias="VOICE_SPEAK_MAX_CHARS")


class ProxySettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    header_name: str = Field("X-Internal-Proxy-Secret", validation_alias="TRUSTED_PROXY_HEADER_NAME")
    # What the UI's nginx sends on every browser request: "this came through the
    # edge proxy", so the forwarded client IP can be trusted. Never a service
    # credential: nginx and the UI container hold it.
    secret: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # The credential between services (dialogue_bridge, agents, the
    # sandbox runner), in the same header. The UI never holds it, so a browser
    # request can never pass as a service, and a compromised UI container
    # cannot call the agents or /v1/internal/*.
    internal_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("secret", mode="before")
    @classmethod
    def _load_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        resolved = _resolve_file_backed_secret("TRUSTED_PROXY_SECRET")
        return resolved if resolved else ""

    @field_validator("internal_secret", mode="before")
    @classmethod
    def _load_internal_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        resolved = _resolve_file_backed_secret("INTERNAL_SERVICE_SECRET")
        return resolved if resolved else ""


class RedisSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    url: str = Field("redis://redis:6379/0", validation_alias="REDIS_URL")
    password: SecretStr = Field(default_factory=lambda: SecretStr(""))
    stream_maxlen: int = Field(20000, validation_alias="REDIS_STREAM_MAXLEN")
    # Bytes one run's stream may hold (the entry count above does not bound size:
    # one entry can carry a whole tool result). The largest real runs are far
    # below it; past it the oldest entries go first.
    stream_max_bytes: int = Field(8 * 1024 * 1024, ge=64 * 1024, validation_alias="REDIS_STREAM_MAX_BYTES")
    terminal_ttl_seconds: int = Field(3600, validation_alias="REDIS_STREAM_TERMINAL_TTL_SECONDS")
    read_block_ms: int = Field(30000, validation_alias="REDIS_STREAM_READ_BLOCK_MS")

    @field_validator("password", mode="before")
    @classmethod
    def _load_password(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        resolved = _resolve_file_backed_secret("REDIS_PASSWORD")
        return resolved if resolved else ""


class RateLimitSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # Per resolved client IP, per window, on GET /oidc/login — starting a
    # Microsoft sign-in. Raised from 4 because one sign-in is not one start:
    # "add another account" starts a second, and behind a NAT or corporate proxy
    # several people share the same resolved IP — 4/min locked out legitimate
    # users. Password brute force is no longer ours to throttle (Entra owns the
    # credential); this bounds redirect-flow abuse and Redis flow-state churn.
    auth_max_attempts: int = Field(15, validation_alias="AUTH_RATE_LIMIT_MAX_ATTEMPTS")
    auth_window_seconds: int = Field(60, validation_alias="AUTH_RATE_LIMIT_WINDOW_SECONDS")
    inference_max_attempts: int = Field(10, validation_alias="INFERENCE_RATE_LIMIT_MAX_ATTEMPTS")
    inference_window_seconds: int = Field(60, validation_alias="INFERENCE_RATE_LIMIT_WINDOW_SECONDS")
    # Speech endpoints (dictation, read-aloud, previews) proxy paid OpenAI
    # audio APIs — strict per-user ceiling, distinct from the inference one.
    speech_max_attempts: int = Field(20, validation_alias="SPEECH_RATE_LIMIT_MAX_ATTEMPTS")
    speech_window_seconds: int = Field(60, validation_alias="SPEECH_RATE_LIMIT_WINDOW_SECONDS")
    # Voice mode's turns: every spoken turn is one transcription and a few
    # spoken pieces of the answer, so it gets its own, wider bucket than the
    # "speech" one (dictation, read-aloud) it would otherwise exhaust.
    voice_turn_max_attempts: int = Field(120, validation_alias="VOICE_TURN_RATE_LIMIT_MAX_ATTEMPTS")
    voice_turn_window_seconds: int = Field(60, validation_alias="VOICE_TURN_RATE_LIMIT_WINDOW_SECONDS")
    # PDF export renders a whole conversation server-side (CPU/memory heavy).
    export_pdf_max_attempts: int = Field(10, validation_alias="EXPORT_PDF_RATE_LIMIT_MAX_ATTEMPTS")
    export_pdf_window_seconds: int = Field(60, validation_alias="EXPORT_PDF_RATE_LIMIT_WINDOW_SECONDS")
    # Share-link creation mints public tokens — outward-facing artifacts.
    share_create_max_attempts: int = Field(10, validation_alias="SHARE_CREATE_RATE_LIMIT_MAX_ATTEMPTS")
    share_create_window_seconds: int = Field(60, validation_alias="SHARE_CREATE_RATE_LIMIT_WINDOW_SECONDS")
    # Custom-skill upload writes multi-file folders onto the agents-service disk.
    skill_upload_max_attempts: int = Field(10, validation_alias="SKILL_UPLOAD_RATE_LIMIT_MAX_ATTEMPTS")
    skill_upload_window_seconds: int = Field(60, validation_alias="SKILL_UPLOAD_RATE_LIMIT_WINDOW_SECONDS")
    # Catalogue search runs as the user types (debounced) — generous, but a
    # ceiling, because each call is a full-text query on the agents service.
    skill_catalogue_search_max_attempts: int = Field(60, validation_alias="SKILL_CATALOGUE_SEARCH_RATE_LIMIT_MAX_ATTEMPTS")
    skill_catalogue_search_window_seconds: int = Field(60, validation_alias="SKILL_CATALOGUE_SEARCH_RATE_LIMIT_WINDOW_SECONDS")
    # Adding a remote skill can trigger an outbound download — the tightest
    # skill limit, so the Add route cannot be used as a fetch amplifier.
    skill_remote_add_max_attempts: int = Field(10, validation_alias="SKILL_REMOTE_ADD_RATE_LIMIT_MAX_ATTEMPTS")
    skill_remote_add_window_seconds: int = Field(60, validation_alias="SKILL_REMOTE_ADD_RATE_LIMIT_WINDOW_SECONDS")
    # Opening a catalogue skill before adding it shows its files, and the first
    # open of a skill nobody holds downloads it upstream just as an Add would —
    # so it gets its own bucket, between search's and the Add's.
    skill_catalogue_detail_max_attempts: int = Field(30, validation_alias="SKILL_CATALOGUE_DETAIL_RATE_LIMIT_MAX_ATTEMPTS")
    skill_catalogue_detail_window_seconds: int = Field(60, validation_alias="SKILL_CATALOGUE_DETAIL_RATE_LIMIT_WINDOW_SECONDS")
    # Agent-builder import (plan 37): unpacks an uploaded agent.yaml/.zip in
    # memory and has the agents service parse it — the same ceiling as a skill
    # upload, in its own bucket.
    agent_import_max_attempts: int = Field(10, validation_alias="AGENT_IMPORT_RATE_LIMIT_MAX_ATTEMPTS")
    agent_import_window_seconds: int = Field(60, validation_alias="AGENT_IMPORT_RATE_LIMIT_WINDOW_SECONDS")
    # Agent-builder "Try it" (plan 40): each message starts a paid run and
    # carries the whole draft (up to ~1.3 MiB) — its own per-user bucket.
    agent_trial_max_attempts: int = Field(30, validation_alias="AGENT_TRIAL_RATE_LIMIT_MAX_ATTEMPTS")
    agent_trial_window_seconds: int = Field(60, validation_alias="AGENT_TRIAL_RATE_LIMIT_WINDOW_SECONDS")
    # Workflows (plan 38): reading definitions, run history and the live event
    # stream; saving/deleting/validating definitions and cancelling runs; and
    # starting or resuming a run — each start spends model calls, so the
    # tightest bucket.
    workflow_read_max_attempts: int = Field(60, validation_alias="WORKFLOW_READ_RATE_LIMIT_MAX_ATTEMPTS")
    workflow_read_window_seconds: int = Field(60, validation_alias="WORKFLOW_READ_RATE_LIMIT_WINDOW_SECONDS")
    workflow_mutate_max_attempts: int = Field(20, validation_alias="WORKFLOW_MUTATE_RATE_LIMIT_MAX_ATTEMPTS")
    workflow_mutate_window_seconds: int = Field(60, validation_alias="WORKFLOW_MUTATE_RATE_LIMIT_WINDOW_SECONDS")
    # The builder's node catalog and live validation (called while editing) —
    # their own, looser bucket, keyed on the session.
    workflow_builder_max_attempts: int = Field(120, validation_alias="WORKFLOW_BUILDER_RATE_LIMIT_MAX_ATTEMPTS")
    workflow_builder_window_seconds: int = Field(60, validation_alias="WORKFLOW_BUILDER_RATE_LIMIT_WINDOW_SECONDS")
    workflow_run_max_attempts: int = Field(6, validation_alias="WORKFLOW_RUN_RATE_LIMIT_MAX_ATTEMPTS")
    workflow_run_window_seconds: int = Field(60, validation_alias="WORKFLOW_RUN_RATE_LIMIT_WINDOW_SECONDS")
    # Minting an export download token. The export itself is bounded by the
    # cooldown column; this only stops a client hammering the token endpoint.
    export_token_max_attempts: int = Field(10, validation_alias="EXPORT_TOKEN_RATE_LIMIT_MAX_ATTEMPTS")
    export_token_window_seconds: int = Field(60, validation_alias="EXPORT_TOKEN_RATE_LIMIT_WINDOW_SECONDS")
    # Requesting or cancelling an account deletion (plan 32): rare by nature.
    account_deletion_max_attempts: int = Field(10, validation_alias="ACCOUNT_DELETION_RATE_LIMIT_MAX_ATTEMPTS")
    account_deletion_window_seconds: int = Field(3600, validation_alias="ACCOUNT_DELETION_RATE_LIMIT_WINDOW_SECONDS")
    # The composer's "/" menu (plan 35) — fetched when the agent changes.
    commands_max_attempts: int = Field(120, validation_alias="COMMANDS_RATE_LIMIT_MAX_ATTEMPTS")
    commands_window_seconds: int = Field(60, validation_alias="COMMANDS_RATE_LIMIT_WINDOW_SECONDS")
    profile_update_max_attempts: int = Field(20, validation_alias="PROFILE_UPDATE_RATE_LIMIT_MAX_ATTEMPTS")
    profile_update_window_seconds: int = Field(3600, validation_alias="PROFILE_UPDATE_RATE_LIMIT_WINDOW_SECONDS")
    # Message creation can carry up to the full attachment budget per call —
    # caps blob-storage growth independent of the aggregate budget.
    message_post_max_attempts: int = Field(30, validation_alias="MESSAGE_RATE_LIMIT_MAX_ATTEMPTS")
    message_post_window_seconds: int = Field(60, validation_alias="MESSAGE_RATE_LIMIT_WINDOW_SECONDS")
    # Usage analytics (Settings → Usage, plan 33): read-only aggregates, but a
    # conversation page can count older answers from their event logs, so each
    # page load is real database work — a per-user ceiling, generous for browsing.
    usage_analytics_max_attempts: int = Field(60, validation_alias="USAGE_ANALYTICS_RATE_LIMIT_MAX_ATTEMPTS")
    usage_analytics_window_seconds: int = Field(60, validation_alias="USAGE_ANALYTICS_RATE_LIMIT_WINDOW_SECONDS")
    # The Artifacts page's file listing (plan 44): metadata only, but each page
    # (search, filters, "load more") is a join across all of the user's files —
    # a per-user ceiling, generous for typing in the search box.
    files_list_max_attempts: int = Field(120, validation_alias="FILES_LIST_RATE_LIMIT_MAX_ATTEMPTS")
    files_list_window_seconds: int = Field(60, validation_alias="FILES_LIST_RATE_LIMIT_WINDOW_SECONDS")
    # Compacting a conversation (plan 34) costs a summary call over most of it;
    # undo shares the budget. Per user — a person compacts a few times a day.
    compaction_max_attempts: int = Field(10, validation_alias="COMPACTION_RATE_LIMIT_MAX_ATTEMPTS")
    compaction_window_seconds: int = Field(600, validation_alias="COMPACTION_RATE_LIMIT_WINDOW_SECONDS")
    # Starter suggestions proxy an LLM generation call on the agents service.
    suggestions_max_attempts: int = Field(10, validation_alias="SUGGESTIONS_RATE_LIMIT_MAX_ATTEMPTS")
    suggestions_window_seconds: int = Field(60, validation_alias="SUGGESTIONS_RATE_LIMIT_WINDOW_SECONDS")
    # /rename with no text: one model call per request, so a small per-user ceiling.
    title_generate_max_attempts: int = Field(10, validation_alias="TITLE_GENERATE_RATE_LIMIT_MAX_ATTEMPTS")
    title_generate_window_seconds: int = Field(60, validation_alias="TITLE_GENERATE_RATE_LIMIT_WINDOW_SECONDS")
    # The recap of an old conversation: one model call each, on the user's key.
    side_question_max_attempts: int = Field(20, validation_alias="SIDE_QUESTION_RATE_LIMIT_MAX_ATTEMPTS")
    side_question_window_seconds: int = Field(60, validation_alias="SIDE_QUESTION_RATE_LIMIT_WINDOW_SECONDS")
    mcp_warm_max_attempts: int = Field(10, validation_alias="MCP_WARM_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_warm_window_seconds: int = Field(60, validation_alias="MCP_WARM_RATE_LIMIT_WINDOW_SECONDS")
    # Session refresh mints tokens via OCI KMS (a network call each); keyed per client IP
    # (pre-auth path, like login).
    refresh_max_attempts: int = Field(10, validation_alias="REFRESH_RATE_LIMIT_MAX_ATTEMPTS")
    refresh_window_seconds: int = Field(60, validation_alias="REFRESH_RATE_LIMIT_WINDOW_SECONDS")
    # Opening a live SSE stream (run, conversation channel, task drill-down),
    # per user (rate_limit.stream_connect_rate_limit).
    stream_connect_max_attempts: int = Field(20, validation_alias="STREAM_CONNECT_RATE_LIMIT_MAX_ATTEMPTS")
    stream_connect_window_seconds: int = Field(60, validation_alias="STREAM_CONNECT_RATE_LIMIT_WINDOW_SECONDS")
    # App-wide per-identity budget (the fastapi-redis-sdk global limiter): one
    # aggregate budget per verified user (per-IP fallback for unauthenticated
    # requests), counted in Redis. Default 300 calls / 60s.
    user_max_calls: int = Field(300, validation_alias="USER_RATE_LIMIT_MAX_CALLS")
    user_window_seconds: int = Field(60, validation_alias="USER_RATE_LIMIT_WINDOW_SECONDS")
    inference_max_active_runs: int = Field(5, validation_alias="INFERENCE_MAX_ACTIVE_RUNS_PER_USER")
    # Background tasks (plan 41): reading a conversation's task tree, and
    # stopping / answering a task or cancelling the queued message.
    task_read_max_attempts: int = Field(120, validation_alias="TASK_READ_RATE_LIMIT_MAX_ATTEMPTS")
    task_read_window_seconds: int = Field(60, validation_alias="TASK_READ_RATE_LIMIT_WINDOW_SECONDS")
    task_mutate_max_attempts: int = Field(30, validation_alias="TASK_MUTATE_RATE_LIMIT_MAX_ATTEMPTS")
    task_mutate_window_seconds: int = Field(60, validation_alias="TASK_MUTATE_RATE_LIMIT_WINDOW_SECONDS")
    # A conversation's citation sources (plan 42): read when a conversation
    # opens and again when a background task reports back. Each read is one
    # agents-service call, so it gets its own per-user window.
    sources_read_max_attempts: int = Field(120, validation_alias="SOURCES_READ_RATE_LIMIT_MAX_ATTEMPTS")
    sources_read_window_seconds: int = Field(60, validation_alias="SOURCES_READ_RATE_LIMIT_WINDOW_SECONDS")
    # Canvas documents (plan 44): opening one, its history or a version is a
    # read; saving a version is a mutation. Each is one agents-service call.
    document_read_max_attempts: int = Field(120, validation_alias="DOCUMENT_READ_RATE_LIMIT_MAX_ATTEMPTS")
    document_read_window_seconds: int = Field(60, validation_alias="DOCUMENT_READ_RATE_LIMIT_WINDOW_SECONDS")
    document_save_max_attempts: int = Field(30, validation_alias="DOCUMENT_SAVE_RATE_LIMIT_MAX_ATTEMPTS")
    document_save_window_seconds: int = Field(60, validation_alias="DOCUMENT_SAVE_RATE_LIMIT_WINDOW_SECONDS")
    # Plan 44 Phase 4.4 — comment writes (add, reply, resolve, edit, delete);
    # reading the comments counts as a document read.
    document_comment_max_attempts: int = Field(60, validation_alias="DOCUMENT_COMMENT_RATE_LIMIT_MAX_ATTEMPTS")
    document_comment_window_seconds: int = Field(60, validation_alias="DOCUMENT_COMMENT_RATE_LIMIT_WINDOW_SECONDS")
    # Plan 44 Phase 4.6 — saving / dropping the pending suggestions on a canvas
    # document (Suggesting mode); reading them counts as a document read.
    document_suggestion_max_attempts: int = Field(60, validation_alias="DOCUMENT_SUGGESTION_RATE_LIMIT_MAX_ATTEMPTS")
    document_suggestion_window_seconds: int = Field(
        60, validation_alias="DOCUMENT_SUGGESTION_RATE_LIMIT_WINDOW_SECONDS")
    # Plan 44 Phase 4.5: an export (docx / pdf run in the sandbox box) and an
    # Office PDF preview (a box run on a cache miss) are the expensive reads.
    document_export_max_attempts: int = Field(10, validation_alias="DOCUMENT_EXPORT_RATE_LIMIT_MAX_ATTEMPTS")
    document_export_window_seconds: int = Field(60, validation_alias="DOCUMENT_EXPORT_RATE_LIMIT_WINDOW_SECONDS")
    office_preview_max_attempts: int = Field(30, validation_alias="OFFICE_PREVIEW_RATE_LIMIT_MAX_ATTEMPTS")
    office_preview_window_seconds: int = Field(60, validation_alias="OFFICE_PREVIEW_RATE_LIMIT_WINDOW_SECONDS")
    favicon_max_attempts: int = Field(600, validation_alias="FAVICON_RATE_LIMIT_MAX_ATTEMPTS")
    favicon_window_seconds: int = Field(60, validation_alias="FAVICON_RATE_LIMIT_WINDOW_SECONDS")
    remote_image_max_attempts: int = Field(120, validation_alias="REMOTE_IMAGE_RATE_LIMIT_MAX_ATTEMPTS")
    remote_image_window_seconds: int = Field(60, validation_alias="REMOTE_IMAGE_RATE_LIMIT_WINDOW_SECONDS")
    # Artifacts-page thumbnails: a fast scroll through a grid of photos asks
    # for dozens, and the browser cache answers repeats, so a roomy budget.
    # Plugins → MCP servers (plan 46 §6). Reads (the list, the JSON view);
    # adds, edits and removals (per hour: each may test a server or touch a
    # secret); connection tests (each one an outbound call through the egress
    # proxy, so a minute and an hour ceiling); the JSON review and apply; OAuth
    # starts; and the two public OAuth routes, per client IP.
    mcp_read_max_attempts: int = Field(60, validation_alias="MCP_READ_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_read_window_seconds: int = Field(60, validation_alias="MCP_READ_RATE_LIMIT_WINDOW_SECONDS")
    mcp_add_max_attempts: int = Field(20, validation_alias="MCP_ADD_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_add_window_seconds: int = Field(3600, validation_alias="MCP_ADD_RATE_LIMIT_WINDOW_SECONDS")
    mcp_update_max_attempts: int = Field(60, validation_alias="MCP_UPDATE_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_update_window_seconds: int = Field(3600, validation_alias="MCP_UPDATE_RATE_LIMIT_WINDOW_SECONDS")
    mcp_remove_max_attempts: int = Field(20, validation_alias="MCP_REMOVE_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_remove_window_seconds: int = Field(3600, validation_alias="MCP_REMOVE_RATE_LIMIT_WINDOW_SECONDS")
    mcp_test_max_attempts: int = Field(10, validation_alias="MCP_TEST_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_test_window_seconds: int = Field(60, validation_alias="MCP_TEST_RATE_LIMIT_WINDOW_SECONDS")
    mcp_test_hourly_max_attempts: int = Field(60, validation_alias="MCP_TEST_HOURLY_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_preview_max_attempts: int = Field(30, validation_alias="MCP_PREVIEW_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_preview_window_seconds: int = Field(60, validation_alias="MCP_PREVIEW_RATE_LIMIT_WINDOW_SECONDS")
    mcp_apply_max_attempts: int = Field(20, validation_alias="MCP_APPLY_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_apply_window_seconds: int = Field(3600, validation_alias="MCP_APPLY_RATE_LIMIT_WINDOW_SECONDS")
    mcp_oauth_start_max_attempts: int = Field(10, validation_alias="MCP_OAUTH_START_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_oauth_start_window_seconds: int = Field(60, validation_alias="MCP_OAUTH_START_RATE_LIMIT_WINDOW_SECONDS")
    mcp_oauth_callback_max_attempts: int = Field(20, validation_alias="MCP_OAUTH_CALLBACK_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_oauth_callback_window_seconds: int = Field(60, validation_alias="MCP_OAUTH_CALLBACK_RATE_LIMIT_WINDOW_SECONDS")
    mcp_client_metadata_max_attempts: int = Field(60, validation_alias="MCP_CLIENT_METADATA_RATE_LIMIT_MAX_ATTEMPTS")
    mcp_client_metadata_window_seconds: int = Field(60, validation_alias="MCP_CLIENT_METADATA_RATE_LIMIT_WINDOW_SECONDS")
    # Settings → Providers (plan 47 §5): reads (the list, the picker),
    # key saves and removals (each one seals or deletes a secret and makes an
    # outbound test call), tests, on/off, and an agent's model slots.
    provider_read_max_attempts: int = Field(60, validation_alias="PROVIDER_READ_RATE_LIMIT_MAX_ATTEMPTS")
    provider_read_window_seconds: int = Field(60, validation_alias="PROVIDER_READ_RATE_LIMIT_WINDOW_SECONDS")
    provider_key_max_attempts: int = Field(10, validation_alias="PROVIDER_KEY_RATE_LIMIT_MAX_ATTEMPTS")
    provider_key_window_seconds: int = Field(3600, validation_alias="PROVIDER_KEY_RATE_LIMIT_WINDOW_SECONDS")
    provider_test_max_attempts: int = Field(20, validation_alias="PROVIDER_TEST_RATE_LIMIT_MAX_ATTEMPTS")
    provider_test_window_seconds: int = Field(3600, validation_alias="PROVIDER_TEST_RATE_LIMIT_WINDOW_SECONDS")
    provider_toggle_max_attempts: int = Field(60, validation_alias="PROVIDER_TOGGLE_RATE_LIMIT_MAX_ATTEMPTS")
    provider_toggle_window_seconds: int = Field(3600, validation_alias="PROVIDER_TOGGLE_RATE_LIMIT_WINDOW_SECONDS")
    provider_remove_max_attempts: int = Field(10, validation_alias="PROVIDER_REMOVE_RATE_LIMIT_MAX_ATTEMPTS")
    provider_remove_window_seconds: int = Field(3600, validation_alias="PROVIDER_REMOVE_RATE_LIMIT_WINDOW_SECONDS")
    model_slots_read_max_attempts: int = Field(60, validation_alias="MODEL_SLOTS_READ_RATE_LIMIT_MAX_ATTEMPTS")
    model_slots_read_window_seconds: int = Field(60, validation_alias="MODEL_SLOTS_READ_RATE_LIMIT_WINDOW_SECONDS")
    model_slots_write_max_attempts: int = Field(20, validation_alias="MODEL_SLOTS_WRITE_RATE_LIMIT_MAX_ATTEMPTS")
    model_slots_write_window_seconds: int = Field(60, validation_alias="MODEL_SLOTS_WRITE_RATE_LIMIT_WINDOW_SECONDS")
    # The "Get started" checklist (GET/PATCH /v1/preferences/{uid}/onboarding):
    # read on every app load, written once per finished lesson.
    onboarding_read_max_attempts: int = Field(120, validation_alias="ONBOARDING_READ_RATE_LIMIT_MAX_ATTEMPTS")
    onboarding_read_window_seconds: int = Field(60, validation_alias="ONBOARDING_READ_RATE_LIMIT_WINDOW_SECONDS")
    onboarding_write_max_attempts: int = Field(60, validation_alias="ONBOARDING_WRITE_RATE_LIMIT_MAX_ATTEMPTS")
    onboarding_write_window_seconds: int = Field(60, validation_alias="ONBOARDING_WRITE_RATE_LIMIT_WINDOW_SECONDS")
    # The interface language (GET/PUT /v1/preferences/{uid}/ui-language,
    # plan 54): read once per app load, one write per pick in the Language dialog.
    ui_language_read_max_attempts: int = Field(120, validation_alias="UI_LANGUAGE_READ_RATE_LIMIT_MAX_ATTEMPTS")
    ui_language_read_window_seconds: int = Field(60, validation_alias="UI_LANGUAGE_READ_RATE_LIMIT_WINDOW_SECONDS")
    ui_language_write_max_attempts: int = Field(30, validation_alias="UI_LANGUAGE_WRITE_RATE_LIMIT_MAX_ATTEMPTS")
    ui_language_write_window_seconds: int = Field(60, validation_alias="UI_LANGUAGE_WRITE_RATE_LIMIT_WINDOW_SECONDS")
    # The sidebar's groups: read with every (re-)read of the conversation list;
    # filing old chats is a burst of drags, one write each.
    conversation_groups_read_max_attempts: int = Field(240, validation_alias="CONVERSATION_GROUPS_READ_RATE_LIMIT_MAX_ATTEMPTS")
    conversation_groups_read_window_seconds: int = Field(60, validation_alias="CONVERSATION_GROUPS_READ_RATE_LIMIT_WINDOW_SECONDS")
    conversation_groups_write_max_attempts: int = Field(120, validation_alias="CONVERSATION_GROUPS_WRITE_RATE_LIMIT_MAX_ATTEMPTS")
    conversation_groups_write_window_seconds: int = Field(60, validation_alias="CONVERSATION_GROUPS_WRITE_RATE_LIMIT_WINDOW_SECONDS")
    # Notifications: the switch is read with Settings; the app gives its phone's
    # address after sign-in and on every start.
    notifications_read_max_attempts: int = Field(120, validation_alias="NOTIFICATIONS_READ_RATE_LIMIT_MAX_ATTEMPTS")
    notifications_read_window_seconds: int = Field(60, validation_alias="NOTIFICATIONS_READ_RATE_LIMIT_WINDOW_SECONDS")
    notifications_write_max_attempts: int = Field(30, validation_alias="NOTIFICATIONS_WRITE_RATE_LIMIT_MAX_ATTEMPTS")
    notifications_write_window_seconds: int = Field(60, validation_alias="NOTIFICATIONS_WRITE_RATE_LIMIT_WINDOW_SECONDS")
    notifications_seen_max_attempts: int = Field(120, validation_alias="NOTIFICATIONS_SEEN_RATE_LIMIT_MAX_ATTEMPTS")
    notifications_seen_window_seconds: int = Field(60, validation_alias="NOTIFICATIONS_SEEN_RATE_LIMIT_WINDOW_SECONDS")
    # The app asks whether it is too old, without a session: per client IP.
    app_release_max_attempts: int = Field(60, validation_alias="APP_RELEASE_RATE_LIMIT_MAX_ATTEMPTS")
    app_release_window_seconds: int = Field(60, validation_alias="APP_RELEASE_RATE_LIMIT_WINDOW_SECONDS")
    # Reporting a problem with the product.
    problem_report_max_attempts: int = Field(10, validation_alias="PROBLEM_REPORT_RATE_LIMIT_MAX_ATTEMPTS")
    problem_report_window_seconds: int = Field(3600, validation_alias="PROBLEM_REPORT_RATE_LIMIT_WINDOW_SECONDS")
    thumbnail_max_attempts: int = Field(600, validation_alias="THUMBNAIL_RATE_LIMIT_MAX_ATTEMPTS")
    thumbnail_window_seconds: int = Field(60, validation_alias="THUMBNAIL_RATE_LIMIT_WINDOW_SECONDS")
    # Live pages: opening one (its card's preview does too), the files an open
    # page loads (up to 200 each time), and the ZIP, which reads every original.
    page_open_max_attempts: int = Field(120, validation_alias="PAGE_OPEN_RATE_LIMIT_MAX_ATTEMPTS")
    page_open_window_seconds: int = Field(60, validation_alias="PAGE_OPEN_RATE_LIMIT_WINDOW_SECONDS")
    page_live_max_attempts: int = Field(1200, validation_alias="PAGE_LIVE_RATE_LIMIT_MAX_ATTEMPTS")
    page_live_window_seconds: int = Field(60, validation_alias="PAGE_LIVE_RATE_LIMIT_WINDOW_SECONDS")
    page_zip_max_attempts: int = Field(10, validation_alias="PAGE_ZIP_RATE_LIMIT_MAX_ATTEMPTS")
    page_zip_window_seconds: int = Field(60, validation_alias="PAGE_ZIP_RATE_LIMIT_WINDOW_SECONDS")


class AsyncTaskSettings(BaseSettings):
    """Background sub-agent tasks (plan 41): the bridge's half.

    The agents service runs the tasks; the bridge mirrors them for the UI,
    relays their events, wakes the orchestrator when a depth-1 task's subtree
    settles, and sends the composer's queued message when a run ends. These
    knobs bound how much of that one process does at once.
    """
    model_config = _BASE_MODEL_CONFIG

    # Kill switch for the Redis consumers and the reconcile loop (the routes
    # and the mirror stay). Off = no wake-ups, no live task frames.
    enabled: bool = Field(True, validation_alias="ASYNC_TASKS_BRIDGE_ENABLED")
    # This process's name in the `bridge` consumer group. Empty = the host name,
    # so a rolling deploy's overlapping replicas never share pending entries.
    consumer_name: str = Field("", validation_alias="ASYNC_TASKS_CONSUMER_NAME")
    # How long one XREADGROUP blocks, and how many entries it takes.
    read_block_ms: int = Field(5000, ge=100, le=60000, validation_alias="ASYNC_TASKS_READ_BLOCK_MS")
    read_count: int = Field(50, ge=1, le=1000, validation_alias="ASYNC_TASKS_READ_COUNT")
    # An entry another consumer left pending this long is taken over (a dead
    # replica's entries after a deploy).
    claim_idle_ms: int = Field(60000, ge=1000, validation_alias="ASYNC_TASKS_CLAIM_IDLE_MS")
    # The reconcile loop: unnotified outbox rows from the agents service, and
    # queued composer messages whose run ended without sending them.
    reconcile_interval_seconds: int = Field(60, ge=5, le=3600, validation_alias="ASYNC_TASKS_RECONCILE_INTERVAL_SECONDS")
    unnotified_limit: int = Field(100, ge=1, le=1000, validation_alias="ASYNC_TASKS_UNNOTIFIED_LIMIT")
    # A queued message older than this with no active run is sent by the loop
    # (the run-end hook normally sends it at once; this is the safety net).
    queue_sweep_after_seconds: int = Field(15, ge=1, le=3600, validation_alias="ASYNC_TASKS_QUEUE_SWEEP_AFTER_SECONDS")
    # A wake-up refused with 429 (the user's active-run cap) is retried this
    # many times, waiting base * 2^n seconds; then the reconcile loop owns it.
    wake_retry_attempts: int = Field(3, ge=0, le=10, validation_alias="ASYNC_TASKS_WAKE_RETRY_ATTEMPTS")
    wake_retry_base_seconds: float = Field(2.0, ge=0.0, le=60.0, validation_alias="ASYNC_TASKS_WAKE_RETRY_BASE_SECONDS")
    # Wake-ups handled at once by the outbox consumer.
    wake_concurrency: int = Field(4, ge=1, le=64, validation_alias="ASYNC_TASKS_WAKE_CONCURRENCY")
    # Events kept in conversation_tasks.raw_events per task (after coalescing);
    # past it the oldest are dropped behind one truncation marker.
    raw_events_max: int = Field(5000, ge=100, le=100000, validation_alias="ASYNC_TASKS_RAW_EVENTS_MAX")
    # The per-conversation channel (a Redis stream): entries kept, and how long
    # an idle channel lives before Redis drops it.
    channel_maxlen: int = Field(500, ge=10, le=100000, validation_alias="ASYNC_TASKS_CHANNEL_MAXLEN")
    channel_ttl_seconds: int = Field(86400, ge=60, validation_alias="ASYNC_TASKS_CHANNEL_TTL_SECONDS")
    # The task drill-down socket checks for a settled task this often while
    # its event stream is quiet.
    task_stream_block_ms: int = Field(5000, ge=100, le=60000, validation_alias="ASYNC_TASKS_TASK_STREAM_BLOCK_MS")
    # Tasks one GET /conversations/.../tasks returns at most.
    list_limit_max: int = Field(500, ge=1, le=5000, validation_alias="ASYNC_TASKS_LIST_LIMIT_MAX")


class PushSettings(BaseSettings):
    """Notifications on the phone, through Google (Firebase Cloud Messaging).

    Off without ``FCM_SERVICE_ACCOUNT``. Its key signs one token request an
    hour. On Dennis that is a key of its own in the session signer's HSM, whose
    public certificate the Google service account holds; locally it is the
    account's private key, from ``.env``.
    """
    model_config = _BASE_MODEL_CONFIG

    # name@project.iam.gserviceaccount.com: not a secret, and it names the project.
    service_account: str = Field("", validation_alias="FCM_SERVICE_ACCOUNT")
    private_key: SecretStr = Field(default_factory=lambda: SecretStr(""))
    # The HSM key: its OCID and its version's on OCI; on Azure only the version,
    # a full key identifier.
    kms_key_id: str = Field("", validation_alias="FCM_KMS_KEY_ID")
    kms_key_version: str = Field("", validation_alias="FCM_KMS_KEY_VERSION")

    @field_validator("private_key", mode="before")
    @classmethod
    def _load_private_key(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        return _resolve_pem("FCM_PRIVATE_KEY")

    @property
    def enabled(self) -> bool:
        """Whether this deployment sends push notifications at all."""
        return bool(self.service_account)

    @model_validator(mode="after")
    def _require_a_key(self) -> PushSettings:
        if not self.enabled:
            return self
        if not re.fullmatch(r"[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com", self.service_account):
            raise ValueError("FCM_SERVICE_ACCOUNT is not a Google service account's address.")
        if not self.private_key.get_secret_value() and not self.kms_key_version:
            raise ValueError("FCM_SERVICE_ACCOUNT needs a key: FCM_KMS_KEY_VERSION, or FCM_PRIVATE_KEY locally.")
        return self


class SchedulerSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # The in-process scheduler loop (FastAPI lifespan). Disable to run a bridge
    # replica that serves traffic but never fires scheduled tasks.
    enabled: bool = Field(True, validation_alias="SCHEDULER_ENABLED")
    poll_interval_seconds: int = Field(30, validation_alias="SCHEDULER_POLL_INTERVAL_SECONDS")
    # How many due tasks one tick claims (FOR UPDATE SKIP LOCKED) and fires.
    claim_batch_size: int = Field(10, validation_alias="SCHEDULER_CLAIM_BATCH_SIZE")
    # Watchdog: a schedule's run that has worked longer than this is cancelled and
    # its fire marked failed. The time it waited for its user is not work.
    run_timeout_seconds: int = Field(600, validation_alias="SCHEDULER_RUN_TIMEOUT_SECONDS")
    # How long it may wait for its user's answer (an approval, a question). It is
    # also given up when its schedule's next run is due, which would be skipped.
    wait_timeout_seconds: int = Field(43200, ge=60, validation_alias="SCHEDULER_WAIT_TIMEOUT_SECONDS")
    max_tasks_per_user: int = Field(50, validation_alias="SCHEDULER_MAX_TASKS_PER_USER")
    # Floor on recurring cadence so a task can't hammer the agents service.
    min_interval_seconds: int = Field(300, validation_alias="SCHEDULER_MIN_INTERVAL_SECONDS")
    # A workflow schedule with ``missed: skip`` (plan 50 R9) fires a slot only
    # while it is at most this late; a slot missed by more (the scheduler was
    # down) is skipped and the schedule waits for its next one. Above the poll
    # interval, so a slot an ordinary tick picks up is never "missed".
    missed_grace_seconds: int = Field(300, ge=30, le=86400, validation_alias="SCHEDULER_MISSED_GRACE_SECONDS")
    # The firing ledger's sweeper (schedule_fires): a claim still not started
    # this long after it was handed out is re-fired. Well above one tick's
    # firing time and the drain, so a fire still on its way is never re-fired.
    fire_claim_timeout_seconds: int = Field(120, ge=30, validation_alias="SCHEDULER_FIRE_CLAIM_TIMEOUT_SECONDS")
    # Attempts a claim gets (the claim itself counts as the first) before it is
    # marked 'abandoned' with an ERROR log.
    fire_max_attempts: int = Field(3, ge=1, le=10, validation_alias="SCHEDULER_FIRE_MAX_ATTEMPTS")
    # Graceful drain on shutdown: Scheduler.stop() stops claiming and waits this
    # long for the fires already claimed; whatever is left stays 'claimed' and
    # the next container's sweeper re-fires it. Keep it well under the
    # service's stop_grace_period (docker-compose-denis.yaml).
    drain_timeout_seconds: int = Field(20, ge=1, le=120, validation_alias="SCHEDULER_DRAIN_TIMEOUT_SECONDS")
    # Retention of the ledger: 'done' fires, then 'failed' / 'abandoned' ones
    # (kept longer — they are what an incident review looks for).
    fire_retention_days: int = Field(30, ge=1, validation_alias="SCHEDULER_FIRE_RETENTION_DAYS")
    fire_failure_retention_days: int = Field(90, ge=1, validation_alias="SCHEDULER_FIRE_FAILURE_RETENTION_DAYS")


class LoggingSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    level: str = Field("INFO", validation_alias="LOG_LEVEL")
    format: str = Field("console", validation_alias="LOG_FORMAT")
    timezone: str = Field("Europe/Athens", validation_alias=AliasChoices("LOG_TIMEZONE", "TZ"))
    redaction_secret: SecretStr = Field(default_factory=lambda: SecretStr(""))

    @field_validator("level", mode="after")
    @classmethod
    def _upper(cls, v: str) -> str:
        return v.upper()

    @field_validator("format", mode="after")
    @classmethod
    def _lower(cls, v: str) -> str:
        return v.strip().lower()

    @field_validator("redaction_secret", mode="before")
    @classmethod
    def _load_redaction_secret(cls, value: object) -> object:
        if isinstance(value, SecretStr) and value.get_secret_value():
            return value
        if isinstance(value, str) and value:
            return value
        # A KMS-wrapped key (LOG_REDACTION_SECRET_WRAPPED, plan 48) wins over the
        # plaintext file/env form (local dev; Dennis sets only the wrapped form).
        unwrapped = unwrap.unwrap_secret("LOG_REDACTION_SECRET", purpose="log_redaction_key", encoding="hex")
        if unwrapped:
            return unwrapped
        return _resolve_file_backed_secret("LOG_REDACTION_SECRET") or ""


class CorsSettings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    # NoDecode: pydantic-settings would otherwise JSON-decode a tuple env value,
    # so `CORS_ALLOWED_ORIGINS=https://a.example` crashed the boot; _parse_csv reads it.
    allowed_origins: Annotated[tuple[str, ...], NoDecode] = Field(
        default=(
            "http://localhost:8080",
            "http://127.0.0.1:8080",
            "http://localhost:8050",
            "http://127.0.0.1:8050",
            # The mobile app opened in a browser (Expo's own port), to look at it.
            "http://localhost:8081",
        ),
        validation_alias="CORS_ALLOWED_ORIGINS",
    )
    allow_credentials: bool = Field(True, validation_alias="CORS_ALLOW_CREDENTIALS")
    allow_methods: Annotated[tuple[str, ...], NoDecode] = Field(
        default=("GET", "POST", "PUT", "PATCH", "DELETE"),
        validation_alias="CORS_ALLOW_METHODS",
    )
    allow_headers: Annotated[tuple[str, ...] | None, NoDecode] = Field(default=None, validation_alias="CORS_ALLOW_HEADERS")
    expose_headers: Annotated[tuple[str, ...], NoDecode] = Field(
        default=("Content-Disposition", "Content-Length", "Content-Range", "Accept-Ranges"),
        validation_alias="CORS_EXPOSE_HEADERS",
    )
    max_age_seconds: int = Field(600, validation_alias="CORS_MAX_AGE_SECONDS")
    csrf_header_name: str = Field("X-CSRF-Token", validation_alias="SESSION_CSRF_HEADER_NAME")

    @field_validator("allowed_origins", "allow_methods", "expose_headers", "allow_headers", mode="before")
    @classmethod
    def _parse_csv(cls, v: object) -> object:
        if v is None or isinstance(v, (list, tuple)):
            return v
        return _split_csv(v)

    @model_validator(mode="after")
    def _apply_defaults_and_validate(self) -> "CorsSettings":
        if self.allow_headers is None or not self.allow_headers:
            object.__setattr__(
                self,
                "allow_headers",
                ("Accept", "Content-Type", "Authorization", "Range", "If-Range", self.csrf_header_name),
            )
        if self.allow_credentials and "*" in self.allowed_origins:
            raise ValueError("CORS_ALLOWED_ORIGINS cannot contain '*' when CORS_ALLOW_CREDENTIALS is enabled.")
        return self


class Settings(BaseSettings):
    model_config = _BASE_MODEL_CONFIG

    app: AppSettings = Field(default_factory=AppSettings)
    database: DatabaseSettings = Field(default_factory=DatabaseSettings)
    session: SessionSettings = Field(default_factory=SessionSettings)
    jwt: JWTSettings = Field(default_factory=JWTSettings)
    signing: SigningSettings = Field(default_factory=SigningSettings)
    identity: IdentitySettings = Field(default_factory=IdentitySettings)
    upstream: UpstreamSettings = Field(default_factory=UpstreamSettings)
    inference: InferenceSettings = Field(default_factory=InferenceSettings)
    pricing: PricingSettings = Field(default_factory=PricingSettings)
    voice: VoiceSettings = Field(default_factory=VoiceSettings)
    speech: SpeechSettings = Field(default_factory=SpeechSettings)
    attachments: AttachmentSettings = Field(default_factory=AttachmentSettings)
    output_capture: OutputCaptureSettings = Field(default_factory=OutputCaptureSettings)
    conversations: ConversationSettings = Field(default_factory=ConversationSettings)
    agent_trial: AgentTrialSettings = Field(default_factory=AgentTrialSettings)
    share: ShareSettings = Field(default_factory=ShareSettings)
    favicons: FaviconSettings = Field(default_factory=FaviconSettings)
    remote_images: RemoteImageSettings = Field(default_factory=RemoteImageSettings)
    workflows: WorkflowSettings = Field(default_factory=WorkflowSettings)
    export: ExportSettings = Field(default_factory=ExportSettings)
    account_deletion: AccountDeletionSettings = Field(default_factory=AccountDeletionSettings)
    user_secrets: UserSecretsSettings = Field(default_factory=UserSecretsSettings)
    mcp: McpSettings = Field(default_factory=McpSettings)
    providers: ProviderSettings = Field(default_factory=ProviderSettings)
    profile:ProfileSettings = Field(default_factory=ProfileSettings)
    problem_report: ProblemReportSettings = Field(default_factory=ProblemReportSettings)
    generation: GenerationSettings = Field(default_factory=GenerationSettings)
    embeddings: EmbeddingsSettings = Field(default_factory=EmbeddingsSettings)
    http: HttpTimeoutSettings = Field(default_factory=HttpTimeoutSettings)
    tls: TlsSettings = Field(default_factory=TlsSettings)
    proxy: ProxySettings = Field(default_factory=ProxySettings)
    redis: RedisSettings = Field(default_factory=RedisSettings)
    rate_limit: RateLimitSettings = Field(default_factory=RateLimitSettings)
    push: PushSettings = Field(default_factory=PushSettings)
    scheduler: SchedulerSettings = Field(default_factory=SchedulerSettings)
    async_tasks: AsyncTaskSettings = Field(default_factory=AsyncTaskSettings)
    logging: LoggingSettings = Field(default_factory=LoggingSettings)
    cors: CorsSettings = Field(default_factory=CorsSettings)

    @model_validator(mode="after")
    def _finalize_secrets(self) -> "Settings":
        if not self.proxy.secret.get_secret_value():
            raise ValueError(
                "TRUSTED_PROXY_SECRET must be set. "
                "Refusing to start without the edge-proxy shared secret."
            )
        if not self.proxy.internal_secret.get_secret_value():
            raise ValueError(
                "INTERNAL_SERVICE_SECRET must be set. "
                "Refusing to start without an internal-caller shared secret."
            )
        # The split is the point: the UI holds TRUSTED_PROXY_SECRET, so the
        # same value as the service credential would hand it every service.
        if self.proxy.internal_secret.get_secret_value() == self.proxy.secret.get_secret_value():
            raise ValueError("INTERNAL_SERVICE_SECRET must differ from TRUSTED_PROXY_SECRET.")

        # Sign-in through the chosen identity provider is the only way in
        # (plan 29 removed passwords). Checked in every environment: with it
        # unconfigured the bridge would boot into a login
        # page with no button and no route that could issue a session — a full
        # outage from one mistyped env var. Crash-looping instead means Swarm
        # keeps the healthy old task.
        if not self.identity.enabled:
            raise ValueError(
                f"Sign-in is the only way in, but IDENTITY_PROVIDERS={','.join(self.identity.provider_ids)} "
                "is missing " + ", ".join(self.identity.missing) + ". Refusing to start."
            )

        # A usable signer is enforced by SigningSettings itself, in every
        # environment. The file backend is a development tool and is refused
        # anywhere else.
        if self.signing.backend == "file" and self.app.env not in {"development", "test"}:
            raise ValueError(
                "SESSION_SIGNING_BACKEND=file is for local development only; "
                f"APP_ENV={self.app.env!r} must sign in a cloud HSM (oci or azure)."
            )

        # CORS trusts browsers on these origins with credentials. Outside
        # development only https origins on real hosts: the localhost defaults
        # would otherwise follow the bridge into production.
        if self.app.env not in {"development", "test"}:
            local = [o for o in self.cors.allowed_origins if not _is_public_https_origin(o)]
            if local:
                raise ValueError(
                    f"CORS_ALLOWED_ORIGINS must list only https origins on public hosts when APP_ENV={self.app.env!r}; "
                    f"refusing {local}."
                )

        # Where an app sign-in may return. Any app on a phone can claim a custom
        # scheme, so outside development only a verified https link will do.
        in_development = self.app.env in {"development", "test"}
        if self.identity.app_returns_raw is None and in_development:
            object.__setattr__(self.identity, "app_returns_raw", _DEVELOPMENT_APP_RETURNS)
        # The local stack is reached over plain http, where a browser may refuse the
        # `__Host-` prefix even on localhost (Chrome on Android does): without this
        # cookie every sign-in there ends as a binding mismatch.
        if in_development and self.session.oidc_binding_cookie_name == "__Host-mx_oidc":
            object.__setattr__(self.session, "oidc_binding_cookie_name", "mx_oidc")
        unverified = [name for name, address in self.identity.app_returns.items() if not _is_public_https_origin(address)]
        if unverified and not in_development:
            raise ValueError(
                f"APP_SIGN_IN_RETURNS must list only https addresses on public hosts when APP_ENV={self.app.env!r}; "
                f"refusing {unverified}."
            )

        if not self.session.token_secret.get_secret_value():
            if self.app.env not in {"development", "test"}:
                raise ValueError("SESSION_TOKEN_SECRET must be set outside development/test environments.")
            object.__setattr__(self.session, "token_secret", SecretStr(secrets.token_hex(32)))

        if not self.logging.redaction_secret.get_secret_value():
            fallback = self.session.token_secret.get_secret_value() or "dialogue-bridge-log-redaction"
            object.__setattr__(self.logging, "redaction_secret", SecretStr(fallback))
        return self


settings = Settings()
