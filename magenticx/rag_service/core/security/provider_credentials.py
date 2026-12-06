"""The caller's provider keys for one request (plan 47): ``X-Provider-Credentials``.

The bridge opens a user's key from its secrets store and the agents service
forwards it in this header, a JSON object ``{"<provider id>": "<api key>"}``.
Retrieval needs the ``openai`` key (the collections are OpenAI embeddings); a
missing one is ``428 provider_key_missing``. The value is never logged, never
echoed in an error, and lives only for the request.
"""
import json
from typing import Any

from fastapi import HTTPException, Request, status
from pydantic import SecretStr

PROVIDER_CREDENTIALS_HEADER = "X-Provider-Credentials"
#: Bounds on the header: a handful of providers, each with a short key.
_MAX_HEADER_BYTES = 16 * 1024
_MAX_KEY_CHARS = 1024


def _missing(provider: str) -> HTTPException:
    """``428 provider_key_missing`` for ``provider``."""
    return HTTPException(status_code=status.HTTP_428_PRECONDITION_REQUIRED,
                         detail={"code": "provider_key_missing", "providers": [provider]})


def _invalid() -> HTTPException:
    """``422 provider_credentials_invalid``, never quoting the header."""
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": "provider_credentials_invalid", "message": "The provider credentials header is malformed."},
    )


def provider_key(request: Request, provider: str) -> SecretStr:
    """The caller's key for ``provider``: 428 when absent, 422 (without the content) when malformed."""
    raw = request.headers.get(PROVIDER_CREDENTIALS_HEADER)
    if raw is None or not raw.strip():
        raise _missing(provider)
    if len(raw.encode("utf-8")) > _MAX_HEADER_BYTES:
        raise _invalid()
    try:
        data: Any = json.loads(raw)
    except ValueError:
        raise _invalid() from None
    if not isinstance(data, dict):
        raise _invalid()
    value = data.get(provider)
    if value is None:
        raise _missing(provider)
    if (
        not isinstance(value, str)
        or not value
        or len(value) > _MAX_KEY_CHARS
        or any(ch.isspace() or ord(ch) < 32 for ch in value)
    ):
        raise _invalid()
    return SecretStr(value)


async def openai_key(request: Request) -> SecretStr:
    """Dependency: the caller's OpenAI key (``/retrieve``)."""
    return provider_key(request, "openai")
