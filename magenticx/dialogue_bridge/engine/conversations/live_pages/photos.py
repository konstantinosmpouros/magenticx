"""A large photo of a page, made smaller on its way to the browser.

A page may show dozens of photos straight from a phone, several MB each, where
a screen shows a few hundred KB of them. They go out as WebP at most 1600 px on
the longest edge, made when asked for and never stored: the ``ETag`` keeps the
browser from asking twice, and the ZIP still has the originals.
"""
from __future__ import annotations

import asyncio
import io

from PIL import Image, UnidentifiedImageError

from core.settings import settings
from engine.conversations.thumbnails import ThumbnailRejected, render_image_thumbnail

LONGEST_EDGE = 1600
#: A photo up to this size goes out as it is.
SMALL_ENOUGH_BYTES = 400 * 1024
_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp")

#: How many photos are read and drawn at once; the others wait their turn. One
#: takes tens of MB while it is drawn.
photo_slots = asyncio.Semaphore(settings.attachments.thumbnail_max_concurrent)


def is_large_photo(path: str, size: int) -> bool:
    """Whether this file goes out smaller than it is."""
    return (path.lower().endswith(_EXTENSIONS)
            and SMALL_ENOUGH_BYTES < size <= settings.attachments.thumbnail_max_source_bytes)


def shrink_photo(raw: bytes) -> bytes | None:
    """The smaller WebP, or None when the photo should go out as it is: it
    moves, it cannot be read, or it would not get smaller. CPU-bound."""
    try:
        with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as probe:
            if getattr(probe, "is_animated", False):
                return None
        small = render_image_thumbnail(raw, LONGEST_EDGE)
    except (ThumbnailRejected, Image.DecompressionBombError, UnidentifiedImageError, OSError, ValueError,
            SyntaxError):
        return None
    return small if len(small) < len(raw) else None


__all__ = ["LONGEST_EDGE", "is_large_photo", "photo_slots", "shrink_photo"]
