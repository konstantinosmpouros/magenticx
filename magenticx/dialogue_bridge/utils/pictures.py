"""Opening a picture somebody uploaded, safely.

The format is read from the bytes, never from what the client says it is, and
the size from the header before a single pixel is decoded: a few kilobytes can
claim gigabytes. Whoever stores the result writes it anew, so nothing but the
pixels is kept: no EXIF (place, camera), no profile, nothing hidden in the file.
"""
from __future__ import annotations

import io

from PIL import Image, ImageOps, UnidentifiedImageError

_ACCEPTED_FORMATS = frozenset({"PNG", "JPEG", "WEBP"})
_NOT_A_PICTURE = "Use a PNG, JPEG or WebP image."


class PictureRejected(ValueError):
    """The upload is not a picture we accept; the message is safe to show."""


def open_picture(raw: bytes, *, max_pixels: int) -> Image.Image:
    """The decoded picture, turned the way it was taken, as RGB or RGBA.

    CPU-bound and synchronous: call it through ``asyncio.to_thread``.
    """
    try:
        with Image.open(io.BytesIO(raw)) as probe:
            if probe.format not in _ACCEPTED_FORMATS:
                raise PictureRejected(_NOT_A_PICTURE)
            if probe.width * probe.height > max_pixels:
                raise PictureRejected("The picture has too many pixels.")
            probe.load()
            image = ImageOps.exif_transpose(probe)
    except (UnidentifiedImageError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        # Pillow raises SyntaxError for a PNG whose chunks are broken.
        raise PictureRejected(_NOT_A_PICTURE) from exc
    return image.convert("RGBA" if image.has_transparency_data else "RGB")


def write_webp(image: Image.Image) -> bytes:
    """A new WebP file with the pixels alone."""
    out = io.BytesIO()
    image.save(out, format="WEBP", quality=85, method=4)
    return out.getvalue()
