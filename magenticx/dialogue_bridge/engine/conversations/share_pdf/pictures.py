"""The raster pictures of a conversation PDF, made small enough for a page before they are embedded.

A picture is decoded once, its size read before a pixel is (a small file can
claim an enormous picture), turned upright, scaled to what the page can show
and stored again: photos as JPEG, drawings and screenshots without loss. Only
the pixels are kept, never the camera's or the author's data.
"""
from __future__ import annotations

import hashlib
import zlib
from dataclasses import dataclass
from io import BytesIO

from PIL import Image, ImageChops, ImageOps, UnidentifiedImageError

from core.settings import settings

_FORMATS = ("PNG", "JPEG", "GIF", "WEBP")
#: Twice the page's text width: sharp in print, small in the file.
_PHOTO_EDGE = 1300
_JPEG_QUALITY = 82
#: A picture with this few colours is a drawing: compressed without loss it is sharper, and usually smaller.
_DRAWING_COLORS = 4096
#: ... until it weighs this much.
_DRAWING_BYTES = 700_000
#: A diagram is lines and letters: kept sharper than a photo, and always without loss.
_DIAGRAM_EDGE = 2200
_DIAGRAM_PIXELS = 16_000_000
#: How far from white a pixel may be and still be empty page.
_NEARLY_WHITE = 6


@dataclass(frozen=True)
class Picture:
    """Pixels ready for the file: ``data`` is already encoded the way ``encoding`` says."""

    name: str
    pixel_width: int
    pixel_height: int
    encoding: str
    data: bytes


def load_picture(raw: bytes) -> Picture | None:
    """The picture in ``raw``, or ``None`` when it is none, is broken, or claims more pixels than we open."""
    image = _decoded(raw, _FORMATS, settings.attachments.thumbnail_max_pixels)
    if image is None:
        return None
    image.thumbnail((_PHOTO_EDGE, _PHOTO_EDGE), Image.Resampling.LANCZOS)
    data = _without_loss(image) if image.getcolors(_DRAWING_COLORS) is not None else b""
    if data and len(data) <= _DRAWING_BYTES:
        return _picture(image, "FlateDecode", data)
    out = BytesIO()
    image.save(out, format="JPEG", quality=_JPEG_QUALITY, optimize=True)
    return _picture(image, "DCTDecode", out.getvalue())


def load_diagram(raw: bytes) -> Picture | None:
    """A diagram a client drew, a PNG on white. The empty page round it is cut off: each client
    leaves its own, and in the document they all sit the same. ``None`` when nothing is drawn on it."""
    image = _decoded(raw, ("PNG",), _DIAGRAM_PIXELS)
    if image is None:
        return None
    ink = ImageChops.invert(image).convert("L").point(lambda value: 255 if value > _NEARLY_WHITE else 0)
    drawn = ink.getbbox()
    if drawn is None:
        return None
    image = image.crop(drawn)
    image.thumbnail((_DIAGRAM_EDGE, _DIAGRAM_EDGE), Image.Resampling.LANCZOS)
    return _picture(image, "FlateDecode", _without_loss(image))


def _decoded(raw: bytes, formats: tuple[str, ...], most_pixels: int) -> Image.Image | None:
    """The first frame in RGB, upright, what is see-through on white like the page."""
    try:
        with Image.open(BytesIO(raw), formats=formats) as opened:
            if opened.width * opened.height > most_pixels:
                return None
            if opened.format == "JPEG":
                opened.draft("RGB", (_PHOTO_EDGE, _PHOTO_EDGE))
            image = ImageOps.exif_transpose(opened)
            if image.mode not in ("RGBA", "LA", "PA") and "transparency" not in image.info:
                return image.convert("RGB")
            image = image.convert("RGBA")
            page = Image.new("RGB", image.size, "white")
            page.paste(image, mask=image.getchannel("A"))
            return page
    except (Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError, SyntaxError, EOFError):
        return None


def _without_loss(image: Image.Image) -> bytes:
    return zlib.compress(image.tobytes(), 9)


def _picture(image: Image.Image, encoding: str, data: bytes) -> Picture:
    return Picture(f"P{hashlib.sha256(data).hexdigest()[:16]}", image.width, image.height, encoding, data)


__all__ = ["Picture", "load_diagram", "load_picture"]
