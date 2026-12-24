"""Opaque keyset cursors for the paged lists (the usage and "my files" lists).

A cursor is the last row's sort value and id as URL-safe base64 JSON. It is not
signed: it only narrows the caller's own, already-scoped rows, so a forged one
can do no more than page their own list oddly. Every field is still validated,
so a malformed cursor is a 400, never a query error.
"""
from __future__ import annotations

import base64
import binascii
import json
import re
from typing import Any

from fastapi import HTTPException, status

_ROW_ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_MAX_CURSOR_LENGTH = 512


def invalid_cursor() -> HTTPException:
    return HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid cursor.")


def encode_cursor(row_id: str, **fields: Any) -> str:
    """The cursor that continues after ``row_id``; ``fields`` hold the sort value."""
    raw = json.dumps({**fields, "i": row_id}, separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> tuple[str, dict[str, Any]]:
    """``(row id, the cursor's fields)``. The caller checks the type of its own fields."""
    if len(cursor) > _MAX_CURSOR_LENGTH:
        raise invalid_cursor()
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (binascii.Error, ValueError) as exc:
        raise invalid_cursor() from exc
    if not isinstance(data, dict):
        raise invalid_cursor()
    row_id = data.get("i")
    if not isinstance(row_id, str) or not _ROW_ID.match(row_id):
        raise invalid_cursor()
    return row_id, data


__all__ = ["decode_cursor", "encode_cursor", "invalid_cursor"]
