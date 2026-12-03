"""Images from other sites in an answer, for the chat.

* ``GET /v1/remote-images/{user_id}?url=…`` — the image, fetched (or from the
  cache) and served for display only.
* ``POST /v1/remote-images/{user_id}/messages/{conversation_id}/{message_id}``
  ``{"url": …}`` — fetch it once and keep it on that answer as an attachment
  (``origin = "remote_image"``), so a reload shows the saved copy.

Thin: auth, CSRF on the POST, rate limit, then
:mod:`engine.conversations.remote_images`. Signed-in users only, so the bridge
is not an open image proxy. The bytes are untrusted, so the GET forbids
sniffing and sandboxes itself should anyone open it directly.
"""
from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection
from core.database import get_db
from core.security.rate_limit import remote_image_rate_limit
from engine.conversations.remote_images import MAX_URL_LENGTH, get_remote_image, save_remote_image
from schema import AttachmentOut, RemoteImageSaveIn
from utils.validators import validate_userId

router = APIRouter()

#: Headers on every image: cache in this browser only, never sniff, never run.
_IMAGE_HEADERS = {
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Referrer-Policy": "no-referrer",
}


@router.get("/{user_id}", response_class=Response)
async def getRemoteImage(
    user_id: str,
    url: str = Query(..., min_length=8, max_length=MAX_URL_LENGTH),
    _user: AuthUser = Depends(validate_userId),
    # After auth on purpose: the bucket is keyed on the path's {user_id}.
    _rate_limited: None = Depends(remote_image_rate_limit),
) -> Response:
    """The image at ``url``, or 404 when it cannot be shown (the chat keeps the link chip)."""
    image = await get_remote_image(url)
    if image is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No image.")
    return Response(content=image.data, media_type=image.content_type, headers=_IMAGE_HEADERS)


@router.post(
    "/{user_id}/messages/{conversation_id}/{message_id}",
    response_model=AttachmentOut,
    status_code=status.HTTP_200_OK,
    summary="Keep an image the answer shows on that answer (fetched once, then served from the conversation)",
)
async def saveRemoteImage(
    user_id: str,
    conversation_id: str,
    message_id: str,
    payload: RemoteImageSaveIn,
    _user: AuthUser = Depends(validate_userId),
    _csrf: None = Depends(require_csrf_protection),
    # After auth + CSRF on purpose: the bucket is keyed on the path's {user_id}.
    _rate_limited: None = Depends(remote_image_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> AttachmentOut:
    """The saved attachment (the existing one when already kept): 404 for a
    message that is not the caller's answer or an image that cannot be fetched,
    422 for a URL the answer does not show or an answer at its image cap."""
    return await save_remote_image(
        db, user_id=user_id, conversation_id=conversation_id, message_id=message_id, url=payload.url
    )
