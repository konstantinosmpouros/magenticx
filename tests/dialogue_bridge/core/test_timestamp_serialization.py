from __future__ import annotations

from datetime import datetime, timezone, timedelta

import pytest
from pydantic import BaseModel

from schema import UTCDateTime


class _M(BaseModel):
    ts: UTCDateTime
    maybe: UTCDateTime | None = None


@pytest.mark.parametrize(
    ("ts", "expected"),
    [
        (datetime(2026, 6, 27, 1, 33, 2), "2026-06-27T01:33:02Z"),
        (datetime(2026, 6, 27, 1, 33, 2, 123456), "2026-06-27T01:33:02.123456Z"),
        (datetime(2026, 6, 27, 4, 33, 2, tzinfo=timezone(timedelta(hours=3))), "2026-06-27T01:33:02Z"),
    ],
    ids=["naive-serializes-as-utc-z", "naive-keeps-microseconds", "offset-aware-normalized-to-utc-z"],
)
def test_datetime_serializes_as_utc_z(ts, expected):
    assert _M(ts=ts).model_dump(mode="json")["ts"] == expected


def test_none_stays_none():
    assert _M(ts=datetime(2026, 6, 27, 1, 33, 2)).model_dump(mode="json")["maybe"] is None


def test_python_mode_keeps_datetime_object():
    # when_used="json" → python-mode dumps keep the datetime for internal callers
    out = _M(ts=datetime(2026, 6, 27, 1, 33, 2)).model_dump(mode="python")["ts"]
    assert isinstance(out, datetime)
