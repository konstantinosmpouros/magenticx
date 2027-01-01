"""The bridge calls behind the conversation tools.

The bridge owns the conversations and checks every call again: that this answer
is being written for this user, in a chat where the agent may do this, and that
each conversation named is theirs. This side only carries the call and turns a
refusal into words the agent can act on.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote

import httpx

from core.http.peers import peer_client
from core.logging import get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings

logger = get_logger(__name__)


class ConversationCallError(Exception):
    """The bridge did not do it; the message is written for the agent.

    ``status`` is the refusal's HTTP status, or None when no answer came back:
    then it may have been done all the same. ``detail`` is the refusal's own.
    """

    def __init__(self, message: str, *, status: int | None = None, detail: Any = None) -> None:
        super().__init__(message)
        self.status = status
        self.detail = detail


@dataclass(frozen=True)
class ConversationCaller:
    """The answer the tools act for: bound once per run, never an argument of a tool."""

    user_id: str
    conversation_id: str
    run_id: str
    #: One change at a time, in the order the agent made them.
    changing: asyncio.Lock = field(default_factory=asyncio.Lock, compare=False)
    #: What this answer renamed: id -> (the title before, the title now).
    renamed: dict[str, tuple[str, str]] = field(default_factory=dict, compare=False)

    def title_now(self, conversation_id: str, title: str) -> str:
        """The title to name it by, when a rename approved in the same step came first.

        The user saw both titles on that rename's card. Any other title is sent
        as it is, for the bridge to refuse.
        """
        before_and_now = self.renamed.get(conversation_id)
        return before_and_now[1] if before_and_now and title.strip() in before_and_now else title

    async def post(
        self, action: str, body: dict[str, Any], *, check_with: str = "list_conversations", timeout_seconds: float | None = None,
    ) -> dict[str, Any]:
        """Call ``/v1/internal/conversations/{id}/{action}`` and return its JSON.

        ``check_with`` names the tool that shows whether a call without an answer was done;
        ``timeout_seconds`` is for a call that takes longer than the bridge's usual ones.
        Raises :class:`ConversationCallError` for a refusal, with the bridge's
        reason, and for a call whose outcome is unknown.
        """
        url = f"{settings.bridge.conversations_url}/{quote(self.conversation_id, safe='')}/{action}"
        timeout = httpx.Timeout(
            timeout_seconds or settings.bridge.request_timeout_seconds, connect=settings.bridge.connect_timeout_seconds
        )
        try:
            async with peer_client("bridge", timeout) as client:
                response = await client.post(
                    url,
                    json={"user_id": self.user_id, "run_id": self.run_id, **body},
                    headers=internal_service_headers(),
                )
        except httpx.HTTPError as exc:
            logger.warning("conversation_tool_failed", "A conversation tool could not reach the bridge",
                           action=action, failure_reason=type(exc).__name__)
            raise ConversationCallError(
                f"No answer came back, so it may or may not have been done. Check with {check_with} before "
                "trying again."
            ) from exc
        if response.is_success:
            return response.json()
        logger.info("conversation_tool_refused", "The bridge refused a conversation tool's call",
                    action=action, status_code=response.status_code)
        detail = _detail(response)
        raise ConversationCallError(
            _reason(response.status_code, detail), status=response.status_code, detail=detail)


def _detail(response: httpx.Response) -> Any:
    try:
        return response.json().get("detail")
    except (ValueError, AttributeError):
        return None


def _reason(status: int, detail: Any) -> str:
    """The bridge's own reason for a refusal (``detail``, or its ``message``), or a generic one."""
    if isinstance(detail, dict):
        detail = detail.get("message")
    if status < 500 and isinstance(detail, str) and detail.strip():
        return detail.strip()
    return "It could not be done right now."
