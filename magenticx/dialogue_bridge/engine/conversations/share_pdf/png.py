"""Decoding the PNG logo for the PDF (no image library: the PNG is defiltered by hand)."""
from __future__ import annotations

import zlib
from pathlib import Path
from typing import Optional

from core.logging import get_logger

logger = get_logger(__name__)


#: The assets folder sits next to this package, in ``engine/conversations/``.
_LOGO_PATH = Path(__file__).resolve().parent.parent / "assets" / "logo.png"


class _PngImage:
    """A decoded PNG as the PDF embeds it: its RGB stream and, when it has one, its alpha mask."""

    def __init__(
        self,
        width: int,
        height: int,
        rgb_stream: bytes,
        alpha_stream: Optional[bytes],
        resource_name: str = "Im1",
    ) -> None:
        self.width = width
        self.height = height
        self.rgb_stream = rgb_stream
        self.alpha_stream = alpha_stream
        self.resource_name = resource_name


def _defilter_png(data: bytes, width: int, height: int, bpp: int) -> bytes:
    stride = width * bpp
    out = bytearray(stride * height)
    prev = bytes(stride)
    pos = 0
    for row in range(height):
        if pos >= len(data):
            break
        ftype = data[pos]
        pos += 1
        line = bytearray(data[pos:pos + stride])
        pos += stride
        if ftype == 0:
            pass
        elif ftype == 1:
            for x in range(bpp, stride):
                line[x] = (line[x] + line[x - bpp]) & 0xFF
        elif ftype == 2:
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 0xFF
        elif ftype == 3:
            for x in range(stride):
                left = line[x - bpp] if x >= bpp else 0
                up = prev[x]
                line[x] = (line[x] + ((left + up) >> 1)) & 0xFF
        elif ftype == 4:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa = abs(p - a)
                pb = abs(p - b)
                pc = abs(p - c)
                if pa <= pb and pa <= pc:
                    pred = a
                elif pb <= pc:
                    pred = b
                else:
                    pred = c
                line[x] = (line[x] + pred) & 0xFF
        else:
            raise ValueError(f"unsupported PNG filter {ftype}")
        out[row * stride:(row + 1) * stride] = line
        prev = bytes(line)
    return bytes(out)


def _decode_png(path: Path) -> _PngImage:
    raw = path.read_bytes()
    if raw[:8] != b"\x89PNG\r\n\x1a\n":
        raise ValueError("not a PNG file")
    pos = 8
    width = height = bit_depth = color_type = 0
    idat: list[bytes] = []
    while pos < len(raw):
        length = int.from_bytes(raw[pos:pos + 4], "big")
        pos += 4
        ctype = raw[pos:pos + 4].decode("ascii", errors="replace")
        pos += 4
        chunk = raw[pos:pos + length]
        pos += length + 4  # skip CRC
        if ctype == "IHDR":
            width = int.from_bytes(chunk[0:4], "big")
            height = int.from_bytes(chunk[4:8], "big")
            bit_depth = chunk[8]
            color_type = chunk[9]
        elif ctype == "IDAT":
            idat.append(chunk)
        elif ctype == "IEND":
            break

    if bit_depth != 8 or color_type not in (2, 6):
        raise ValueError(f"unsupported PNG (bit_depth={bit_depth}, color_type={color_type})")

    decompressed = zlib.decompress(b"".join(idat))
    bpp = 3 if color_type == 2 else 4
    pixels = _defilter_png(decompressed, width, height, bpp)

    if color_type == 2:
        rgb_stream = zlib.compress(pixels, 6)
        alpha_stream = None
    else:
        pixel_count = width * height
        rgb = bytearray(pixel_count * 3)
        alpha = bytearray(pixel_count)
        for i in range(pixel_count):
            src = i * 4
            dst = i * 3
            rgb[dst] = pixels[src]
            rgb[dst + 1] = pixels[src + 1]
            rgb[dst + 2] = pixels[src + 2]
            alpha[i] = pixels[src + 3]
        rgb_stream = zlib.compress(bytes(rgb), 6)
        alpha_stream = zlib.compress(bytes(alpha), 6)
    return _PngImage(width, height, rgb_stream, alpha_stream)


def _load_logo() -> Optional[_PngImage]:
    if not _LOGO_PATH.exists():
        return None
    try:
        return _decode_png(_LOGO_PATH)
    except (OSError, ValueError) as exc:
        logger.warning("logo_load_failed", "Failed to load logo for PDF export", path=str(_LOGO_PATH), error=str(exc))
        return None


