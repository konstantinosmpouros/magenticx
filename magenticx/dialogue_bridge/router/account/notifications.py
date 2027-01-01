"""Settings → Notifications, and the address the mobile app gives its phone.

Mounted at ``/v1/notifications``. Thin: the logic is in ``engine.notifications.phones``.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthContext, AuthUser, access_token_from_cookie, require_csrf_protection, require_session
from core.database import get_db
from core.logging import get_logger, set_context
from core.security.rate_limit import (
    notifications_read_rate_limit,
    notifications_seen_rate_limit,
    notifications_write_rate_limit,
)
from engine.account.devices import device_of, remember_device
from engine.conversations.conversations import get_conversation_with_agent, mark_conversation_seen
from engine.conversations.live_rows import tell_screens
from engine.notifications.phones import forget_address, keep_address, load_settings, save_settings
from engine.notifications.produce import seen, seen_workflow
from schema import NotificationSettingsIn, NotificationSettingsOut, PushAddressIn, SeenIn
from utils.validators import validate_userId

router = APIRouter()
logger = get_logger(__name__)


async def require_app_session(request: Request, ctx: AuthContext = Depends(require_session)) -> AuthContext:
    """A phone's session. A browser has no address to give."""
    if access_token_from_cookie(request):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the app has an address to give.")
    return ctx


@router.get("/{user_id}", response_model=NotificationSettingsOut)
async def get_notification_settings(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(notifications_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> NotificationSettingsOut:
    """The switches and the phones that get the notifications."""
    set_context(user_id=user_id)
    return await load_settings(db, user_id)


@router.put("/{user_id}", response_model=NotificationSettingsOut, dependencies=[Depends(require_csrf_protection)])
async def put_notification_settings(
    user_id: str,
    payload: NotificationSettingsIn,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(notifications_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> NotificationSettingsOut:
    """What the account's phones are told: a switch each for answers, questions, schedules, workflows
    and what agents tell them.

    Its own route, not a field of the full-replace preferences: an older app
    that saves those would write these back to their defaults.
    """
    set_context(user_id=user_id)
    await save_settings(db, user_id, payload)
    await db.commit()
    logger.info("notifications_changed", "Changed what is told on the phone", **payload.model_dump(exclude_none=True))
    return await load_settings(db, user_id)


@router.post(
    "/{user_id}/seen", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf_protection)]
)
async def post_seen(
    user_id: str,
    payload: SeenIn,
    _: AuthUser = Depends(validate_userId),
    _rl0: None = Depends(notifications_seen_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """The person has this chat or this workflow in front, on the web or in the app: their phones need
    not tell them of it, and a chat is not unread any more on any of their screens."""
    set_context(user_id=user_id)
    if payload.workflow_id is not None:
        await seen_workflow(db, user_id, payload.workflow_id)
        await db.commit()
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    await seen(db, user_id, payload.conversation_id)
    was_unread = await mark_conversation_seen(db, user_id, payload.conversation_id)
    await db.commit()
    if was_unread:
        await tell_screens(await get_conversation_with_agent(db, payload.conversation_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.put(
    "/{user_id}/device", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf_protection)]
)
async def put_phone_address(
    user_id: str,
    payload: PushAddressIn,
    request: Request,
    _: AuthUser = Depends(validate_userId),
    ctx: AuthContext = Depends(require_app_session),
    _rl0: None = Depends(notifications_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """The app says where its phone is reached: after sign-in, on every start, and when it changes."""
    set_context(user_id=user_id)
    # A session older than the devices list has no row until it is seen.
    await remember_device(db, user_id=ctx.user_id, sid=ctx.id, device=device_of(request, "app"), login_at=ctx.login_at)
    try:
        kept = await keep_address(db, ctx, payload)
        await db.commit()
    except IntegrityError as exc:
        # The same address from two sessions at one moment: one is in, this one may ask again.
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Try again.") from exc
    if not kept:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Try again.")
    logger.info("push_address_kept", "Kept the address of a phone")
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete(
    "/{user_id}/device", status_code=status.HTTP_204_NO_CONTENT, dependencies=[Depends(require_csrf_protection)]
)
async def delete_phone_address(
    user_id: str,
    _: AuthUser = Depends(validate_userId),
    ctx: AuthContext = Depends(require_app_session),
    _rl0: None = Depends(notifications_write_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """This phone wants no more notifications; the account's other phones keep theirs."""
    set_context(user_id=user_id)
    await forget_address(db, ctx)
    await db.commit()
    logger.info("push_address_forgotten", "Forgot the address of a phone")
    return Response(status_code=status.HTTP_204_NO_CONTENT)
