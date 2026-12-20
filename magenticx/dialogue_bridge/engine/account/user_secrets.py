"""The per-user secrets store (plan 46 Part A): seal, open, re-wrap — and nothing else.

Users hand the platform credentials: an MCP server's token or custom header,
OAuth tokens from a vendor, later (plan 47) their own model-provider keys. This
module is the **one** place such a value is encrypted, decrypted or even
selected, and the only caller of the KMS key ``DenisUserSecretsKey``
(``USER_SECRETS_KMS_KEY_ID``). A test fails if any other module names the
ciphertext columns or the key id.

**Envelope encryption, the parked-token pattern of plan 48** (``core.auth.parked``):

* **seal** (``put``) — OCI KMS ``GenerateDataEncryptionKey`` returns a fresh
  32-byte data key (DEK) and its wrapped copy; the value is AES-256-GCM-sealed
  under the DEK in memory with a fresh 96-bit nonce; the row keeps the wrapped
  DEK, the key-version label and ``nonce || ciphertext+tag``. The DEK is dropped.
  Every save — a replace too — gets a new DEK.
* **open** (``read_for_call``) — KMS ``Decrypt`` of the wrapped DEK, then the
  local AES-GCM open, for that one outgoing call. Nothing is cached anywhere.
* **re-wrap** (``rewrap_all``) — after a key rotation each DEK is unwrapped and
  wrapped again under the current key version; the values are never touched.

**Two AADs, deliberately different.** The KMS call binds only
``{app, purpose: "user_secret_dek", v}`` (``core.vendors.keys.base.associated_data``): no user or
row id ever reaches OCI. The local AES-GCM binds the length-prefixed tuple
(``v1``, user_id, secret_id, purpose), so a ciphertext copied to another user,
row or purpose — or a wrapped DEK moved to another row — fails to open.

**Which key version wrapped a DEK.** OCI's GenerateDataEncryptionKey does not
report the key version it used, and its ciphertext is opaque. So the row stores
the operator's label ``USER_SECRETS_KMS_KEY_VERSION`` (the new version's OCID
after a rotation); the re-wrap loop moves every row whose label differs. Decrypt
needs only the key id: OCI finds the version inside its own ciphertext, so rows
on an older, still-enabled version keep opening throughout.

**Fail closed.** No key id, no provider, KMS unreachable or refusing, the dev
``file`` provider outside development, Redis unreachable for the open limits —
each raises ``SecretsUnavailableError`` (HTTP 503 ``secrets_unavailable``); a
value is never served from anywhere but a live unwrap. Opens are rate-limited
per (user, purpose), per user and globally, and an unusual spread of users
opening secrets is logged as ``secrets_open_anomaly``.

**Never logged.** Audit events carry keyed hashes of the user and secret ids
and the purpose's scope only — never a value, a hint, a DEK or a ciphertext.
"""
from __future__ import annotations

import asyncio
import hashlib
import os
import re
import struct
import time
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Any, AsyncIterator, Callable, Optional

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, status
from redis import asyncio as aioredis
from redis.exceptions import RedisError
from sqlalchemy import and_, delete, exists, func, select, update
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from core.cache import create_redis_client
from core.database import (
    USER_SECRET_SCOPES,
    SessionLocal,
    UserSecretTable,
    UserSecretUsageTable,
    gen_uuid,
)
from core.logging import get_logger, hash_identifier
from core.vendors.keys import factory as key_factory
from core.vendors.keys.base import KeyProvider, KmsConfigError, KmsError, KmsRefusedError
from core.vendors.keys.file import FileKeyProvider
from core.settings import settings

logger = get_logger(__name__)

#: KMS purpose of every user-secret data key — part of the KMS AAD, so a wrapped
#: DEK cannot be unwrapped for any other purpose (a parked token's, say).
DEK_PURPOSE = "user_secret_dek"
#: First element of the local AAD; lets the binding change later without guessing.
_AAD_VERSION = "v1"
_NONCE_BYTES = 12
_DEK_BYTES = 32
#: Largest value accepted (UTF-8 bytes): an OAuth token or a key fits many times over.
MAX_VALUE_BYTES = 16 * 1024
_MAX_PURPOSE_LENGTH = 160
_MAX_ISSUER_LENGTH = 512
#: A hint (last four characters) is kept only for values at least this long, so
#: the hint never gives away a large share of a short value.
_HINT_MIN_LENGTH = 12
#: Environments where the dev ``file`` key provider is allowed (as for signing).
_DEV_ENVS = frozenset({"development", "test"})
#: Why a value is opened — every open names one, and it is audited.
#: ``model_call`` (plan 47) is a provider key opened for one model call — a run
#: leg, a compaction, a title, dictation …; the run id travels with it.
REASONS = frozenset({
    "mcp_session", "side_call", "validate", "oauth_refresh", "revoke", "test", "model_call",
    "move",   # an MCP key carried to the catalogue server that replaces its custom server
    "workflow_run",  # a workflow fetch step's secret header, opened for one run leg (plan 50 R11)
})
#: A secret's ``last_used_at`` moves at most this often.
_LAST_USED_GRANULARITY = timedelta(minutes=1)
#: Bounds on what ``list_meta`` returns for one user (20 MCP servers × a few
#: secrets each, plus providers, is far below it).
_LIST_LIMIT = 1000

# <scope>:<owner>:<name>. The owner is a server or provider id; the name may
# itself contain colons (`var:MY_TOOLS_API_KEY`). The DB CHECK pins the scope.
_SCOPES_RE = "|".join(re.escape(scope) for scope in USER_SECRET_SCOPES)
_PURPOSE_RE = re.compile(rf"^(?:{_SCOPES_RE}):[A-Za-z0-9][A-Za-z0-9_.-]{{0,63}}:[A-Za-z0-9_][A-Za-z0-9_.:-]{{0,94}}$")
# A prefix for listing or removing: a scope, optionally an owner, always ending
# in ":" so `mcp_server:r-no:` can never match `mcp_server:r-notion:`.
_PREFIX_RE = re.compile(rf"^(?:{_SCOPES_RE}):(?:[A-Za-z0-9][A-Za-z0-9_.-]{{0,63}}:(?:[A-Za-z0-9_][A-Za-z0-9_.:-]*:)?)?$")


# ---------------------------------------------------------------------------
# Errors
# ---------------------------------------------------------------------------
class UserSecretsError(Exception):
    """Base class. ``to_http`` turns any of them into the API's error shape."""

    status_code = status.HTTP_500_INTERNAL_SERVER_ERROR
    code = "secrets_error"
    public_message = "Stored keys could not be used."

    def to_http(self) -> HTTPException:
        """``{"detail": {"code", "message"}}`` — a fixed, safe message, never the cause."""
        return HTTPException(
            status_code=self.status_code, detail={"code": self.code, "message": self.public_message}
        )


class SecretsUnavailableError(UserSecretsError):
    """KMS is down, refusing or not configured; the store fails closed."""

    status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    code = "secrets_unavailable"
    public_message = "Stored keys are unavailable right now. Please try again later."


class SecretIntegrityError(SecretsUnavailableError):
    """A stored value did not authenticate (tampered, moved between rows, or its
    wrapped key was refused). Answered like an outage: the caller cannot tell a
    corrupt row from KMS trouble, and replacing the value fixes either."""


class SecretsRateLimitedError(UserSecretsError):
    """Too many opens in the current minute (per purpose, per user or globally)."""

    status_code = status.HTTP_429_TOO_MANY_REQUESTS
    code = "secrets_rate_limited"
    public_message = "Stored keys were used too often. Please wait a minute and try again."


class InvalidSecretError(UserSecretsError):
    """A value or purpose the store refuses (empty, too long, malformed)."""

    status_code = status.HTTP_422_UNPROCESSABLE_CONTENT
    code = "invalid_secret"
    public_message = "That value cannot be stored."


# ---------------------------------------------------------------------------
# Public shapes
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class UserSecretMeta:
    """Everything about a secret except the secret. Times are naive UTC."""

    id: str
    purpose: str
    hint: str | None
    issuer: str | None
    expires_at: datetime | None
    created_at: datetime
    updated_at: datetime
    last_used_at: datetime | None
    uses_today: int


@dataclass
class RewrapReport:
    """What one ``rewrap_all`` pass did."""

    rewrapped: int = 0
    # Replaced by a concurrent save while being re-wrapped: already current.
    skipped: int = 0
    # Refused by KMS (a wrapped key that no longer opens); left as they were.
    failed: int = 0
    remaining: int = 0


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------
def _utcnow() -> datetime:
    """Naive UTC, matching the ``timestamp without time zone`` columns."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _naive_utc(value: datetime | None) -> datetime | None:
    if value is None or value.tzinfo is None:
        return value
    return value.astimezone(timezone.utc).replace(tzinfo=None)


def _scope(purpose: str) -> str:
    return purpose.split(":", 1)[0]


def _audit_fields(user_id: str, purpose: str, secret_id: str | None = None) -> dict[str, Any]:
    """Keyed hashes and the scope only: correlatable, never the purpose's owner or name."""
    fields: dict[str, Any] = {"user_ref": hash_identifier(user_id), "scope": _scope(purpose)}
    if secret_id is not None:
        fields["secret_ref"] = hash_identifier(secret_id)
    return fields


def check_purpose(purpose: str) -> None:
    """Refuse anything but ``<mcp_server|llm_provider>:<owner>:<name>``.

    The database CHECK pins the scope; this pins the whole shape, so a purpose
    built from user input can never smuggle in a wildcard or a newline.
    """
    if not isinstance(purpose, str) or len(purpose) > _MAX_PURPOSE_LENGTH or not _PURPOSE_RE.fullmatch(purpose):
        raise InvalidSecretError("The purpose is not <scope>:<owner>:<name>.")


def _check_prefix(prefix: str) -> None:
    if not isinstance(prefix, str) or len(prefix) > _MAX_PURPOSE_LENGTH or not _PREFIX_RE.fullmatch(prefix):
        raise InvalidSecretError("The purpose prefix must be a scope, then an optional owner, ending in ':'.")


def _check_value(value: str) -> bytes:
    if not isinstance(value, str) or not value:
        raise InvalidSecretError("An empty value cannot be stored.")
    encoded = value.encode("utf-8")
    if len(encoded) > MAX_VALUE_BYTES:
        raise InvalidSecretError("The value is too long.")
    return encoded


def _prefix_matches(prefix: str):
    """``purpose`` starts with ``prefix`` — substr, not LIKE, so no wildcard applies."""
    return func.substr(UserSecretTable.purpose, 1, len(prefix)) == prefix


# ---------------------------------------------------------------------------
# Crypto (synchronous: run the KMS parts in a worker thread)
# ---------------------------------------------------------------------------
def aad(user_id: str, secret_id: str, purpose: str) -> bytes:
    """The value's AES-GCM AAD: (``v1``, user_id, secret_id, purpose), each part
    prefixed by its 4-byte big-endian length so no two tuples encode alike."""
    out = bytearray()
    for part in (_AAD_VERSION, user_id, secret_id, purpose):
        encoded = part.encode("utf-8")
        out += struct.pack(">I", len(encoded)) + encoded
    return bytes(out)


def _key_id() -> str:
    key_id = settings.user_secrets.kms_key_id.strip()
    if not key_id:
        raise SecretsUnavailableError("USER_SECRETS_KMS_KEY_ID is not set.")
    return key_id


def _provider() -> KeyProvider:
    """The KMS provider, refusing the dev ``file`` backend outside development.

    Settings cannot refuse it at boot without stopping sign-in too (the bridge
    must boot with the store unusable), so the refusal is here, on every use.
    """
    try:
        provider = key_factory.get_key_provider()
    except KmsConfigError as exc:
        raise SecretsUnavailableError("No KMS provider is configured.") from exc
    if isinstance(provider, FileKeyProvider) and settings.app.env not in _DEV_ENVS:
        logger.error(
            "user_secrets_file_backend_refused",
            "The dev file key provider is refused for user secrets outside development",
            app_env=settings.app.env,
        )
        raise SecretsUnavailableError("The file key provider is refused outside development.")
    return provider


def _generate_dek() -> tuple[bytes, bytes]:
    """One KMS GenerateDataEncryptionKey: (plaintext DEK, wrapped DEK as stored)."""
    dek, wrapped = _provider().generate_data_key(key_id=_key_id(), purpose=DEK_PURPOSE)
    if len(dek) != _DEK_BYTES:
        raise KmsError("The data key has the wrong length.")
    return dek, wrapped.encode("ascii")


def _unwrap_dek(wrapped: bytes) -> bytes:
    """One KMS Decrypt of a stored wrapped DEK."""
    return _provider().decrypt(key_id=_key_id(), ciphertext_b64=wrapped.decode("ascii"), purpose=DEK_PURPOSE)


def _rewrap_dek(wrapped: bytes) -> bytes:
    """Unwrap a DEK and wrap it again under the key's current version (two KMS calls)."""
    provider = _provider()
    key_id = _key_id()
    dek = provider.decrypt(key_id=key_id, ciphertext_b64=wrapped.decode("ascii"), purpose=DEK_PURPOSE)
    return provider.encrypt(key_id=key_id, plaintext=dek, purpose=DEK_PURPOSE).encode("ascii")


def _seal(dek: bytes, binding: bytes, plaintext: bytes) -> bytes:
    """``nonce(12) || AES-256-GCM(dek, plaintext, binding)`` with a fresh random nonce."""
    nonce = os.urandom(_NONCE_BYTES)
    return nonce + AESGCM(dek).encrypt(nonce, plaintext, binding)


def _open(dek: bytes, binding: bytes, sealed: bytes) -> str:
    """The value, or ``SecretIntegrityError`` when it does not authenticate."""
    if len(sealed) < _NONCE_BYTES + 16:
        raise SecretIntegrityError("The stored value is truncated.")
    try:
        return AESGCM(dek).decrypt(sealed[:_NONCE_BYTES], sealed[_NONCE_BYTES:], binding).decode("utf-8")
    except (InvalidTag, ValueError) as exc:
        # ValueError covers a DEK of the wrong length and a non-UTF-8 payload.
        raise SecretIntegrityError("The stored value does not authenticate.") from exc


async def _kms_call(operation: str, func_: Any, *args: Any) -> Any:
    """Run a blocking KMS operation off the event loop; any KMS failure → unavailable.

    A refusal on unwrap is reported as ``SecretIntegrityError`` (the wrapped key
    itself is bad); anything else as ``SecretsUnavailableError``. The KMS
    message never reaches the caller or the log, only its type.
    """
    try:
        return await asyncio.to_thread(func_, *args)
    except KmsRefusedError as exc:
        logger.warning("user_secrets_kms_refused", "KMS refused a user-secret key operation",
                       operation=operation, error_type=type(exc).__name__)
        if operation == "unwrap":
            raise SecretIntegrityError("KMS refused the stored data key.") from exc
        raise SecretsUnavailableError("KMS refused the operation.") from exc
    except KmsError as exc:
        logger.warning("user_secrets_kms_failed", "A user-secret key operation failed",
                       operation=operation, error_type=type(exc).__name__)
        raise SecretsUnavailableError("KMS is unavailable.") from exc


# ---------------------------------------------------------------------------
# Open limits (Redis)
# ---------------------------------------------------------------------------
class OpenLimiter:
    """Fixed one-minute windows on opens: per (user, purpose), per user, global.

    Plus a count of distinct users opening in the minute: more than
    ``USER_SECRETS_ANOMALY_DISTINCT_USERS`` is unusual here and is logged as
    ``secrets_open_anomaly`` (once a minute), as is every tripped limit. These
    catch bugs and abuse through the app's own paths; a compromised bridge
    process could bypass them (plan 46 §4.2, the honest residual).

    **Fails closed**: with Redis unreachable no secret is opened
    (``SecretsUnavailableError``). Runs cannot stream without Redis anyway, so
    this costs nothing the platform still had.

    A holder with a lazily opened client, so tests point it at their in-process
    Redis (``tests/dialogue_bridge/conftest.py`` ``_REDIS_HOLDERS``).
    """

    _PREFIX = "secrets:open:"
    _TTL_SECONDS = 120

    def __init__(self) -> None:
        self._client: aioredis.Redis | None = None
        self._lock = asyncio.Lock()

    async def _get_client(self) -> aioredis.Redis:
        if self._client is not None:
            return self._client
        async with self._lock:
            if self._client is None:
                self._client = create_redis_client()
        return self._client

    @staticmethod
    def _digest(*parts: str) -> str:
        """A short stable key part, so Redis holds no raw purpose."""
        return hashlib.sha256("\x00".join(parts).encode("utf-8")).hexdigest()[:24]

    async def _anomaly_once(self, client: aioredis.Redis, minute: int, kind: str, **fields: Any) -> None:
        """Log ``secrets_open_anomaly`` at most once per kind per minute."""
        marker = f"{self._PREFIX}anomaly:{kind}:{minute}"
        if await client.set(marker, "1", nx=True, ex=self._TTL_SECONDS):
            logger.warning("secrets_open_anomaly", "Unusual use of stored secrets", kind=kind, **fields)

    async def check(self, user_id: str, purpose: str) -> None:
        """Count one open; raise ``SecretsRateLimitedError`` past any limit."""
        cfg = settings.user_secrets
        minute = int(time.time() // 60)
        user_key = self._digest(user_id)
        keys = (
            f"{self._PREFIX}p:{self._digest(user_id, purpose)}:{minute}",
            f"{self._PREFIX}u:{user_key}:{minute}",
            f"{self._PREFIX}g:{minute}",
        )
        users_key = f"{self._PREFIX}users:{minute}"
        try:
            client = await self._get_client()
            pipe = client.pipeline(transaction=False)
            for key in keys:
                pipe.incr(key)
                pipe.expire(key, self._TTL_SECONDS)
            pipe.sadd(users_key, user_key)
            pipe.expire(users_key, self._TTL_SECONDS)
            pipe.scard(users_key)
            results = await pipe.execute()
            per_purpose, per_user, overall, distinct = results[0], results[2], results[4], results[8]
            if int(distinct) > cfg.anomaly_distinct_users:
                await self._anomaly_once(client, minute, "distinct_users", distinct_users=int(distinct))
            exceeded = None
            if int(per_purpose) > cfg.open_limit_per_purpose:
                exceeded = "per_purpose"
            elif int(per_user) > cfg.open_limit_per_user:
                exceeded = "per_user"
            elif int(overall) > cfg.open_limit_global:
                exceeded = "global"
            if exceeded is not None:
                anomaly_kind = exceeded if exceeded == "global" else f"{exceeded}:{user_key}"
                await self._anomaly_once(client, minute, anomaly_kind, limit=exceeded,
                                         user_ref=hash_identifier(user_id))
        except RedisError as exc:
            logger.warning("user_secrets_limits_unavailable",
                           "Could not count a secret open; refusing it", error_type=type(exc).__name__)
            raise SecretsUnavailableError("The open limits cannot be checked.") from exc
        if exceeded is not None:
            logger.warning("user_secret_open_refused", "A secret open was refused by its rate limit",
                           reason="rate_limited", limit=exceeded, **_audit_fields(user_id, purpose))
            raise SecretsRateLimitedError(f"Open limit exceeded ({exceeded}).")


open_limiter = OpenLimiter()


# ---------------------------------------------------------------------------
# put / read_for_call / remove / list
# ---------------------------------------------------------------------------
async def put(
    db: AsyncSession,
    *,
    user_id: str,
    purpose: str,
    value: str,
    hint: bool = True,
    issuer: str | None = None,
    expires_at: datetime | None = None,
) -> UserSecretMeta:
    """Save (or replace) the user's secret for ``purpose``; the caller commits.

    Always a fresh DEK from KMS and a fresh nonce, a replace included, so an old
    ciphertext and a new one never share a key. The row id is part of the AAD,
    so it is settled before sealing: an existing row keeps its id; a new one is
    inserted with ``ON CONFLICT DO NOTHING`` and, if a concurrent save won the
    race, the value is sealed again for the winner's id and written over it.
    """
    check_purpose(purpose)
    plaintext = _check_value(value)
    if issuer is not None and len(issuer) > _MAX_ISSUER_LENGTH:
        raise InvalidSecretError("The issuer is too long.")
    hint_value = value[-4:] if hint and len(value) >= _HINT_MIN_LENGTH else None
    expires = _naive_utc(expires_at)

    dek, wrapped = await _kms_call("generate", _generate_dek)
    now = _utcnow()
    version = settings.user_secrets.kms_key_version
    fields = {
        "kms_key_version": version, "wrapped_dek": wrapped, "hint": hint_value,
        "issuer": issuer, "expires_at": expires, "updated_at": now,
    }

    existing_id = await db.scalar(
        select(UserSecretTable.id).where(UserSecretTable.user_id == user_id, UserSecretTable.purpose == purpose)
    )
    created = False
    if existing_id is None:
        new_id = gen_uuid()
        dialect_insert = postgres_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
        inserted = await db.scalar(
            dialect_insert(UserSecretTable)
            .values(id=new_id, user_id=user_id, purpose=purpose, created_at=now,
                    value_ciphertext=_seal(dek, aad(user_id, new_id, purpose), plaintext), **fields)
            .on_conflict_do_nothing(index_elements=["user_id", "purpose"])
            .returning(UserSecretTable.id)
        )
        if inserted is not None:
            created, existing_id = True, inserted
        else:
            existing_id = await db.scalar(
                select(UserSecretTable.id).where(UserSecretTable.user_id == user_id, UserSecretTable.purpose == purpose)
            )
            if existing_id is None:  # removed again between the two statements
                raise SecretsUnavailableError("The secret changed while it was being saved.")
    if not created:
        await db.execute(
            update(UserSecretTable)
            .where(UserSecretTable.id == existing_id)
            .values(value_ciphertext=_seal(dek, aad(user_id, existing_id, purpose), plaintext), **fields)
        )
    del dek

    logger.info(
        "user_secret_created" if created else "user_secret_replaced",
        "A secret was saved" if created else "A secret was replaced",
        **_audit_fields(user_id, purpose, existing_id),
    )
    meta = await _meta_rows(db, UserSecretTable.id == existing_id)
    return meta[0]


async def read_for_call(
    db: AsyncSession,
    *,
    user_id: str,
    purpose: str,
    reason: str,
    run_id: str | None = None,
) -> str | None:
    """The plaintext value for one outgoing call, or ``None`` when none is stored.

    Rate-limited before KMS is asked; every open is counted in
    ``user_secret_usage`` in the background (``_record_use``). Keep the
    returned value in memory for the one call only: never in Redis, a run
    config, a task row, a log or a trace.
    """
    check_purpose(purpose)
    if reason not in REASONS:
        raise ValueError(f"Unknown open reason {reason!r}.")
    row = (
        await db.execute(
            select(UserSecretTable.id, UserSecretTable.wrapped_dek, UserSecretTable.value_ciphertext,
                   UserSecretTable.last_used_at)
            .where(UserSecretTable.user_id == user_id, UserSecretTable.purpose == purpose)
        )
    ).first()
    if row is None:
        return None
    await open_limiter.check(user_id, purpose)
    try:
        dek = await _kms_call("unwrap", _unwrap_dek, row.wrapped_dek)
        value = _open(dek, aad(user_id, row.id, purpose), row.value_ciphertext)
    except SecretIntegrityError:
        logger.warning("user_secret_open_refused", "A stored secret did not authenticate",
                       reason="integrity", open_reason=reason, **_audit_fields(user_id, purpose, row.id))
        raise
    del dek
    task = asyncio.create_task(_record_use(row.id, row.last_used_at))
    _usage_writes.add(task)
    task.add_done_callback(_usage_writes.discard)
    if reason == "validate":
        logger.info("user_secret_validated", "A secret was opened to validate it",
                    run_ref=hash_identifier(run_id) if run_id else None, **_audit_fields(user_id, purpose, row.id))
    return value


#: Use-count writes in flight; held so the event loop does not drop them.
_usage_writes: set[asyncio.Task[None]] = set()


async def drain_usage_writes() -> None:
    """Wait for the use counts already scheduled (tests, and an orderly shutdown)."""
    if _usage_writes:
        await asyncio.gather(*list(_usage_writes), return_exceptions=True)


async def _record_use(secret_id: str, last_used_at: Optional[datetime]) -> None:
    """Add one to today's count; move ``last_used_at`` at most once a minute.

    Its own short transaction, started as a background task rather than
    awaited: a caller that opens a secret inside the transaction that just
    saved it still holds that row, and an awaited write would wait on the
    caller forever. Best effort: a database hiccup costs one count, not the call.
    """
    now = _utcnow()
    try:
        async with SessionLocal() as session:
            dialect_insert = postgres_insert if session.get_bind().dialect.name == "postgresql" else sqlite_insert
            statement = dialect_insert(UserSecretUsageTable).values(secret_id=secret_id, day=now.date(), uses=1)
            await session.execute(
                statement.on_conflict_do_update(
                    index_elements=["secret_id", "day"],
                    set_={"uses": UserSecretUsageTable.uses + statement.excluded.uses},
                )
            )
            if last_used_at is None or now - last_used_at >= _LAST_USED_GRANULARITY:
                await session.execute(
                    update(UserSecretTable)
                    .where(
                        UserSecretTable.id == secret_id,
                        (UserSecretTable.last_used_at.is_(None))
                        | (UserSecretTable.last_used_at <= now - _LAST_USED_GRANULARITY),
                    )
                    .values(last_used_at=now)
                )
            await session.commit()
    except SQLAlchemyError as exc:
        logger.warning("user_secret_usage_not_recorded", "Could not count a secret open",
                       secret_ref=hash_identifier(secret_id), error_type=type(exc).__name__)


async def remove(db: AsyncSession, *, user_id: str, purpose: str) -> bool:
    """Delete one secret (and its use counts); the caller commits. Removing the
    row erases its wrapped DEK — the value is then unrecoverable from live data."""
    check_purpose(purpose)
    secret_id = await db.scalar(
        select(UserSecretTable.id).where(UserSecretTable.user_id == user_id, UserSecretTable.purpose == purpose)
    )
    if secret_id is None:
        return False
    await _delete_ids(db, [secret_id])
    logger.info("user_secret_deleted", "A secret was deleted", **_audit_fields(user_id, purpose, secret_id))
    return True


async def remove_prefix(db: AsyncSession, *, user_id: str, purpose_prefix: str) -> int:
    """Delete every secret of the user whose purpose starts with ``purpose_prefix``
    (e.g. ``mcp_server:r-notion:`` when a server is removed); the caller commits."""
    _check_prefix(purpose_prefix)
    ids = list(
        (
            await db.execute(
                select(UserSecretTable.id).where(UserSecretTable.user_id == user_id, _prefix_matches(purpose_prefix))
            )
        ).scalars()
    )
    if ids:
        await _delete_ids(db, ids)
        logger.info("user_secret_deleted", "Secrets were deleted", count=len(ids),
                    **_audit_fields(user_id, purpose_prefix))
    return len(ids)


async def purge_user(db: AsyncSession, *, user_id: str) -> int:
    """Delete every secret the user holds — the account purge (plan 32); the caller commits."""
    ids = list((await db.execute(select(UserSecretTable.id).where(UserSecretTable.user_id == user_id))).scalars())
    if ids:
        await _delete_ids(db, ids)
        logger.info("user_secrets_purged", "Every secret of an account was deleted",
                    user_ref=hash_identifier(user_id), count=len(ids))
    return len(ids)


async def _delete_ids(db: AsyncSession, ids: list[str]) -> None:
    """Use counts first, then the secrets: explicit rather than left to the
    cascade, so it holds wherever foreign keys are not enforced (the test sqlite)."""
    await db.execute(delete(UserSecretUsageTable).where(UserSecretUsageTable.secret_id.in_(ids)))
    await db.execute(delete(UserSecretTable).where(UserSecretTable.id.in_(ids)))


async def list_meta(db: AsyncSession, *, user_id: str, purpose_prefix: str | None = None) -> list[UserSecretMeta]:
    """The user's secrets without their values, by purpose; optionally one prefix only.

    Never selects a ciphertext column. Whether the hint and dates may be shown
    (the fresh sign-in window) is the caller's decision.
    """
    where = [UserSecretTable.user_id == user_id]
    if purpose_prefix is not None:
        _check_prefix(purpose_prefix)
        where.append(_prefix_matches(purpose_prefix))
    return await _meta_rows(db, *where)


async def _meta_rows(db: AsyncSession, *where: Any) -> list[UserSecretMeta]:
    today = _utcnow().date()
    rows = (
        await db.execute(
            select(
                UserSecretTable.id, UserSecretTable.purpose, UserSecretTable.hint, UserSecretTable.issuer,
                UserSecretTable.expires_at, UserSecretTable.created_at, UserSecretTable.updated_at,
                UserSecretTable.last_used_at, func.coalesce(UserSecretUsageTable.uses, 0).label("uses_today"),
            )
            .outerjoin(
                UserSecretUsageTable,
                and_(UserSecretUsageTable.secret_id == UserSecretTable.id, UserSecretUsageTable.day == today),
            )
            .where(*where)
            .order_by(UserSecretTable.purpose)
            .limit(_LIST_LIMIT)
        )
    ).all()
    return [
        UserSecretMeta(
            id=row.id, purpose=row.purpose, hint=row.hint, issuer=row.issuer, expires_at=row.expires_at,
            created_at=row.created_at, updated_at=row.updated_at, last_used_at=row.last_used_at,
            uses_today=int(row.uses_today or 0),
        )
        for row in rows
    ]


# ---------------------------------------------------------------------------
# Data export (plan 27)
# ---------------------------------------------------------------------------
async def export_rows(
    user_id: str, *, page_rows: int, session_factory: Callable[[], AsyncSession]
) -> AsyncIterator[dict[str, Any]]:
    """The user's secrets for "Export my data": purposes, hints, dates, daily use
    counts. **Never a value, a wrapped key or a ciphertext** — those columns are
    not even selected. Keyset pages by id, one short session per page, opened
    from the exporter's own ``session_factory`` so the export reads one database
    wiring throughout."""
    after: Optional[str] = None
    while True:
        query = (
            select(
                UserSecretTable.id, UserSecretTable.purpose, UserSecretTable.hint, UserSecretTable.issuer,
                UserSecretTable.expires_at, UserSecretTable.created_at, UserSecretTable.updated_at,
                UserSecretTable.last_used_at,
            )
            .where(UserSecretTable.user_id == user_id)
            .order_by(UserSecretTable.id)
            .limit(page_rows)
        )
        if after is not None:
            query = query.where(UserSecretTable.id > after)
        async with session_factory() as session:
            rows = [dict(row._mapping) for row in (await session.execute(query)).all()]
            usage: dict[str, list[dict[str, Any]]] = {}
            if rows:
                for secret_id, day, uses in (
                    await session.execute(
                        select(UserSecretUsageTable.secret_id, UserSecretUsageTable.day, UserSecretUsageTable.uses)
                        .where(UserSecretUsageTable.secret_id.in_([row["id"] for row in rows]))
                        .order_by(UserSecretUsageTable.secret_id, UserSecretUsageTable.day)
                    )
                ).all():
                    usage.setdefault(secret_id, []).append({"day": day, "uses": uses})
        for row in rows:
            yield {**row, "daily_uses": usage.get(row["id"], [])}
        if len(rows) < page_rows:
            return
        after = rows[-1]["id"]


# ---------------------------------------------------------------------------
# Re-wrap after a key rotation, and usage retention
# ---------------------------------------------------------------------------
async def needs_rewrap() -> bool:
    """Whether any row still carries a key-version label other than the current one."""
    current = settings.user_secrets.kms_key_version
    async with SessionLocal() as session:
        return bool(
            await session.scalar(select(exists().where(UserSecretTable.kms_key_version != current)))
        )


async def rewrap_all(*, batch_size: int | None = None, stop_event: asyncio.Event | None = None) -> RewrapReport:
    """Move every row onto the current key version, a batch at a time. Values are never opened.

    Each batch is read, re-wrapped through KMS with no transaction open, then
    written in one short transaction as a compare-and-set on the old wrapped
    key: a row saved again meanwhile (already on the current version) is left
    alone. A crash mid-batch leaves the batch on the old label, so the next
    pass simply does it again — the old version still opens it. A row KMS
    refuses is logged and left; KMS unreachable raises ``SecretsUnavailableError``.
    """
    size = batch_size or settings.user_secrets.rewrap_batch
    current = settings.user_secrets.kms_key_version
    report = RewrapReport()
    after: Optional[str] = None
    while stop_event is None or not stop_event.is_set():
        query = (
            select(UserSecretTable.id, UserSecretTable.wrapped_dek)
            .where(UserSecretTable.kms_key_version != current)
            .order_by(UserSecretTable.id)
            .limit(size)
        )
        if after is not None:
            query = query.where(UserSecretTable.id > after)
        async with SessionLocal() as session:
            rows = (await session.execute(query)).all()
        if not rows:
            break
        rewrapped: list[tuple[str, bytes, bytes]] = []
        for row in rows:
            try:
                new_wrapped = await asyncio.to_thread(_rewrap_dek, row.wrapped_dek)
            except KmsRefusedError:
                # This one row's wrapped key no longer opens; the rest go on.
                report.failed += 1
                logger.error("user_secret_rewrap_refused", "KMS refused to re-wrap a secret's data key",
                             secret_ref=hash_identifier(row.id))
                continue
            except KmsError as exc:
                raise SecretsUnavailableError("KMS is unavailable for the re-wrap.") from exc
            rewrapped.append((row.id, row.wrapped_dek, new_wrapped))
        async with SessionLocal() as session:
            for secret_id, old_wrapped, new_wrapped in rewrapped:
                result = await session.execute(
                    update(UserSecretTable)
                    .where(UserSecretTable.id == secret_id, UserSecretTable.wrapped_dek == old_wrapped)
                    .values(wrapped_dek=new_wrapped, kms_key_version=current)
                )
                if result.rowcount:
                    report.rewrapped += 1
                else:
                    report.skipped += 1
            await session.commit()
        after = rows[-1].id
        logger.info("user_secrets_rewrap_progress", "Re-wrapped a batch of secret data keys",
                    batch=len(rows), rewrapped=report.rewrapped, skipped=report.skipped, failed=report.failed)
    async with SessionLocal() as session:
        report.remaining = int(
            await session.scalar(
                select(func.count()).select_from(UserSecretTable).where(UserSecretTable.kms_key_version != current)
            )
            or 0
        )
    logger.info("user_secrets_rewrap_progress", "Re-wrap pass finished", done=True,
                rewrapped=report.rewrapped, skipped=report.skipped, failed=report.failed, remaining=report.remaining)
    return report


async def prune_usage() -> int:
    """Delete daily use counts older than ``USER_SECRETS_USAGE_RETENTION_DAYS``."""
    cutoff: date = _utcnow().date() - timedelta(days=settings.user_secrets.usage_retention_days)
    async with SessionLocal() as session:
        result = await session.execute(delete(UserSecretUsageTable).where(UserSecretUsageTable.day < cutoff))
        await session.commit()
    return result.rowcount or 0


#: How long the maintenance loop sleeps between passes, and after a failed one.
_MAINTENANCE_INTERVAL_SECONDS = 24 * 3600
_MAINTENANCE_RETRY_SECONDS = 300


async def run_user_secrets_maintenance(stop_event: asyncio.Event) -> None:
    """Background loop (bridge lifespan): prune old use counts, re-wrap when needed.

    At boot and then daily. The re-wrap runs only when a row carries an old
    key-version label (one indexed EXISTS) and the store is configured, so on a
    normal day this is two cheap statements. A failed pass is retried after a
    few minutes; the loop never dies on an error.
    """
    while not stop_event.is_set():
        wait = _MAINTENANCE_INTERVAL_SECONDS
        try:
            pruned = await prune_usage()
            if pruned:
                logger.info("user_secret_usage_pruned", "Pruned old secret use counts", rows=pruned)
            if settings.user_secrets.kms_key_id.strip() and await needs_rewrap():
                logger.info("user_secrets_rewrap_started", "Re-wrapping secret data keys onto the current key version",
                            key_version_label=settings.user_secrets.kms_key_version)
                report = await rewrap_all(stop_event=stop_event)
                if report.remaining:
                    wait = _MAINTENANCE_RETRY_SECONDS
        except SecretsUnavailableError as exc:
            logger.warning("user_secrets_maintenance_kms_unavailable",
                           "Secret maintenance could not reach KMS; retrying later", error_type=type(exc).__name__)
            wait = _MAINTENANCE_RETRY_SECONDS
        except SQLAlchemyError as exc:
            logger.warning("user_secrets_maintenance_db_failed",
                           "Secret maintenance could not reach the database; retrying later",
                           error_type=type(exc).__name__)
            wait = _MAINTENANCE_RETRY_SECONDS
        except Exception:
            # A background loop that dies stops every future re-wrap silently —
            # far worse than one logged failure (the account purger does the same).
            logger.error("user_secrets_maintenance_unexpected_error",
                         "Unexpected error in secret maintenance", exc_info=True)
            wait = _MAINTENANCE_RETRY_SECONDS
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=wait)
        except asyncio.TimeoutError:
            pass


__all__ = [
    "DEK_PURPOSE",
    "MAX_VALUE_BYTES",
    "REASONS",
    "InvalidSecretError",
    "OpenLimiter",
    "RewrapReport",
    "SecretIntegrityError",
    "SecretsRateLimitedError",
    "SecretsUnavailableError",
    "UserSecretMeta",
    "UserSecretsError",
    "aad",
    "check_purpose",
    "drain_usage_writes",
    "export_rows",
    "list_meta",
    "needs_rewrap",
    "open_limiter",
    "prune_usage",
    "purge_user",
    "put",
    "read_for_call",
    "remove",
    "remove_prefix",
    "rewrap_all",
    "run_user_secrets_maintenance",
]
