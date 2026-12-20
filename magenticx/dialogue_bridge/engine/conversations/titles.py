"""Conversation titles written by the conversation agent's own main model (plan 47 §3.6).

Two ways in, one call to the agents service (``POST /titles/generate``):

* **The first title** of a new conversation (:func:`resolve_conversation_title`):
  a side call, skipped — never failed — when the agent's main model is
  unknown or its provider is not active; the fallback title is used then.
  A conversation started by a run is not held up by it: it opens under the
  fallback title and :func:`title_in_background` writes the generated one
  while the agent answers; the run's end waits a moment for it
  (:func:`settle_pending_title`), so the end frame carries it to the sidebar.
* **``/rename`` with no text** (:func:`retitle_conversation`): the user asks
  for a title for the branch on screen. The branch is read root → leaf
  (parent links; the message tree is append-only with sibling branches),
  trimmed to a bounded excerpt (:func:`branch_excerpt`), titled, and saved
  like a manual rename. Asked for explicitly, so a provider that is off is
  the plan 47 ``409 provider_inactive`` the UI's banner understands.

Both send the user's **effective main model** (default + their ``main``
override) as ``model`` and only that provider's key; agents runs it at the
lowest effort the model lists. No other model or provider is ever tried.
"""
import asyncio
import random
from typing import Any, Dict, List, Optional

import httpx
from fastapi import HTTPException, status
from sqlalchemy import update
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from schema import MessageIn, TitleOut
from core.database import ConversationTable, MessageTable, SessionLocal
from core.logging import get_context, get_logger
from core.http.peers import peer_client
from core.settings import settings
from core.security.internal_trust import internal_service_headers
from core.error_handling import upstream_error_handler
from engine.account.providers import access as provider_access
from engine.account.providers import delivery as provider_delivery
from engine.account.providers import lifecycle as provider_lifecycle
from engine.account.providers import offering as provider_offering
from engine.agents import model_availability
from engine.conversations.conversations import _preview

logger = get_logger(__name__)

_TITLE_ENDPOINT = f"{settings.upstream.agents_service_url.rstrip('/')}/titles/generate"

#: How long a run's end waits for its conversation's title still being written.
TITLE_SETTLE_SECONDS = 5.0

#: Titles being written for new conversations, by conversation id: held so the
#: event loop keeps the task, and so the run's end can wait for it.
_pending_titles: dict[str, "asyncio.Task[None]"] = {}


class TitleGenerationError(Exception):
    """No usable title came back from the agents service.

    ``provider`` is set when the provider rejected the key (agents' ``401
    provider_key_invalid``; that provider is now ``broken``).
    """

    def __init__(self, reason: str, *, provider: Optional[str] = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.provider = provider


def _message_to_chain_payload(message: MessageIn) -> List[Dict[str, Any]]:
    """Convert the inbound first message into the multimodal payload expected by the agents endpoint."""
    content_parts: List[Dict[str, Any]] = []
    attachments = message.attachments or []
    other_files: List[str] = []

    if message.content:
        content_parts.append({"type": "text", "text": message.content.strip()})

    for attachment in attachments:
        mime = (attachment.mime or "").lower()
        if mime.startswith("image/") and attachment.dataB64:
            data_url = f"data:{attachment.mime};base64,{attachment.dataB64}"
            content_parts.append(
                {
                    "type": "image_url",
                    "image_url": {
                        "url": data_url,
                        "detail": "auto",
                    },
                }
            )
        else:
            label = attachment.name or "attachment"
            other_files.append(label)

    if other_files:
        summary = "Attachments included:\n" + "\n".join(f"- {name}" for name in other_files)
        content_parts.append({"type": "text", "text": summary})

    if not content_parts:
        content_parts.append({"type": "text", "text": ""})

    if len(content_parts) == 1 and content_parts[0]["type"] == "text":
        payload_content: Any = content_parts[0]["text"]
    else:
        payload_content = content_parts

    return [{"role": "user", "content": payload_content}]


async def resolve_conversation_title(
    first_message: MessageIn,
    explicit_title: Optional[str],
    agent_name: Optional[str],
    agent_id: Optional[str],
    *,
    user_id: str,
    model: Optional[str],
) -> str:
    """The new conversation's title: the one given, else a generated one, else a fallback.

    ``model`` is the agent's effective main model for this user (``None``:
    unknown, the title is not generated).
    """
    resolved = (explicit_title or "").strip() or None
    if resolved:
        return resolved
    generated = await generate_conversation_title(first_message, user_id=user_id, model=model)
    if generated:
        return generated
    title = fallback_title(first_message, agent_name)
    logger.info(
        "title_generation_fallback_used",
        "Conversation title fallback was used",
        agent_id=agent_id,
        fallback_source="preview" if _preview(first_message.content) else ("agent_name" if agent_name else "default"),
    )
    return title


def fallback_title(first_message: MessageIn, agent_name: Optional[str]) -> str:
    """The title a conversation has while none is generated: its first words, else the agent's name."""
    return _preview(first_message.content) or agent_name or "New conversation"


def title_in_background(
    conversation_id: str,
    first_message: MessageIn,
    *,
    fallback: str,
    user_id: str,
    model: Optional[str],
) -> None:
    """Write a generated title for a conversation that opened under ``fallback``, off the request.

    Called once the conversation is committed. The title call takes seconds;
    the agent's first words should not wait for it.
    """
    task = asyncio.create_task(
        _write_generated_title(conversation_id, first_message, fallback=fallback, user_id=user_id, model=model)
    )
    _pending_titles[conversation_id] = task
    task.add_done_callback(lambda _task: _pending_titles.pop(conversation_id, None))


async def _write_generated_title(
    conversation_id: str,
    first_message: MessageIn,
    *,
    fallback: str,
    user_id: str,
    model: Optional[str],
) -> None:
    """Generate the title and save it, unless the conversation was renamed meanwhile."""
    generated = await generate_conversation_title(first_message, user_id=user_id, model=model)
    if not generated or generated == fallback:
        return
    try:
        async with SessionLocal() as db:
            # Only over the fallback: a rename the user made meanwhile stays.
            await db.execute(
                update(ConversationTable)
                .where(ConversationTable.id == conversation_id, ConversationTable.title == fallback)
                .values(title=generated)
            )
            await db.commit()
    except SQLAlchemyError as exc:
        logger.warning("title_background_write_failed", "The generated title could not be saved",
                       conversation_id=conversation_id, error_type=type(exc).__name__)


async def settle_pending_title(conversation_id: str, timeout: float = TITLE_SETTLE_SECONDS) -> None:
    """Wait (briefly) for the conversation's title still being written, if any.

    A run's end frame carries the conversation's summary; waiting here lets a
    quick answer still bring its generated title to the sidebar. Never waits
    longer than ``timeout`` and never cancels the write (``shield``).
    """
    task = _pending_titles.get(conversation_id)
    if task is None:
        return
    try:
        await asyncio.wait_for(asyncio.shield(task), timeout)
    except asyncio.TimeoutError:
        logger.info("title_settle_timed_out", "A run ended before its conversation's title was written",
                    conversation_id=conversation_id)


async def generate_conversation_title(message: MessageIn, *, user_id: str, model: Optional[str]) -> Optional[str]:
    """A generated title for a new conversation's first message, or ``None`` (the fallback is used).

    A side call: no main model, its provider not active, or any upstream
    failure → ``None``, never an error and never another provider.
    """
    if not model:
        logger.info("title_generation_skipped", "The agent's main model is unknown; no title generated")
        return None
    credentials = await provider_delivery.side_call_credentials(user_id, model, kind="title")
    if credentials is None:
        logger.info("title_generation_skipped", "The main model's provider is not active; no title generated")
        return None
    try:
        titles = await _request_titles(_message_to_chain_payload(message), user_id=user_id, model=model,
                                       credentials=credentials)
    except TitleGenerationError:
        return None
    return _pick(titles)


def _pick(titles: List[str]) -> str:
    """One of the candidates at random, so a retitle can come back different."""
    selected_index = random.randrange(len(titles))  # nosec B311
    logger.info("title_generation_succeeded", "Conversation title generated successfully",
                title_length=len(titles[selected_index]), candidate_count=len(titles),
                selected_index=selected_index)
    return titles[selected_index]


async def _request_titles(
    user_input: List[Dict[str, Any]],
    *,
    user_id: str,
    model: str,
    credentials: provider_delivery.ProviderKeys,
) -> List[str]:
    """``POST /titles/generate`` on ``model`` with only its provider's key; the cleaned candidates.

    Raises :class:`TitleGenerationError` for a skipped call (``204``), an
    HTTP error (a ``401 provider_key_invalid`` marks the provider broken and
    is reported with it), an unreachable service, an invalid payload or too
    few usable candidates. Each is logged here.
    """
    payload = {"user_input": user_input, "model": model}
    upstream_headers = internal_service_headers(get_context().get("request_id"))
    upstream_headers.update(provider_delivery.credentials_header(credentials))
    try:
        async with peer_client(settings.http.generation_timeout) as client:
            response = await upstream_error_handler.run_with_retries(
                logger,
                lambda: client.post(_TITLE_ENDPOINT, json=payload, headers=upstream_headers),
                upstream_service="agents",
                operation="title_generation",
            )
            response.raise_for_status()
    except httpx.HTTPStatusError as exc:
        broken = await provider_lifecycle.broken_from_response(user_id, exc.response, source="title")
        upstream_error_handler.log_http_error(
            logger,
            exc,
            event="title_generation_failed",
            message="Conversation title generation returned an HTTP error",
            upstream_service="agents",
            operation="title_generation",
        )
        raise TitleGenerationError("http_error", provider=broken) from exc
    except httpx.RequestError as exc:
        upstream_error_handler.log_request_error(
            logger,
            exc,
            event="title_generation_unreachable",
            message="Conversation title generation service could not be reached",
            upstream_service="agents",
            operation="title_generation",
        )
        raise TitleGenerationError("unreachable") from exc

    if response.status_code == 204:
        logger.info("title_generation_skipped", "The agents service had no key for the main model; no title")
        raise TitleGenerationError("skipped")
    try:
        result = TitleOut.model_validate(response.json())
    except ValueError as exc:  # invalid JSON or a payload outside the contract
        upstream_error_handler.log_invalid_response(
            logger,
            exc,
            event="title_generation_invalid_payload",
            message="Conversation title generation returned an invalid payload",
            upstream_service="agents",
            operation="title_generation",
        )
        raise TitleGenerationError("invalid_payload") from exc

    titles: List[str] = []
    seen: set[str] = set()
    for raw_title in result.titles or []:
        title = (raw_title or "").strip()
        if not title:
            continue
        if len(title) > settings.generation.title_max_len:
            title = title[:settings.generation.title_max_len].rstrip()
        key = title.casefold()
        if key in seen:
            continue
        seen.add(key)
        titles.append(title)

    if len(titles) < settings.generation.title_min_candidates:
        logger.warning(
            "title_generation_insufficient_candidates",
            "Conversation title generation returned too few usable candidates",
            upstream_service="agents",
            candidate_count=len(titles),
            failure_reason="insufficient_candidates",
        )
        raise TitleGenerationError("insufficient_candidates")
    return titles


# ---------------------------------------------------------------------------
# /rename with no text: a title for the branch on screen
# ---------------------------------------------------------------------------
def branch_messages(messages: List[MessageTable], leaf_message_id: str) -> List[MessageTable]:
    """The branch ending at ``leaf_message_id``, root first, following parent links.

    404 when the leaf is not a message of this conversation; 422 when the
    chain is broken or cyclic (it never should be: the tree is append-only).
    """
    lookup = {message.id: message for message in messages}
    current = lookup.get(leaf_message_id)
    if current is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Message not found in this conversation.")
    branch: List[MessageTable] = []
    seen: set[str] = set()
    while current is not None:
        if current.id in seen:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Conversation branch is cyclic.")
        seen.add(current.id)
        branch.append(current)
        parent_id = current.parent_message_id
        if not parent_id:
            break
        current = lookup.get(parent_id)
        if current is None:
            raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                                detail="Conversation branch is incomplete.")
    branch.reverse()
    return branch


def _message_line(message: MessageTable) -> Optional[str]:
    """One message as ``User: …`` / ``Assistant: …``, capped; ``None`` for nothing to read.

    A task notification is the platform's wake-up row, not the user's words,
    so it is left out; a message with only files names them.
    """
    if getattr(message, "kind", None) is not None or message.sender not in ("user", "ai"):
        return None
    text = " ".join((message.content or "").split())
    if not text:
        names = [a.file_name for a in (getattr(message, "attachments", None) or []) if getattr(a, "file_name", None)]
        text = f"(attached: {', '.join(names)})" if names else ""
    if not text:
        return None
    cap = settings.generation.title_branch_message_max_chars
    if len(text) > cap:
        text = text[:cap].rstrip() + "…"
    return f"{'User' if message.sender == 'user' else 'Assistant'}: {text}"


def branch_excerpt(branch: List[MessageTable]) -> Optional[str]:
    """A bounded excerpt of a branch to title: its first user message and its last few turns.

    The first user message says what the conversation set out to do; the
    latest turns say where it went. Each message is capped at
    ``title_branch_message_max_chars``, the tail is the last
    ``title_branch_tail_messages`` messages, and the oldest of them are
    dropped until the whole fits ``title_branch_max_chars``. ``None`` when
    the branch has nothing to read.
    """
    lines = [(index, line) for index, message in enumerate(branch) if (line := _message_line(message))]
    if not lines:
        return None
    first = next(((i, line) for i, line in lines if line.startswith("User: ")), lines[0])
    tail = [item for item in lines[-settings.generation.title_branch_tail_messages:] if item[0] != first[0]]
    budget = settings.generation.title_branch_max_chars - len(first[1])
    while tail and sum(len(line) + 2 for _, line in tail) > budget:
        tail.pop(0)
    parts = [first[1]]
    if tail and tail[0][0] > first[0] + 1:
        parts.append("[…]")  # messages in between were left out
    parts.extend(line for _, line in tail)
    return "\n\n".join(parts)


async def retitle_conversation(
    db: AsyncSession, user_id: str, conversation: ConversationTable, leaf_message_id: str
) -> ConversationTable:
    """Write a new title for the branch ending at ``leaf_message_id`` and save it like a manual rename.

    The conversation is the caller's own, loaded with its messages
    (``validate_convId_full``). Runs on the conversation agent's effective
    main model: ``409 provider_inactive`` / ``provider_key_invalid`` or
    ``428 provider_key_missing`` when its provider cannot be used (nothing
    else is tried), ``422`` when there is nothing to title or no model,
    ``502`` when no usable title came back.
    """
    branch = branch_messages(list(conversation.messages or []), leaf_message_id)
    excerpt = branch_excerpt(branch)
    if excerpt is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "nothing_to_title", "message": "There is nothing to title yet."})
    agent = conversation.agent
    model = await model_availability.main_model_spec(db, user_id, agent) if agent is not None else None
    provider_id = provider_offering.provider_of_spec(model)
    if not model or provider_id is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                            detail={"code": "model_unavailable",
                                    "message": "This conversation's agent has no model to write a title with."})
    try:
        credentials = await provider_delivery.credentials_for(user_id, [provider_id], kind="title", specs=[model])
    except provider_access.ProviderAccessError as exc:
        raise exc.to_http(agent_id=conversation.agent_id) from exc
    user_input = [{"role": "user", "content": f"Conversation excerpt to title:\n\n{excerpt}"}]
    try:
        titles = await _request_titles(user_input, user_id=user_id, model=model, credentials=credentials)
    except TitleGenerationError as exc:
        if exc.provider is not None:
            raise provider_access.ProviderAccessError(provider_access.CODE_INVALID, [exc.provider]).to_http(
                agent_id=conversation.agent_id) from exc
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY,
                            detail="Could not write a title right now. Please try again.") from exc
    title = _pick(titles)
    conversation.title = title
    await db.commit()
    await db.refresh(conversation, attribute_names=["title", "updated_at", "last_message_preview", "agent"])
    logger.info("conversation_renamed", "Conversation title updated", title_length=len(_preview(title) or ""),
                new_title=_preview(title), conversation_id=conversation.id, agent_id=conversation.agent_id,
                source="generated", branch_messages=len(branch), excerpt_chars=len(excerpt))
    return conversation
