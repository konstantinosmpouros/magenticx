"""The images an MCP tool returns, made visible to the model.

A tool result can carry pictures beside its text: a chart a server rendered, a
screenshot, a file that is an image. The MCP adapter puts every non-text block
in the ``ToolMessage`` artifact, which the model never reads, so an agent was
blind to them: it could not describe the chart it had just asked for.

``model_image_blocks`` turns them into **image content blocks** — the same
``{"type": "image", "base64", "mime_type"}`` shape ``view_image`` returns, which
every provider integration hands to the model as a picture. Bounded so one
tool cannot flood the context or the bill:

* how many the model sees at once is ``ToolImagesMiddleware``'s call
  (``TOOL_RESULT_INLINE_IMAGES``, default 4): it saves the rest to the
  conversation's files and names them, for ``view_image``;
* a format a vision model cannot read (SVG, TIFF…) is converted when Pillow
  can decode it, else named in the note;
* an image over ``MAX_MODEL_IMAGE_EDGE`` on its long side is scaled down, and
  one whose decoded bytes exceed the ``view_image`` limit is refused.

Never raises: anything it cannot handle becomes a line in the note, and the
run goes on with the text.
"""
from __future__ import annotations

import base64
import binascii
import io
from typing import Any

from core.logging import get_logger
from core.settings import settings
from harness.agui.previews import image_source

try:  # optional at import time so a missing wheel degrades instead of crashing
    from PIL import Image
except ImportError:  # pragma: no cover - Pillow is pinned in requirements
    Image = None  # type: ignore[assignment]

logger = get_logger(__name__)

#: The long edge an image is scaled down to. Vision models resize past about
#: this anyway, so sending more costs bytes and tokens for nothing.
MAX_MODEL_IMAGE_EDGE = 2048

#: What a vision model reads as is (``view_image`` accepts the same four).
MODEL_IMAGE_MIMES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})


def _reencode(raw: bytes, mime: str) -> tuple[bytes, str] | None:
    """The image within ``MAX_MODEL_IMAGE_EDGE``, in a format the model reads.

    Returns the original bytes when they already fit; None when Pillow is
    missing and a conversion was needed, or the image cannot be decoded.
    """
    if Image is None:
        return (raw, mime) if mime in MODEL_IMAGE_MIMES else None
    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        fits = max(img.size) <= MAX_MODEL_IMAGE_EDGE
        if fits and mime in MODEL_IMAGE_MIMES:
            return raw, mime
        keep_alpha = img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info)
        img = img.convert("RGBA" if keep_alpha else "RGB")
        img.thumbnail((MAX_MODEL_IMAGE_EDGE, MAX_MODEL_IMAGE_EDGE))
        buffer = io.BytesIO()
        if keep_alpha:
            img.save(buffer, format="PNG", optimize=True)
            return buffer.getvalue(), "image/png"
        img.save(buffer, format="JPEG", quality=88, optimize=True)
        return buffer.getvalue(), "image/jpeg"


def _model_block(data: str, mime: str) -> dict[str, Any] | None:
    """One image as a model content block, or None when it cannot be one."""
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        return None
    if len(raw) > settings.filesystem.view_image_max_bytes:
        return None
    try:
        prepared = _reencode(raw, mime)
    except Exception as exc:  # Pillow raises many kinds on a bad file; the run must go on
        logger.warning("mcp_image_unreadable", "Could not prepare an MCP tool's image for the model",
                       error_type=type(exc).__name__, mime_type=mime)
        return None
    if prepared is None:
        return None
    out, out_mime = prepared
    return {"type": "image", "base64": base64.standard_b64encode(out).decode("ascii"), "mime_type": out_mime}


def model_image_blocks(images: list[Any]) -> tuple[list[dict[str, Any]], str | None]:
    """Every image as a model content block, plus a note for those that could
    not be one. ``images`` are MCP result blocks as plain JSON
    (``image_source`` shapes). The note is None when every image went through.
    """
    blocks: list[dict[str, Any]] = []
    unreadable = 0
    for block in images:
        source = image_source(block)
        made = _model_block(*source) if source else None
        if made is None:
            unreadable += 1
        else:
            blocks.append(made)
    if not unreadable:
        return blocks, None
    return blocks, f"[{unreadable} image{'s' if unreadable != 1 else ''} could not be shown (unreadable or too large)]"


__all__ = ["MAX_MODEL_IMAGE_EDGE", "MODEL_IMAGE_MIMES", "model_image_blocks"]
