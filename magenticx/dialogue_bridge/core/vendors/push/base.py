"""What a push sender is: the ``PushSender`` interface, its message and its errors."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol


@dataclass(frozen=True, slots=True)
class PushMessage:
    """A notification as the phone shows it, and the ids the app opens on a tap."""

    title: str
    text: str
    data: dict[str, str] = field(default_factory=dict)
    #: A later message with the same tag replaces the earlier one on the phone.
    tag: str = ""
    #: How long it is kept for a phone that is off.
    ttl_seconds: int = 3600


@dataclass(frozen=True, slots=True)
class PushWithdrawal:
    """Takes a shown notification off the phone again. The phone shows nothing of it: the app does
    the work, so it goes only to an app that knows how."""

    #: The tag the notification was sent with.
    tag: str
    ttl_seconds: int


class PushError(Exception):
    """A message was not taken. ``code`` is short and safe to log and store."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class PushUnavailable(PushError):
    """Not now: worth another try, after ``retry_after`` seconds when the sender names them."""

    def __init__(self, code: str, retry_after: float | None = None) -> None:
        super().__init__(code)
        self.retry_after = retry_after


class PushRejected(PushError):
    """The message or our set-up is wrong: another try gives the same answer."""


class PushAddressGone(PushError):
    """The address is dead (the app was removed, or got a new one): forget it."""


class PushSender(Protocol):
    """Delivers one message to one phone."""

    async def send(self, token: str, message: PushMessage | PushWithdrawal) -> None:
        """Hand the message over; raises a ``PushError`` when it is not taken."""
        ...

    async def close(self) -> None:
        """Close what the sender keeps open."""
        ...
