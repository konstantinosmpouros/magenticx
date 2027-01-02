"""How exported values are written: JSON lines with UTC timestamps, and archive paths."""
from __future__ import annotations

import json
from datetime import date, datetime, timezone
from typing import Any, Optional

from utils.zip_stream import safe_file_name


def _json_default(value: Any) -> Any:
    if isinstance(value, datetime):
        # Every timestamp column is naive UTC; say so in the value itself.
        return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    raise TypeError(f"not JSON serialisable: {type(value).__name__}")


def _json_line(row: dict[str, Any]) -> bytes:
    return (json.dumps(row, ensure_ascii=False, separators=(",", ":"), default=_json_default) + "\n").encode("utf-8")


def problem_picture_path(report_id: str) -> str:
    """Where a problem report's picture is in the archive."""
    return f"account/problem_reports/{report_id}.webp"


def attachment_archive_path(attachment_id: str, file_name: Optional[str]) -> str:
    """Where an attachment's bytes sit in the archive. One folder per attachment
    keeps two files with the same name apart."""
    return f"attachments/{attachment_id}/{safe_file_name(file_name)}"

