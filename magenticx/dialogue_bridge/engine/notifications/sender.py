"""Sending what waits in ``notifications``: one loop, a batch every few seconds.

A row is taken by moving its ``send_after`` a minute ahead and committing, so a
second replica leaves it alone and a crash sends it again. It ends ``sent`` when
at least one phone took it: trying again for the others would ring that phone
twice. Only when no phone could be reached is it tried again, later each time.

A question stands under a tag of its own on a phone whose app can take it off
again (``push_devices.withdraws``), and the row remembers which phones those
are. Once it is answered, a ``withdraw`` row goes to them the same way.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, select, update
from sqlalchemy.exc import SQLAlchemyError

from core.database import (
    ConversationTable,
    MessageTable,
    NotificationTable,
    PushDeviceTable,
    ScheduledTaskTable,
    SessionLocal,
    UserPreferencesTable,
    WorkflowRunTable,
)
from core.logging import get_logger
from core.vendors.push.base import (
    PushAddressGone,
    PushError,
    PushMessage,
    PushSender,
    PushUnavailable,
    PushWithdrawal,
)
from engine.conversations.conversations import _preview
from engine.notifications.produce import _now, withdraw
from engine.notifications.texts import text_of, title_of

logger = get_logger(__name__)

_POLL_SECONDS = 3
_BATCH = 20
_LEASE = timedelta(seconds=60)
_MAX_ATTEMPTS = 6
_FIRST_RETRY_SECONDS = 15
_MAX_RETRY_SECONDS = 900
#: How long finished rows are kept: long enough that nothing is told twice.
_KEEP = timedelta(days=30)
_PRUNE_EVERY = timedelta(hours=6)
#: How long a message is worth delivering, here and at Google for a phone that is off.
#: A day: what ran at night is read in the morning.
_WORTH_TELLING = timedelta(hours=24)


async def _claim(now: datetime) -> list[NotificationTable]:
    """The rows that are due, taken by this process for a minute."""
    async with SessionLocal() as db:
        rows = list(
            (
                await db.execute(
                    select(NotificationTable)
                    .where(NotificationTable.status == "pending", NotificationTable.send_after <= now)
                    .order_by(NotificationTable.send_after)
                    .limit(_BATCH)
                    .with_for_update(skip_locked=True)
                )
            ).scalars()
        )
        for row in rows:
            row.send_after = now + _LEASE
            row.attempts += 1
        await db.commit()
        for row in rows:
            await db.refresh(row)
            db.expunge(row)
    return rows


async def _close(row: NotificationTable, status: str, code: str | None = None) -> None:
    """End a row. An agent's text goes with it: it is kept only while it waits."""
    async with SessionLocal() as db:
        await db.execute(
            update(NotificationTable)
            .where(NotificationTable.id == row.id, NotificationTable.status == "pending")
            .values(status=status, error_code=code, message=None)
        )
        await db.commit()


async def _told(row: NotificationTable, shown: dict[str, Any] | None) -> None:
    """End a row that a phone took, whatever became of it while it was on its way.

    Answered in that moment, it was dropped as not sent, and yet it stands on the phones:
    it is taken off them now.
    """
    async with SessionLocal() as db:
        now = await db.get(NotificationTable, row.id, with_for_update=True)
        if now is None:
            return
        answered = now.error_code == "ANSWERED"
        now.status, now.error_code, now.message, now.shown = "sent", None, None, shown
        if answered:
            await db.flush()
            await withdraw(db, NotificationTable.id == row.id)
        await db.commit()


async def _again(row: NotificationTable, error: PushUnavailable) -> None:
    """Try later: what Google asked for, or longer after each failure."""
    wait = max(error.retry_after or 0, min(_FIRST_RETRY_SECONDS * 3 ** (row.attempts - 1), _MAX_RETRY_SECONDS))
    async with SessionLocal() as db:
        await db.execute(
            update(NotificationTable)
            .where(NotificationTable.id == row.id, NotificationTable.status == "pending")
            .values(send_after=_now() + timedelta(seconds=wait), error_code=error.code)
        )
        await db.commit()


@dataclass(frozen=True, slots=True)
class _Subject:
    """The chat, the workflow or the schedule a notification is about."""

    title: str
    #: Its latest word takes the place of the one before, on the phone.
    tag: str
    ids: dict[str, str]


async def _subject(row: NotificationTable) -> _Subject | None:
    """What the row is about, or ``None`` when it was deleted.

    Read now and not kept in the row: a chat gets its title a moment after its
    first answer, and a deleted one leaves no title behind.
    """
    async with SessionLocal() as db:
        if row.target_kind == "workflow":
            run = await db.get(WorkflowRunTable, row.target_id)
            if run is None:
                return None
            return _Subject(title_of(run.workflow_name), run.workflow_id, {"workflowId": run.workflow_id})
        if row.target_kind == "schedule":
            task = await db.get(ScheduledTaskTable, row.target_id)
            if task is None:
                return None
            # Without a name of its own: its instructions are the person's words.
            return _Subject(title_of(task.title), task.id, {"scheduleId": task.id})
        chat = (
            await db.execute(
                select(ConversationTable.id, ConversationTable.title, ConversationTable.is_private)
                .where(ConversationTable.id == row.conversation_id)
            )
        ).first()
        if chat is None:
            return None
        first_words = await db.scalar(
            select(MessageTable.content)
            .where(MessageTable.conversation_id == chat.id, MessageTable.sender == "user")
            .order_by(MessageTable.created_at)
            .limit(1)
        )
        schedule_id = await db.scalar(select(MessageTable.scheduled_task_id).where(MessageTable.id == row.target_id))
    # A private chat keeps its title to itself, on the lock screen too. So does one
    # no model has named: its title is the start of what the person wrote.
    hidden = chat.is_private or chat.title == _preview(first_words)
    ids = {"conversationId": chat.id}
    if schedule_id:
        ids["scheduleId"] = schedule_id
    return _Subject(title_of(None if hidden else chat.title), chat.id, ids)


@dataclass(frozen=True, slots=True)
class _Phone:
    """One phone of the person: where it is reached, what it speaks, and what its app can do."""

    session_id: str
    token: str
    language: str | None
    withdraws: bool


def _own_tag(row: NotificationTable, subject: _Subject) -> str:
    """A tag no other notification has. The chat's or workflow's id comes first, so the app can
    clear all that is about it when it is opened."""
    return f"{subject.tag}:{row.id}"


def _message(row: NotificationTable, subject: _Subject, phone: _Phone) -> PushMessage:
    # What an agent says stays on the phone: "Your answer is ready", a moment later, must not take
    # its place. A question stays until it is taken off, where the app can do that; elsewhere the
    # next news of the chat is what replaces it.
    alone = row.kind == "from_agent" or (row.kind == "needs_you" and phone.withdraws)
    return PushMessage(
        title=subject.title,
        text=row.message or text_of(row.kind, row.failed, phone.language, target_kind=row.target_kind),
        data={"kind": row.kind, "targetKind": row.target_kind, "targetId": row.target_id, **subject.ids},
        tag=_own_tag(row, subject) if alone else subject.tag,
        ttl_seconds=int(_WORTH_TELLING.total_seconds()),
    )


async def _phones(user_id: str) -> list[_Phone]:
    """This person's phones."""
    async with SessionLocal() as db:
        chosen = await db.scalar(select(UserPreferencesTable.ui_language).where(UserPreferencesTable.user_id == user_id))
        rows = await db.execute(
            select(PushDeviceTable.session_id, PushDeviceTable.token, PushDeviceTable.language,
                   PushDeviceTable.withdraws)
            .where(PushDeviceTable.user_id == user_id)
        )
        return [_Phone(session_id, token, chosen or language, withdraws)
                for session_id, token, language, withdraws in rows]


async def _forget(session_id: str, token: str) -> None:
    """Drop a dead address, unless the phone gave a new one meanwhile."""
    async with SessionLocal() as db:
        await db.execute(
            delete(PushDeviceTable).where(PushDeviceTable.session_id == session_id, PushDeviceTable.token == token)
        )
        await db.commit()


async def _send(sender: PushSender, row: NotificationTable) -> None:
    """Take one claimed row to its end, or to its next try."""
    if _now() - row.created_at > _WORTH_TELLING:
        await _close(row, "dropped", "TOO_LATE")
        return
    if row.attempts > _MAX_ATTEMPTS:
        await _close(row, "failed", "GAVE_UP")
        return
    phones = await _phones(row.user_id)
    taking_off = row.kind == "withdraw"
    own_tag = ""
    messages: list[PushMessage | PushWithdrawal]
    if taking_off:
        # Nothing of the chat is read: it may be deleted, and its question still stands there.
        phones = [phone for phone in phones if phone.session_id in row.shown["phones"]]
        # Kept as long as the question itself: a phone that is off may get both only in the morning.
        messages = [PushWithdrawal(row.shown["tag"], int(_WORTH_TELLING.total_seconds()))] * len(phones)
    else:
        subject = await _subject(row)
        if subject is None:
            await _close(row, "dropped", "DELETED")
            return
        own_tag = _own_tag(row, subject)
        messages = [_message(row, subject, phone) for phone in phones]
    results = await asyncio.gather(
        *(sender.send(phone.token, message) for phone, message in zip(phones, messages, strict=True)),
        return_exceptions=True,
    )
    for phone, result in zip(phones, results, strict=True):
        if isinstance(result, PushAddressGone):
            await _forget(phone.session_id, phone.token)
        elif isinstance(result, BaseException) and not isinstance(result, PushError):
            raise result
    errors = [result for result in results if isinstance(result, PushError) and not isinstance(result, PushAddressGone)]
    delivered = sum(result is None for result in results)
    waits = next((error for error in errors if isinstance(error, PushUnavailable)), None)
    # Told again, a phone would ring twice; taking off twice does nothing, so every phone gets its chance.
    if waits is not None and row.attempts < _MAX_ATTEMPTS and (taking_off or not delivered):
        await _again(row, waits)
        return
    if delivered:
        can = [phone.session_id for phone, result in zip(phones, results, strict=True)
               if result is None and phone.withdraws]
        await _told(row, {"tag": own_tag, "phones": can} if row.kind == "needs_you" and can else None)
    elif not errors:
        await _close(row, "dropped", "NO_PHONE")
        return
    else:
        await _close(row, "failed", errors[0].code)
    log = logger.info if delivered else logger.error
    log("notification_sent" if delivered else "notification_failed",
        "Told a person on the phone" if delivered else "Could not tell a person on the phone",
        notification_id=row.id, kind=row.kind, phones=len(phones), delivered=delivered,
        error_code=errors[0].code if errors else "")


async def send_due(sender: PushSender) -> int:
    """Send one batch of what is due; how many rows it took."""
    rows = await _claim(_now())
    for row in rows:
        try:
            await _send(sender, row)
        except Exception:
            # The row keeps its lease and is tried again; the others still go.
            logger.error("notification_send_failed", "A notification could not be sent", notification_id=row.id,
                         exc_info=True)
    return len(rows)


async def prune(now: datetime) -> None:
    """Delete the rows nothing asks about any more."""
    async with SessionLocal() as db:
        await db.execute(delete(NotificationTable).where(NotificationTable.created_at < now - _KEEP))
        await db.commit()


async def run_notification_sender(stop_event: asyncio.Event, sender: PushSender | None) -> None:
    """The background loop. Without a sender (push is not set up) there is nothing to do."""
    if sender is None:
        logger.info("push_off", "Push notifications are not set up")
        return
    pruned_at = datetime.min
    while not stop_event.is_set():
        try:
            while await send_due(sender) == _BATCH and not stop_event.is_set():
                pass
            if _now() - pruned_at > _PRUNE_EVERY:
                await prune(_now())
                pruned_at = _now()
        except SQLAlchemyError:
            logger.error("notification_loop_failed", "The notification loop could not reach the database", exc_info=True)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=_POLL_SECONDS)
        except TimeoutError:
            continue
    await sender.close()
