"""Reporting a problem with the product.

Pinned: what is refused and with which code; a picture is written anew without
its metadata; a plain load leaves the picture; the log never has the words.
"""
from __future__ import annotations

import base64
import io
import logging

import pytest
from PIL import Image
from redis_fastapi.ratelimit_backend import RateLimitBackend
from sqlalchemy import select

from core.database import ProblemReportTable
from core.settings import settings

WORDS = "The send button does nothing"


def _image(fmt: str = "PNG", size=(640, 480), exif: bool = False) -> bytes:
    out = io.BytesIO()
    extra = {}
    if exif:
        data = Image.Exif()
        data[0x010F] = "SecretCam"
        extra["exif"] = data.tobytes()
    Image.new("RGB", size, (200, 30, 90)).save(out, format=fmt, **extra)
    return out.getvalue()


def _picture(raw: bytes, mime: str = "image/png") -> dict:
    return {"name": "screen.png", "mime": mime, "data": base64.b64encode(raw).decode()}


def _body(**changes) -> dict:
    return {"words": WORDS, "source": "web", "version": "v1.3.110", "device": "Chrome 143, Windows 11",
            "picture": None, **changes}


@pytest.fixture
def stored(session_factory):
    async def read() -> list[ProblemReportTable]:
        async with session_factory() as db:
            return list((await db.scalars(select(ProblemReportTable).order_by(ProblemReportTable.created_at))).all())
    return read


# --- sending one ------------------------------------------------------------------
async def test_a_report_is_kept_as_it_was_said(client, seeded_user, stored):
    answer = await client.post(f"/v1/problems/{seeded_user.id}", json=_body(words=f"  {WORDS}\n"))
    assert answer.status_code == 201, answer.text
    [row] = await stored()
    assert answer.json() == {"id": row.id}
    assert (row.user_id, row.words, row.source, row.version, row.device, row.picture_mime) == (
        seeded_user.id, WORDS, "web", "v1.3.110", "Chrome 143, Windows 11", None)


@pytest.mark.parametrize("changes", [
    {"words": "   "}, {"words": "x" * 2001}, {"words": "a\x00b"}, {"source": "phone"}, {"version": "x" * 41},
    {"device": "x" * 201}, {"conversation_id": "c1"}, {"picture": {"name": "a.gif", "mime": "image/gif", "data": "R0lG"}},
])
async def test_what_does_not_fit_is_refused(client, seeded_user, stored, changes):
    assert (await client.post(f"/v1/problems/{seeded_user.id}", json=_body(**changes))).status_code == 422
    assert await stored() == []


async def test_the_words_are_trimmed_before_they_are_counted(client, seeded_user):
    body = _body(source="app", words=" " * 50 + "x" * 2000 + " " * 50)
    assert (await client.post(f"/v1/problems/{seeded_user.id}", json=body)).status_code == 201


@pytest.mark.parametrize(("fmt", "mime"), [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp")])
async def test_a_picture_is_written_anew_without_its_metadata(client, seeded_user, session_factory, fmt, mime):
    raw = _image(fmt, size=(3000, 1500), exif=True)
    assert b"SecretCam" in raw
    answer = await client.post(f"/v1/problems/{seeded_user.id}", json=_body(picture=_picture(raw, mime)))
    assert answer.status_code == 201, answer.text
    async with session_factory() as db:
        kept, kept_mime = (await db.execute(select(ProblemReportTable.picture, ProblemReportTable.picture_mime))).one()
    assert b"SecretCam" not in kept and kept_mime == "image/webp"
    with Image.open(io.BytesIO(kept)) as image:
        assert (image.format, image.size) == ("WEBP", (2000, 1000))


@pytest.mark.parametrize("data", [
    "not base64!", "data:image/png;base64,iVBORw0KGgo=", base64.b64encode(b"%PDF-1.7 no picture").decode(),
    base64.b64encode(_image("GIF")).decode(), base64.b64encode(_image()[:200]).decode(),
])
async def test_a_broken_or_other_picture_is_refused(client, seeded_user, stored, data):
    body = _body(picture={"name": "a.png", "mime": "image/png", "data": data})
    assert (await client.post(f"/v1/problems/{seeded_user.id}", json=body)).status_code == 422
    assert await stored() == []


async def test_a_picture_above_the_limit_is_refused_before_it_is_decoded(client, seeded_user, stored, monkeypatch):
    limit = settings.problem_report.picture_max_bytes
    assert limit == 5 * 1024 * 1024
    # No picture at all: above the limit its bytes are not looked at, at the limit they are.
    for size, code in ((limit + 1, 413), (limit, 422)):
        body = _body(picture=_picture(b"\x01" * size))
        assert (await client.post(f"/v1/problems/{seeded_user.id}", json=body)).status_code == code
    monkeypatch.setattr(settings.problem_report, "picture_max_pixels", 1000)
    assert (await client.post(f"/v1/problems/{seeded_user.id}", json=_body(picture=_picture(_image())))).status_code == 422
    assert await stored() == []


async def test_ten_an_hour_and_then_a_time_to_wait(client, seeded_user, monkeypatch):
    counted: dict[str, int] = {}

    async def count(_self, key, *, cost, limit, window):
        """The counter the in-process Redis cannot run: it has no scripts."""
        taken = cost if counted.get(key, 0) + cost <= limit else 0
        counted[key] = counted.get(key, 0) + taken
        return counted[key], taken, window * 1000

    monkeypatch.setattr(RateLimitBackend, "_eval_window_counter", count)
    codes = [(await client.post(f"/v1/problems/{seeded_user.id}", json=_body())).status_code for _ in range(10)]
    assert codes == [201] * 10
    refused = await client.post(f"/v1/problems/{seeded_user.id}", json=_body())
    assert (refused.status_code, refused.headers["retry-after"]) == (429, "3600")


async def test_the_log_has_the_id_and_sizes_and_never_the_words(client, seeded_user, caplog):
    with caplog.at_level(logging.INFO):
        report_id = (await client.post(f"/v1/problems/{seeded_user.id}", json=_body())).json()["id"]
        await client.post(f"/v1/problems/{seeded_user.id}", json=_body(source="phone"))
    logged = "".join(str(record.__dict__) for record in caplog.records)
    assert report_id in logged and "request_validation_failed" in logged and WORDS not in logged


async def test_a_plain_load_of_a_report_leaves_its_picture(client, seeded_user, stored):
    await client.post(f"/v1/problems/{seeded_user.id}", json=_body(picture=_picture(_image())))
    [row] = await stored()
    assert "picture" not in row.__dict__
