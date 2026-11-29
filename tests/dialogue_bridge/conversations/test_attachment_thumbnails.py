"""GET /v1/attachments/thumbnail/{user_id}/{attachment_id} — the Artifacts
page's card previews, rendered by the bridge.

The database, the owner join and Pillow are real. Pinned:

* owner-checked like the download: another user's attachment, or an unknown
  one, is a 404;
* ``kind=image``: PNG / JPEG / WebP / GIF (first frame) become a WebP whose
  longest edge is the clamped ``w``, never upscaled, turned by its EXIF
  orientation, with no metadata left; SVG is a 415 whether named or only
  labelled so; bytes that are not one of the four formats are a 415; too many
  pixels (checked from the header) or too many bytes are a 413 — the bytes
  counted even when the stored size understates them;
* ``kind=text``: the first 2,048 bytes, cut at a UTF-8 boundary, as
  ``text/plain; charset=utf-8``; a non-text file is a 415;
* caching: a strong ETag per (blob, kind, width), ``If-None-Match`` (weak
  form included) answered with a 304, ``Cache-Control: private``;
* the response headers (exact type, nosniff, inline) and the rate-limit
  wiring: its own bucket, after auth.
"""
from __future__ import annotations

import io

import pytest
from PIL import Image

import core.security.rate_limit as rate_limit
from core.database import AttachmentTable, BlobTable, ConversationTable, MessageTable
from core.settings import settings
from engine.conversations.thumbnails import TEXT_HEAD_BYTES, clamp_width, utf8_head
from utils.validators import validate_userId


def _url(user_id: str, attachment_id: str) -> str:
    return f"/v1/attachments/thumbnail/{user_id}/{attachment_id}"


def _image(fmt: str, size: tuple[int, int] = (1200, 600), color=(200, 30, 30), **save) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, format=fmt, **save)
    return out.getvalue()


async def _conversation(session_factory, user_id: str, agent) -> str:
    async with session_factory() as s:
        conv = ConversationTable(user_id=user_id, agent_id=agent.id, agent_name=agent.name, title="t",
                                 is_private=False)
        s.add(conv)
        await s.commit()
        return conv.id


async def _attachment(session_factory, conversation_id: str, *, name: str, mime: str, data: bytes,
                      size: int | None = None) -> str:
    async with session_factory() as s:
        message = MessageTable(conversation_id=conversation_id, sender="user", content=name)
        s.add(message)
        await s.flush()
        attachment = AttachmentTable(
            message_id=message.id, file_name=name, mime_type=mime,
            size_bytes=len(data) if size is None else size, blob=BlobTable(data=data),
        )
        s.add(attachment)
        await s.commit()
        return attachment.id


@pytest.fixture
async def conv(session_factory, seeded_user, seeded_agent):
    return await _conversation(session_factory, seeded_user.id, seeded_agent)


def _decoded(body: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(body))
    assert image.format == "WEBP"
    return image


# ---------------------------------------------------------------------------
# Ownership
# ---------------------------------------------------------------------------
async def test_another_users_attachment_or_an_unknown_one_is_a_404(
    client, session_factory, seeded_user, seeded_agent
):
    other = await _conversation(session_factory, "someone-else", seeded_agent)
    theirs = await _attachment(session_factory, other, name="photo.png", mime="image/png", data=_image("PNG"))

    for kind in ("image", "text"):
        assert (await client.get(_url(seeded_user.id, theirs), params={"kind": kind})).status_code == 404
    assert (await client.get(_url(seeded_user.id, "no-such-attachment"))).status_code == 404


# ---------------------------------------------------------------------------
# kind=image
# ---------------------------------------------------------------------------
@pytest.mark.parametrize(("fmt", "mime", "name"), [
    ("PNG", "image/png", "chart.png"),
    ("JPEG", "image/jpeg", "photo.jpg"),
    ("WEBP", "image/webp", "picture.webp"),
    ("GIF", "image/gif", "anim.gif"),
])
async def test_a_raster_image_becomes_a_webp_within_bounds(client, session_factory, seeded_user, conv,
                                                           fmt, mime, name):
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=_image(fmt))

    resp = await client.get(_url(seeded_user.id, attachment), params={"kind": "image", "w": 480})

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "image/webp"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["content-disposition"] == "inline"
    assert resp.headers["cache-control"] == "private, max-age=86400"
    assert _decoded(resp.content).size == (480, 240)


async def test_the_width_is_clamped_and_a_small_image_is_never_upscaled(client, session_factory, seeded_user,
                                                                         conv):
    big = await _attachment(session_factory, conv, name="big.png", mime="image/png", data=_image("PNG"))
    small = await _attachment(session_factory, conv, name="small.png", mime="image/png",
                              data=_image("PNG", size=(100, 50)))

    huge = await client.get(_url(seeded_user.id, big), params={"w": 5000})
    tiny = await client.get(_url(seeded_user.id, big), params={"w": 10})
    kept = await client.get(_url(seeded_user.id, small), params={"w": 480})

    assert _decoded(huge.content).size == (960, 480)
    assert _decoded(tiny.content).size == (64, 32)
    assert _decoded(kept.content).size == (100, 50)
    assert clamp_width(96) == 96 and clamp_width(97) == 128 and clamp_width(959) == 960


async def test_exif_orientation_is_applied_and_no_metadata_survives(client, session_factory, seeded_user, conv):
    exif = Image.Exif()
    exif[0x0112] = 6  # Orientation: rotate 90 degrees clockwise to display
    exif[0x010F] = "Camera maker"  # Make
    data = _image("JPEG", size=(400, 200), exif=exif.tobytes())
    attachment = await _attachment(session_factory, conv, name="phone.jpg", mime="image/jpeg", data=data)

    resp = await client.get(_url(seeded_user.id, attachment), params={"w": 480})

    image = _decoded(resp.content)
    assert image.size == (200, 400)  # stood up the right way
    assert not image.info.get("exif") and len(image.getexif()) == 0
    assert not image.info.get("icc_profile") and not image.info.get("xmp")


async def test_a_gif_shows_its_first_frame(client, session_factory, seeded_user, conv):
    frames = [Image.new("RGB", (64, 64), color) for color in ((255, 0, 0), (0, 0, 255))]
    out = io.BytesIO()
    frames[0].save(out, format="GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    attachment = await _attachment(session_factory, conv, name="anim.gif", mime="image/gif", data=out.getvalue())

    resp = await client.get(_url(seeded_user.id, attachment), params={"w": 64})

    image = _decoded(resp.content)
    assert getattr(image, "n_frames", 1) == 1
    red, green, blue = image.convert("RGB").getpixel((32, 32))
    assert red > 200 and blue < 60


@pytest.mark.parametrize(("name", "mime", "data"), [
    ("logo.svg", "image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ("logo.svg", "image/png", b'<svg xmlns="http://www.w3.org/2000/svg"/>'),
    ("logo.png", "image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg"/>'),
    # Labelled a PNG, but the bytes are an SVG: Pillow tries only the four formats.
    ("logo.png", "image/png", b'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'),
    ("scan.bmp", "image/bmp", b"BM not a raster we decode"),
    ("report.pdf", "application/pdf", b"%PDF-1.7"),
])
async def test_svg_and_non_raster_files_are_a_415(client, session_factory, seeded_user, conv, name, mime, data):
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=data)

    resp = await client.get(_url(seeded_user.id, attachment), params={"kind": "image"})

    assert resp.status_code == 415


async def test_a_bitmap_disguised_as_a_png_is_not_decoded(client, session_factory, seeded_user, conv):
    """The stored MIME is the uploader's word: a BMP named .png is still refused."""
    attachment = await _attachment(session_factory, conv, name="sneaky.png", mime="image/png", data=_image("BMP"))

    assert (await client.get(_url(seeded_user.id, attachment))).status_code == 415


async def test_too_many_pixels_is_refused_before_decoding(client, session_factory, seeded_user, conv, monkeypatch):
    monkeypatch.setattr(settings.attachments, "thumbnail_max_pixels", 100 * 100)
    attachment = await _attachment(session_factory, conv, name="bomb.png", mime="image/png",
                                   data=_image("PNG", size=(101, 100)))

    resp = await client.get(_url(seeded_user.id, attachment))

    assert resp.status_code == 413
    # Pillow's own process-wide guard is set from the same setting.
    assert Image.MAX_IMAGE_PIXELS == type(settings.attachments).model_fields["thumbnail_max_pixels"].default


async def test_too_many_bytes_is_a_413_even_when_the_stored_size_understates_them(
    client, session_factory, seeded_user, conv, monkeypatch
):
    data = _image("PNG", size=(300, 300))
    monkeypatch.setattr(settings.attachments, "thumbnail_max_source_bytes", len(data) - 1)
    honest = await _attachment(session_factory, conv, name="a.png", mime="image/png", data=data)
    lying = await _attachment(session_factory, conv, name="b.png", mime="image/png", data=data, size=10)

    assert (await client.get(_url(seeded_user.id, honest))).status_code == 413
    assert (await client.get(_url(seeded_user.id, lying))).status_code == 413


# ---------------------------------------------------------------------------
# kind=text
# ---------------------------------------------------------------------------
async def test_text_is_its_first_2kb_cut_at_a_utf8_boundary(client, session_factory, seeded_user, conv):
    # 2,047 ASCII bytes, then "é" (2 bytes) straddling the 2,048 cut, then more.
    body = ("a" * (TEXT_HEAD_BYTES - 1) + "é" + "tail" * 100).encode("utf-8")
    attachment = await _attachment(session_factory, conv, name="notes.md", mime="text/markdown", data=body)

    resp = await client.get(_url(seeded_user.id, attachment), params={"kind": "text"})

    assert resp.status_code == 200
    assert resp.headers["content-type"] == "text/plain; charset=utf-8"
    assert resp.headers["x-content-type-options"] == "nosniff"
    assert resp.headers["content-disposition"] == "inline"
    assert resp.content == b"a" * (TEXT_HEAD_BYTES - 1)
    resp.content.decode("utf-8")  # valid UTF-8 throughout


async def test_a_short_text_file_comes_whole_and_csv_counts_as_text(client, session_factory, seeded_user, conv):
    note = await _attachment(session_factory, conv, name="data.json", mime="application/json", data=b'{"a": 1}')
    sheet = await _attachment(session_factory, conv, name="rows.csv", mime="text/csv", data="α,β\n1,2\n".encode())

    assert (await client.get(_url(seeded_user.id, note), params={"kind": "text"})).content == b'{"a": 1}'
    assert (await client.get(_url(seeded_user.id, sheet), params={"kind": "text"})).text == "α,β\n1,2\n"


@pytest.mark.parametrize(("name", "mime"), [("photo.png", "image/png"), ("report.pdf", "application/pdf"),
                                            ("deck.pptx", "application/octet-stream")])
async def test_a_non_text_file_is_a_415_as_text(client, session_factory, seeded_user, conv, name, mime):
    attachment = await _attachment(session_factory, conv, name=name, mime=mime, data=b"\x89PNG bytes")

    assert (await client.get(_url(seeded_user.id, attachment), params={"kind": "text"})).status_code == 415


@pytest.mark.parametrize(("data", "expected"), [
    (b"plain", b"plain"),
    (b"ok \xc3\xa9", b"ok \xc3\xa9"),            # complete 2-byte
    (b"cut \xc3", b"cut "),                      # lead of a 2-byte only
    (b"cut \xe2\x82", b"cut "),                  # 2 of a 3-byte euro sign
    (b"ok \xe2\x82\xac", b"ok \xe2\x82\xac"),    # complete 3-byte
    (b"cut \xf0\x9f\x98", b"cut "),              # 3 of a 4-byte emoji
    (b"ok \xf0\x9f\x98\x80", b"ok \xf0\x9f\x98\x80"),
    (b"", b""),
])
def test_utf8_head_drops_only_a_truncated_last_sequence(data, expected):
    assert utf8_head(data) == expected


# ---------------------------------------------------------------------------
# Caching
# ---------------------------------------------------------------------------
async def test_the_etag_is_strong_and_if_none_match_gets_a_304(client, session_factory, seeded_user, conv):
    attachment = await _attachment(session_factory, conv, name="chart.png", mime="image/png", data=_image("PNG"))
    url = _url(seeded_user.id, attachment)

    first = await client.get(url, params={"w": 480})
    etag = first.headers["etag"]
    again = await client.get(url, params={"w": 480}, headers={"If-None-Match": etag})
    weak = await client.get(url, params={"w": 480}, headers={"If-None-Match": f'"other", W/{etag}'})
    other_width = await client.get(url, params={"w": 96}, headers={"If-None-Match": etag})
    as_text = await client.get(url, params={"kind": "text"}, headers={"If-None-Match": etag})

    assert etag.startswith('"') and not etag.startswith("W/")
    assert again.status_code == 304 and again.content == b"" and again.headers["etag"] == etag
    assert again.headers["cache-control"] == "private, max-age=86400"
    assert weak.status_code == 304
    assert other_width.status_code == 200 and other_width.headers["etag"] != etag
    assert as_text.status_code == 415  # a 304 is only ever for something thumbnailable


async def test_a_text_head_has_its_own_etag(client, session_factory, seeded_user, conv):
    attachment = await _attachment(session_factory, conv, name="notes.txt", mime="text/plain", data=b"hello")
    url = _url(seeded_user.id, attachment)

    etag = (await client.get(url, params={"kind": "text"})).headers["etag"]
    resp = await client.get(url, params={"kind": "text"}, headers={"If-None-Match": etag})

    assert resp.status_code == 304


# ---------------------------------------------------------------------------
# Wiring
# ---------------------------------------------------------------------------
def test_the_route_has_its_own_rate_limit_after_auth(app):
    [route] = [r for r in app.routes if getattr(r, "path", None) == "/v1/attachments/thumbnail/{user_id}/{attachment_id}"]
    calls = [d.call for d in route.dependant.dependencies]

    assert rate_limit.thumbnail_rate_limit in calls
    assert calls.index(validate_userId) < calls.index(rate_limit.thumbnail_rate_limit)
    assert rate_limit.thumbnail_rate_limit is not rate_limit.files_list_rate_limit
    fields = type(settings.rate_limit).model_fields
    assert fields["thumbnail_max_attempts"].default == 600
    assert fields["thumbnail_window_seconds"].default == 60
