"""Problems people report with the product. They are kept, and shown nowhere in it.

A report is the person's words, one picture if they add it, and what they were
using. Nothing of their conversations goes with it, and the log says its id and
sizes, never its words.
"""
from __future__ import annotations

import asyncio
import base64
from datetime import UTC, datetime

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ProblemReportTable, gen_uuid
from core.logging import get_logger
from core.settings import settings
from schema import ProblemPictureIn, ProblemReportIn
from utils.pictures import open_picture, write_webp

logger = get_logger(__name__)

#: What a stored picture is, always.
PICTURE_MIME = "image/webp"


def _stored_picture(picture: ProblemPictureIn) -> bytes:
    """The picture written anew as a WebP without metadata, its longest side capped.

    Its size is known from the length of the base64, so one that is too large is
    refused (413) before it is decoded; what is no picture is a 422. CPU-bound:
    call it through ``asyncio.to_thread``.
    """
    cfg = settings.problem_report
    size = len(picture.data) // 4 * 3 - picture.data[-2:].count("=")
    if size > cfg.picture_max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"The picture is too large (max {cfg.picture_max_bytes // (1024 * 1024)} MB).",
        )
    try:
        raw = base64.b64decode(picture.data, validate=True)
        image = open_picture(raw, max_pixels=cfg.picture_max_pixels)
    except ValueError as exc:  # broken base64, or a PictureRejected
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Use a PNG, JPEG or WebP picture."
        ) from exc
    image.thumbnail((cfg.picture_max_side_px, cfg.picture_max_side_px))
    return write_webp(image)


async def report_problem(db: AsyncSession, user_id: str, body: ProblemReportIn) -> str:
    """Keep a report; returns its id."""
    picture = await asyncio.to_thread(_stored_picture, body.picture) if body.picture else None
    report_id = gen_uuid()
    db.add(ProblemReportTable(
        id=report_id, user_id=user_id, words=body.words, source=body.source, version=body.version,
        device=body.device, picture=picture, picture_mime=PICTURE_MIME if picture else None,
        created_at=datetime.now(UTC).replace(tzinfo=None),
    ))
    await db.commit()
    logger.info("problem_reported", "A problem with the product was reported", report_id=report_id,
                source=body.source, characters=len(body.words), picture_bytes=len(picture or b""))
    return report_id
