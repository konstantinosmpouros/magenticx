"""The address a page's version opens at."""
from __future__ import annotations

from datetime import datetime, timezone

from fastapi import HTTPException, status

from core.logging import get_logger
from core.security.live_pages import LIVE_PREFIX, page_grant, sign_page_token
from engine.conversations.live_pages.manifest import load_manifest
from schema import PageLinkOut

logger = get_logger(__name__)


async def page_link(user_id: str, conversation_id: str, version_id: str) -> PageLinkOut:
    """A link for the owner of the conversation: it opens this one version, without a session, for some hours."""
    manifest = await load_manifest(user_id, conversation_id, version_id)
    if manifest is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Page not found.")
    grant = page_grant(user_id, conversation_id, version_id)
    logger.info("live_page_opened", "A live page was opened", version=manifest.version, files=len(manifest.files),
                inputs=len(manifest.inputs))
    return PageLinkOut(
        # As the browser asks for it: nginx takes the /api off.
        url=f"/api{LIVE_PREFIX}{sign_page_token(grant)}/{manifest.index_path}",
        expires_at=datetime.fromtimestamp(grant.expires_at, timezone.utc),
    )


__all__ = ["page_link"]
