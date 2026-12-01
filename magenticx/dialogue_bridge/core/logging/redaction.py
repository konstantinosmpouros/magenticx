from __future__ import annotations

import hashlib
import hmac
import re
import uuid
from typing import Any

from core.settings import settings

_SENSITIVE_FIELD_TOKENS = (
    "password",
    "token",
    "authorization",
    "cookie",
    "secret",
    "csrf",
    "datab64",
    "data_b64",
    # API keys under any spelling: api_key, x-api-key, tavilyApiKey (plan 46).
    "api_key",
    "api-key",
    "apikey",
)
# Exact field names that carry a credential without saying so (plan 46): the
# provider-credentials header, an MCP server's custom header value and the
# `${VARIABLE}` values of an mcp.json.
_SENSITIVE_FIELD_NAMES = frozenset({
    "x-provider-credentials",
    "custom_header_value",
    "variables",
})
# Credentials recognised by their shape, wherever they appear in a logged string
# (plan 46): OpenAI / Anthropic keys, Google API keys, GitHub tokens, Slack
# tokens, Tavily keys. Bearer tokens keep the word "Bearer" so the line still
# reads. Each pattern needs a long tail, so ordinary words never match.
_SECRET_VALUE_RE = re.compile(
    r"\bsk-ant-[A-Za-z0-9_\-]{8,}"
    r"|\bsk-[A-Za-z0-9_\-]{16,}"
    r"|\bAIza[0-9A-Za-z_\-]{30,}"
    r"|\bgh[pousr]_[A-Za-z0-9]{20,}"
    r"|\bgithub_pat_[A-Za-z0-9_]{20,}"
    r"|\bxox[abprs]-[A-Za-z0-9-]{10,}"
    r"|\btvly-[A-Za-z0-9_\-]{16,}"
)
_BEARER_RE = re.compile(r"\b(bearer)\s+[A-Za-z0-9._~+/=\-]{8,}", re.IGNORECASE)
_DROP_FIELD_NAMES = {
    "username",
    "title",
    "file_name",
    "filename",
    "message_content",
    "content",
    "history",
    "messages",
    "prompt",
    "completion",
    "query",
    "answer",
    "text",
    "input",
    "output",
    "delta",
    "chunk",
    "sql",
    "page_content",
    "documents",
}
_HASHED_CONTEXT_FIELDS = {"client_ip"}
# Values that represent "no identifier" — logged as-is, never hashed.
_BLANK_IDENTIFIERS = (None, "", "-", "no-session", "anonymous")
_MAX_STRING_LENGTH = 256
_HASH_RE = re.compile(r"h:[0-9a-f]{16}")


def _should_hash_field(key: str) -> bool:
    k = key.lower()
    # Only client_ip is hashed (it's a real IP). user_id / session_id are logged
    # RAW so the logs correlate directly with the database.
    return k == "client_ip"


def _is_sensitive_key(key: str) -> bool:
    lowered = key.lower()
    return lowered in _SENSITIVE_FIELD_NAMES or any(token in lowered for token in _SENSITIVE_FIELD_TOKENS)


def _should_drop_key(key: str) -> bool:
    lowered = key.lower()
    return lowered in _DROP_FIELD_NAMES


_URL_CREDENTIALS_RE = re.compile(r"(?P<scheme>[a-zA-Z][a-zA-Z0-9+.\-]*://)(?P<user>[^:/?#\s@]+):(?P<secret>[^@/?#\s]+)@")


def scrub_url_credentials(text: str) -> str:
    """Mask ``user:password@`` in any URL inside a free-text blob.

    The key-based rules above cannot help here: this is for *values* we log
    verbatim — subprocess output, driver error messages — where a connection
    string may be embedded mid-sentence. Used before logging alembic's output,
    since a SQLAlchemy/driver error can echo the DATABASE_URL and the password
    is injected from a Docker secret at settings load.
    """
    return _URL_CREDENTIALS_RE.sub(lambda m: f"{m.group('scheme')}{m.group('user')}:***@", text)


def scrub_secret_values(text: str) -> str:
    """Mask credentials recognised by their shape (``sk-…``, ``ghp_…``, ``Bearer …``).

    The key-based rules cannot catch a key pasted into a free-text value — an
    error message, a URL, a header echoed by a library — so every logged string
    passes through this before it is truncated (truncating first could leave a
    recognisable head of a key behind).
    """
    return _BEARER_RE.sub(r"\1 [REDACTED]", _SECRET_VALUE_RE.sub("[REDACTED]", text))


def _truncate_string(value: str) -> str:
    value = scrub_secret_values(value)
    if len(value) > _MAX_STRING_LENGTH:
        return value[:_MAX_STRING_LENGTH] + "...<truncated>"
    return value


def _is_hashed(value: Any) -> bool:
    return isinstance(value, str) and bool(_HASH_RE.fullmatch(value))


def _stable_hash(value: Any) -> str:
    key = settings.logging.redaction_secret.get_secret_value().encode("utf-8")
    digest = hmac.new(key, str(value).encode("utf-8"), hashlib.sha256).hexdigest()
    return f"h:{digest[:16]}"


def _hash_identifier(value: Any) -> str:
    # Idempotent: a value already in canonical h:<16hex> form (e.g. a session
    # hash forwarded from a peer service) is passed through, so the same id
    # yields the same token across services. The match is strict — an
    # "h:"-prefixed value with any other char is re-hashed, so a forged header
    # cannot ride the passthrough to inject into the logs.
    return value if _is_hashed(value) else _stable_hash(value)


def hash_identifier(value: Any) -> str:
    """The keyed hash the logs use for ids (``h:<16 hex>``), for records kept outside them.

    A record that must correlate with the logs but must not hold the raw id —
    the account-deletion record outlives its user (plan 32) — stores this. Keyed
    with the log-redaction secret, so it cannot be reversed or recomputed
    without it.
    """
    return _hash_identifier(value)


def sanitize_context_value(key: str, value: Any) -> Any:
    if value is None:
        return None
    if key in _HASHED_CONTEXT_FIELDS and value not in _BLANK_IDENTIFIERS:
        return _hash_identifier(value)
    return sanitize_for_logging(value, key=key)


def sanitize_for_logging(value: Any, *, key: str | None = None) -> Any:
    if key and _should_drop_key(key):
        return "[OMITTED]"

    if key and _should_hash_field(key) and value not in _BLANK_IDENTIFIERS:
        return _hash_identifier(value)

    if key and _is_sensitive_key(key):
        return "[REDACTED]"

    if isinstance(value, dict):
        return {
            str(k): sanitized
            for k, v in value.items()
            if (sanitized := sanitize_for_logging(v, key=str(k))) not in (None, "", {}, [], "[OMITTED]")
        }

    if isinstance(value, (list, tuple, set)):
        return [
            sanitized
            for item in value
            if (sanitized := sanitize_for_logging(item)) not in (None, "", {}, [], "[OMITTED]")
        ]

    if isinstance(value, bytes):
        return f"<bytes:{len(value)}>"

    if isinstance(value, str):
        return _truncate_string(value)

    if value is None or isinstance(value, (bool, int, float)):
        return value

    return _truncate_string(str(value))


_REQUEST_ID_RE = re.compile(r"[A-Za-z0-9._-]{1,128}")


def sanitize_request_id(raw: str | None) -> str:
    # The inbound X-Request-ID is attacker-controllable; an unbounded value with
    # newlines or the "|" console delimiter would be a log-injection vector. Reject
    # anything that isn't a bounded id-safe token and mint a fresh server-side id.
    # Correlation only — never an auth/authz input.
    if raw:
        candidate = raw.strip()
        if _REQUEST_ID_RE.fullmatch(candidate):
            return candidate
    return str(uuid.uuid4())
