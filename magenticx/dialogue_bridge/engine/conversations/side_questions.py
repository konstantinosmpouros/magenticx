"""A question the platform asks about a conversation, answered on the side.

Today's one is the recap (``recap.py``). The bridge writes the branch as text
(:func:`conversation_text`) and asks the agents service for one side call on
the conversation agent's own main model (``POST /side-questions/answer``). It
is no message of the conversation, and the agent never sees it.
"""
import httpx
from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConversationTable, MessageTable
from core.error_handling import upstream_error_handler
from core.http.peers import peer_client
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.settings import settings
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.conversations.side_calls import key_refused, main_model_access
from schema import SideAnswerOut

logger = get_logger(__name__)

_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/side-questions/answer"

#: One message's share of it; a longer one is cut at its end.
MESSAGE_MAX_CHARS = 12_000


def _cut(text: str, limit: int) -> str:
    return text if len(text) <= limit else text[:limit].rstrip() + "…"


def _message_text(message: MessageTable) -> str | None:
    """One settled message as ``User: …`` / ``Agent: …``; ``None`` for nothing to read.

    A task notification is the platform's wake-up row, not the user's words.
    Attached files are named: their contents are not part of the text.
    """
    if message.kind is not None or message.sender not in ("user", "ai"):
        return None
    parts = [(message.content or "").strip()]
    names = [attachment.file_name for attachment in message.attachments or [] if attachment.file_name]
    if names:
        parts.append(f"(attached: {', '.join(names)})")
    text = "\n".join(part for part in parts if part)
    if not text:
        return None
    return f"{'User' if message.sender == 'user' else 'Agent'}: {_cut(text, MESSAGE_MAX_CHARS)}"


def conversation_text(branch: list[MessageTable], limit: int) -> str | None:
    """The branch as text, newest messages first to be kept, within ``limit`` characters.

    ``None`` when there is nothing to read.
    """
    kept: list[str] = []
    room = limit
    for message in reversed(branch):
        text = _message_text(message)
        if text is None:
            continue
        if len(text) > room:
            kept.append("[earlier messages left out]")
            break
        kept.append(text)
        room -= len(text)
    return "\n\n".join(reversed(kept)) or None


async def ask_about(
    db: AsyncSession, user_id: str, conversation: ConversationTable, conversation_as_text: str, question: str
) -> str:
    """One side call: ``question`` answered from ``conversation_as_text`` by the conversation agent's main model.

    ``422`` without a model, the provider refusals of :func:`main_model_access`,
    ``502`` when no answer came back.
    """
    model, credentials = await main_model_access(db, user_id, conversation, kind="side_question")
    headers = internal_service_headers(get_context().get("request_id"))
    headers.update(provider_delivery.credentials_header(credentials))
    unavailable = HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                                detail="Could not answer right now. Please try again.")
    # The answer takes seconds: the database connection is not held meanwhile.
    await db.commit()
    try:
        async with peer_client(settings.http.generation_timeout) as client:
            response = await client.post(
                _ENDPOINT, headers=headers,
                json={"question": question, "conversation": conversation_as_text, "model": model},
            )
            response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        refused = await provider_lifecycle.broken_from_response(user_id, exc.response, source="side_question")
        upstream_error_handler.log_http_error(
            logger, exc, event="side_question_failed", message="A side question returned an HTTP error",
            upstream_service="agents", operation="side_question",
        )
        raise (key_refused(conversation, refused) if refused else unavailable) from exc
    except httpx.RequestError as exc:
        upstream_error_handler.log_request_error(
            logger, exc, event="side_question_unreachable", message="A side question could not reach the agents service",
            upstream_service="agents", operation="side_question",
        )
        raise unavailable from exc
    if response.status_code == status.HTTP_204_NO_CONTENT:
        raise unavailable
    try:
        answer = SideAnswerOut.model_validate(response.json()).answer.strip()
    except (ValidationError, ValueError) as exc:
        upstream_error_handler.log_invalid_response(
            logger, exc, event="side_question_invalid_payload", message="A side question returned an invalid payload",
            upstream_service="agents", operation="side_question",
        )
        raise unavailable from exc
    logger.info("side_question_answered", "Side question answered", conversation_id=conversation.id,
                question_chars=len(question), conversation_chars=len(conversation_as_text), answer_chars=len(answer))
    return answer
