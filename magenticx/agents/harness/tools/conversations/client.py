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
    """The bridge did not do it; the message is written for the agent."""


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

    async def post(self, action: str, body: dict[str, Any]) -> dict[str, Any]:
        """Call ``/v1/internal/conversations/{id}/{action}`` and return its JSON.

        Raises :class:`ConversationCallError` for a refusal, with the bridge's
        reason, and for a call whose outcome is unknown.
        """
        url = f"{settings.bridge.conversations_url}/{quote(self.conversation_id, safe='')}/{action}"
        timeout = httpx.Timeout(
            settings.bridge.request_timeout_seconds, connect=settings.bridge.connect_timeout_seconds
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
                "No answer came back, so it may or may not have been done. Check with list_conversations before "
                "trying again."
            ) from exc
        if response.is_success:
            return response.json()
        logger.info("conversation_tool_refused", "The bridge refused a conversation tool's call",
                    action=action, status_code=response.status_code)
        raise ConversationCallError(_reason(response))


def _reason(response: httpx.Response) -> str:
    """The bridge's own reason for a refusal (``detail``, or its ``message``), or a generic one."""
    try:
        detail = response.json().get("detail")
    except (ValueError, AttributeError):
        detail = None
    if isinstance(detail, dict):
        detail = detail.get("message")
    if response.status_code < 500 and isinstance(detail, str) and detail.strip():
        return detail.strip()
    return "It could not be done right now."
