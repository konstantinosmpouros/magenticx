"""Settings → Security → Your devices: where the account is signed in, and signing one out.

Mounted at ``/v1/auth``, beside ``/sessions/revoke-all`` (every device at once).
Thin: the logic is in ``engine.account.devices``.
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext, require_csrf_protection, require_session
from core.database import get_db
from core.logging import get_logger
from core.security.rate_limit import auth_rate_limit
from engine.account.devices import device_of, end_device, list_devices, remember_device
from schema import DEVICE_ID_PATTERN, DevicesResponse

router = APIRouter()
logger = get_logger(__name__)


@router.get("/sessions", response_model=DevicesResponse)
async def list_signed_in_devices(
    request: Request,
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> DevicesResponse:
    """Every device this account is signed in on, the one asking first."""
    # A session older than the list has no row until it is seen.
    await remember_device(
        db, user_id=ctx.user_id, sid=ctx.id, device=device_of(request), login_at=ctx.login_at
    )
    return await list_devices(db, ctx)


@router.delete(
    "/sessions/{device_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(require_csrf_protection), Depends(auth_rate_limit)],
)
async def sign_out_device(
    device_id: Annotated[str, Path(pattern=DEVICE_ID_PATTERN)],
    ctx: AuthContext = Depends(require_session),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Sign one other device out. This one leaves through ``/logout``, which also clears its cookies."""
    outcome = await end_device(db, ctx, device_id)
    if outcome == "missing":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="That device is not signed in.")
    if outcome == "current":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Sign out to leave this device.")
    logger.info("device_signed_out", "Signed one device out")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
