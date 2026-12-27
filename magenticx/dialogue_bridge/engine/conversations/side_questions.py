"""``/btw``: a quick question about a conversation, answered on the side.

The question never becomes a message: the bridge writes the branch on screen
as text (:func:`conversation_text`), with what the running answer has done so
far, and asks the agents service for one side call on the conversation
agent's own main model (``POST /side-questions/answer``). The run is not
touched, the agent never sees the question, and nothing is stored.
"""
from typing import Any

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
from engine.conversations.titles import branch_messages
from engine.inference.runs.manager import inference_run_manager
from schema import SideAnswerOut

logger = get_logger(__name__)

_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/side-questions/answer"

#: The most text one question is answered from: about 15,000 tokens on the user's key.
CONVERSATION_MAX_CHARS = 60_000
#: One message's share of it; a longer one is cut at its end.
MESSAGE_MAX_CHARS = 12_000
#: A running answer's tool calls: what it asked for, and the start of what came back.
TOOL_ARGS_MAX_CHARS = 300
TOOL_RESULT_MAX_CHARS = 1_500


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


def progress_text(events: list[dict[str, Any]]) -> str:
    """A running answer so far, in order: what the agent wrote and the tools it called.

    Only the main agent's own steps, its thoughts left out. The newest steps
    are kept when it is too long: they are what "what are you doing?" asks about.
    """
    steps: list[str] = []
    calls: dict[str, int] = {}
    for event in events:
        event_type = event.get("type")
        call_id = str(event.get("toolCallId") or "")
        if event_type in ("TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CHUNK"):
            steps.append(str(event.get("delta") or "").strip())
        elif event_type == "TOOL_CALL_START":
            calls[call_id] = len(steps)
            steps.append(f"[used the tool {event.get('toolCallName') or 'tool'}]")
        elif event_type == "TOOL_CALL_ARGS" and call_id in calls:
            steps[calls[call_id]] += f" with {_cut(str(event.get('delta') or ''), TOOL_ARGS_MAX_CHARS)}"
        elif event_type == "TOOL_CALL_RESULT" and call_id in calls:
            steps[calls[call_id]] += f"\n→ {_cut(str(event.get('content') or ''), TOOL_RESULT_MAX_CHARS)}"
    text = "\n".join(step for step in steps if step)
    return text if len(text) <= MESSAGE_MAX_CHARS else "…" + text[-MESSAGE_MAX_CHARS:].lstrip()


def conversation_text(branch: list[MessageTable], limit: int | None = None) -> str | None:
    """The branch as text, newest messages first to be kept, within ``limit`` (``CONVERSATION_MAX_CHARS``).

    A message still being written is read from the live run. ``None`` when
    there is nothing to read.
    """
    kept: list[str] = []
    room = limit or CONVERSATION_MAX_CHARS
    for message in reversed(branch):
        live = inference_run_manager.live_events(message.id)
        if live is not None:
            text = f"Agent (still working, so far):\n{progress_text(live) or '(nothing yet)'}"
        else:
            text = _message_text(message)
        if text is None:
            continue
        if len(text) > room:
            kept.append("[earlier messages left out]")
            break
        kept.append(text)
        room -= len(text)
    return "\n\n".join(reversed(kept)) or None


async def answer_side_question(
    db: AsyncSession, user_id: str, conversation: ConversationTable, leaf_message_id: str, question: str
) -> str:
    """The answer to ``question``, from the branch ending at ``leaf_message_id`` alone.

    The conversation is the caller's own, loaded with its messages. ``422``
    when there is nothing to answer from, and what :func:`ask_about` raises.
    """
    conversation_as_text = conversation_text(branch_messages(list(conversation.messages or []), leaf_message_id))
    if conversation_as_text is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "nothing_to_answer_from", "message": "There is nothing to ask about yet."})
    return await ask_about(db, user_id, conversation, conversation_as_text, question)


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
