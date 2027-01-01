"""Live pages: open one, load its files, download it.

``live/{token}/…`` is the only route here without a session: the page asks for
its own files, from a frame that has no cookies. It is declared first, so that
no other path can take its place.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import require_csrf_protection
from core.database import ConversationTable, get_db
from core.security.rate_limit import page_live_rate_limit, page_open_rate_limit, page_zip_rate_limit
from engine.conversations.live_pages.archive import page_archive
from engine.conversations.live_pages.link import page_link
from engine.conversations.live_pages.serve import serve_page_file
from schema import PageLinkOut
from utils.http import encode_disposition
from utils.validators import validate_convId, validate_userId

router = APIRouter()


@router.api_route(
    "/live/{token}/{path:path}",
    methods=["GET", "HEAD"],
    summary="One file of an open live page (no session: the token is the key)",
    dependencies=[Depends(page_live_rate_limit)],
    include_in_schema=False,
)
async def getLivePageFile(
    request: Request,
    token: str,
    path: str,
    range_header: str | None = Header(default=None, alias="Range"),
    if_range: str | None = Header(default=None),
    if_none_match: str | None = Header(default=None),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Serve a file the page's manifest names, sandboxed; the same 404 for anything else."""
    return await serve_page_file(
        db, token, path, head=request.method == "HEAD", range_header=range_header, if_range=if_range,
        if_none_match=if_none_match,
    )


@router.post(
    "/{user_id}/{conversation_id}/{version_id}/open",
    response_model=PageLinkOut,
    summary="A link that opens one version of a live page for some hours",
    dependencies=[Depends(validate_userId), Depends(require_csrf_protection), Depends(page_open_rate_limit)],
)
async def openLivePage(
    user_id: str,
    version_id: UUID,
    conversation: ConversationTable = Depends(validate_convId),
) -> PageLinkOut:
    """Give the conversation's owner the address the page opens at."""
    return await page_link(user_id, conversation.id, str(version_id))


@router.get(
    "/{user_id}/{conversation_id}/{version_id}/zip",
    summary="Download one version of a live page, with the uploads it uses, as a ZIP",
    response_class=StreamingResponse,
    responses={200: {"content": {"application/zip": {}}}},
    dependencies=[Depends(validate_userId), Depends(page_zip_rate_limit)],
)
async def downloadLivePage(
    user_id: str,
    version_id: UUID,
    conversation: ConversationTable = Depends(validate_convId),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Stream the page and its uploads as they are, in the tree they were written in."""
    name, chunks = await page_archive(db, user_id, conversation.id, str(version_id))
    return StreamingResponse(chunks, media_type="application/zip", headers={
        "Content-Disposition": encode_disposition(name, "attachment"),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
    })
