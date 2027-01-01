"""Internal routes over a conversation's live pages: the bridge's calls.

The bridge serves a page to its owner; these give it the two things only this
service has, the version's manifest and the bytes of the agent's own files. A
file is asked for by the hash the manifest names, never by a path, so nothing
outside the version can be asked for. Internal-caller only.
"""
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response, status

from core.security.internal_trust import require_internal_caller
from schema import PageVersionOut
from utils.live_pages import read_page_file, read_page_version

router = APIRouter(
    prefix="/users/{user_id}/conversations/{conversation_id}/pages",
    dependencies=[Depends(require_internal_caller)],
)


@router.get("/{version_id}", response_model=PageVersionOut)
async def read_version_of_page(user_id: str, conversation_id: str, version_id: UUID) -> PageVersionOut:
    """One version of a live page: its files by hash, and the uploads it uses."""
    page = await read_page_version(user_id, conversation_id, version_id)
    if page is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such page.")
    return page


@router.get("/{version_id}/files/{sha256}", response_class=Response,
            responses={200: {"content": {"application/octet-stream": {}}}})
async def read_file_of_page(
    user_id: str, conversation_id: str, version_id: UUID,
    sha256: str = Path(pattern="^[0-9a-f]{64}$"),
    offset: int = Query(0, ge=0),
    length: int | None = Query(None, ge=1),
) -> Response:
    """The bytes of one of the version's own files, or ``length`` of them from ``offset``."""
    data = await read_page_file(user_id, conversation_id, version_id, sha256, offset=offset, length=length)
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such file.")
    return Response(content=data, media_type="application/octet-stream")
