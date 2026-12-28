import base64

from fastapi import HTTPException, status
from core.logging import EventLogger

from core.database import MessageTable


def nearest_committed_ai(messages: list[MessageTable], start_message_id: str | None) -> MessageTable | None:
    """Walk parent links from ``start_message_id`` (inclusive) and return the
    nearest AI message that committed a durable checkpoint — i.e. carries both
    ``checkpoint_thread_id`` and ``checkpoint_id``. Returns None when no such
    ancestor exists (a brand-new conversation, a pre-migration branch, or a
    shared-continue copy).

    This single walk drives both branch-thread allocation (``send`` inherits
    the nearest committed ancestor's thread; everything else mints fresh) and
    the per-turn delta-vs-fork-vs-full decision in the run task.
    """
    if not start_message_id:
        return None
    lookup = {message.id: message for message in messages}
    current = lookup.get(start_message_id)
    seen: set[str] = set()
    while current is not None and current.id not in seen:
        seen.add(current.id)
        if (
            current.sender == "ai"
            and getattr(current, "checkpoint_thread_id", None)
            and getattr(current, "checkpoint_id", None)
        ):
            return current
        parent_id = current.parent_message_id
        current = lookup.get(parent_id) if parent_id else None
    return None


def find_branch_leaf(messages: list[MessageTable], branch_thread_id: str) -> MessageTable | None:
    """The newest answer on the branch thread ``branch_thread_id``, or None.

    Every run that continues a branch inherits its ``checkpoint_thread_id``
    (``send``), and an edit or retry mints a new one, so the newest AI message
    on the thread is the end of the branch the task was started from. A
    ``send`` on it resumes that thread (the run walks up to the nearest
    committed answer if this one failed before committing).
    """
    on_branch = [m for m in messages if m.sender == "ai" and m.checkpoint_thread_id == branch_thread_id]
    if not on_branch:
        return None
    return max(on_branch, key=lambda m: (m.created_at, m.id))


def answers_up_to(messages: list[MessageTable], message_id: str) -> list[str]:
    """The ids of the AI answers on the path from the root to ``message_id`` (inclusive), root first.

    What a fork sends the agents service with ``fork_from`` (as ``messages``):
    the new branch gets each conversation file as of the latest write one of
    these answers made, so what the source branch wrote after the fork point
    does not come along. Empty when the message is not in the conversation.
    """
    lookup = {message.id: message for message in messages}
    current = lookup.get(message_id)
    answers: list[str] = []
    seen: set[str] = set()
    while current is not None and current.id not in seen:
        seen.add(current.id)
        if current.sender == "ai":
            answers.append(current.id)
        parent_id = current.parent_message_id
        current = lookup.get(parent_id) if parent_id else None
    answers.reverse()
    return answers


def build_path_to_message(messages: list[MessageTable], message_id: str) -> list[MessageTable]:
    """Return the parent-linked lineage ending at a message in this conversation."""
    lookup = {message.id: message for message in messages}
    current = lookup.get(message_id)
    if current is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Message does not belong to this conversation.")

    path: list[MessageTable] = []
    seen: set[str] = set()
    while current is not None:
        if current.id in seen:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Conversation branch is cyclic.")
        seen.add(current.id)
        path.append(current)
        parent_id = current.parent_message_id
        if not parent_id:
            break
        current = lookup.get(parent_id)
        if current is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Conversation branch is incomplete.")

    path.reverse()
    return path


def newest_message_below(messages: list[MessageTable], message_id: str) -> str:
    """The end of the thread that continues from ``message_id``: its newest reply's
    newest reply, and so on; the message itself when nothing follows it.

    ``messages`` must be in the conversation's order (oldest first).
    """
    newest_child = {message.parent_message_id: message.id for message in messages}
    seen = {message_id}
    while (child := newest_child.get(message_id)) is not None and child not in seen:
        seen.add(child)
        message_id = child
    return message_id


def resolve_inference_message_path(
    messages: list[MessageTable],
    parent_message_id: str,
    requested_message_ids: list[str] | None,
) -> list[str]:
    """
    Validate the UI branch hint when provided, then return the authoritative
    DB lineage ending at the parent message. The backend never trusts client
    ordering for the persisted run path.
    """
    if requested_message_ids:
        ordered = validate_and_order_message_path(messages, requested_message_ids)
        for previous, current in zip(ordered, ordered[1:]):
            if current.parent_message_id != previous.id:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="messagePath is not a valid message lineage.")
        if ordered[-1].id != parent_message_id:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="messagePath must end at the inference parent message.")

    return [message.id for message in build_path_to_message(messages, parent_message_id)]


def validate_and_order_message_path(
    messages: list[MessageTable],
    message_ids: list[str] | None,
) -> list[MessageTable]:
    """
    Validate a requested message path and return the corresponding messages
    in the exact requested order.
    """
    if not message_ids:
        return messages

    cleaned_ids: list[str] = []
    for raw_id in message_ids:
        if not isinstance(raw_id, str) or not raw_id.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="messagePath contains invalid ids.",
            )
        cleaned_ids.append(raw_id.strip())

    if len(set(cleaned_ids)) != len(cleaned_ids):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="messagePath contains duplicates.")

    lookup = {message.id: message for message in messages}
    ordered_messages: list[MessageTable] = []
    for message_id in cleaned_ids:
        match = lookup.get(message_id)
        if not match:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="messagePath references messages outside this conversation or messagePath is corrupted.",
            )
        ordered_messages.append(match)

    return ordered_messages


def prepare_inference_history(
    *,
    logger: EventLogger,
    messages: list[MessageTable],
    message_ids: list[str] | None,
    include_input_paths: bool = False,
) -> tuple[list[MessageTable], list[dict]]:
    """
    Resolve the message branch for inference, strip any trailing empty AI
    placeholder, serialise the final message list, and emit the branch log.

    ``include_input_paths`` references non-image attachments by their
    ``/conversation/input/`` path (deep agents, which have a filesystem); when
    False they are listed by filename only (LangGraph agents, no filesystem).
    """
    history_messages = list(validate_and_order_message_path(messages, message_ids))
    placeholder_stripped = False

    if history_messages:
        last_msg = history_messages[-1]
        is_placeholder = (
            last_msg.sender == "ai"
            and not last_msg.content
            and (not getattr(last_msg, "attachments", None))
        )
        if is_placeholder:
            placeholder_stripped = True
            history_messages = history_messages[:-1]

    history = [
        serialise_message_with_images_for_agent(message, include_input_paths=include_input_paths)
        for message in history_messages
    ]
    logger.info(
        "inference_branch_resolved",
        "Inference branch resolved",
        requested_message_path_length=len(message_ids or []),
        branch_source="message_path" if message_ids else "conversation",
        placeholder_stripped=placeholder_stripped,
        resolved_history_messages=len(history_messages),
        serialised_messages=len(history),
    )
    return history_messages, history


def stacked_user_turn(messages: list[MessageTable], last: MessageTable) -> list[MessageTable]:
    """The user messages a run answers, oldest first: ``last`` and the user
    messages stacked right above it.

    Usually just ``last``. Queued messages go out stacked — each its own user
    message, one under the other, answered once (``composer_queue``) — and a
    run continuing a saved checkpoint is sent only what is new, so it must get
    the whole stack, not its last message. The walk stops at the first answer.
    """
    by_id = {m.id: m for m in messages}
    turn = [last]
    parent = by_id.get(last.parent_message_id) if last.parent_message_id else None
    while parent is not None and parent.sender == "user":
        turn.append(parent)
        parent = by_id.get(parent.parent_message_id) if parent.parent_message_id else None
    return list(reversed(turn))


def with_interjections(
    history_messages: list[MessageTable],
    history: list[dict],
    by_answer: dict[str, list[MessageTable]],
    *,
    include_input_paths: bool = False,
) -> list[dict]:
    """``history`` with each answer's interjections (steering) put back in front of it.

    A message the user sent while an answer ran was read by that answer
    mid-way, so a rebuilt history shows it just before the answer it shaped —
    the closest a flat history gets to "after that answer's tool results". The
    rows are not in the branch tree (``ConversationTable.messages``), so the
    path ``history`` was built from does not carry them.
    """
    if not by_answer:
        return history
    out: list[dict] = []
    for message, serialised in zip(history_messages, history):
        if message.sender == "ai":
            for row in by_answer.get(message.id, ()):
                out.append(serialise_message_with_images_for_agent(row, include_input_paths=include_input_paths))
        out.append(serialised)
    return out


def serialise_message_with_images_for_agent(msg: MessageTable, *, include_input_paths: bool = False) -> dict:
    """
    Convert a MessageTable (with attachments) into a LangChain message with multimodal content.
    - Images are embedded as data-URLs (so a vision model sees them this turn)
    - A saved copy of an image the answer's Markdown showed (``remote_image``)
      is never sent: it is a picture for the user's chat, fetched from a site
      the model chose, not an input — the answer's text already names it
    - Other attachments are listed in a text block. When ``include_input_paths``
      is set (deep agents, which have a filesystem) an upload's note references
      its ``/conversation/input/<workspace name>`` path so the agent can
      ``read_file`` it — the stable name it was given at upload, which is the
      name the agent's input folder lists; otherwise (LangGraph agents, and
      files the agent generated) it is listed by filename only.
    """
    role = "user" if msg.sender == "user" else "ai"
    text_content = (msg.content or "").strip()
    attachments = getattr(msg, "attachments", []) or []

    content_parts = []
    other_attachment_notes = []

    if text_content:
        # Always include the textual portion first so the agent sees the prompt.
        content_parts.append({"type": "text", "text": text_content})

    # Walk each attachment and emit multimodal descriptors as needed.
    for attachment in attachments:
        if getattr(attachment, "origin", "upload") == "remote_image":
            continue
        mime = (getattr(attachment, "mime_type", None) or "").lower()
        blob = getattr(attachment, "blob", None)
        data_bytes = getattr(blob, "data", None) if blob is not None else None

        if mime.startswith("image/") and data_bytes:
            # Inline images as base64 data URLs to keep transport self-contained.
            data_b64 = base64.b64encode(data_bytes).decode("ascii")
            data_url = f"data:{mime};base64,{data_b64}"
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
            name = getattr(attachment, "file_name", None)
            if name:
                # Non-image attachments are summarized as text bullets.
                mime_label = getattr(attachment, "mime_type", None)
                label = f"{name} ({mime_label})" if mime_label else name
                if include_input_paths and getattr(attachment, "origin", "upload") == "upload":
                    # Point the agent at the upload it can read on demand.
                    workspace_name = getattr(attachment, "workspace_name", None) or name
                    label = f"{label} — /conversation/input/{workspace_name}"
                other_attachment_notes.append(label)

    if other_attachment_notes:
        # Append metadata for downloadable artifacts after the main content.
        attachment_text = "Attachments:\n" + "\n".join(f"- {note}" for note in other_attachment_notes)
        content_parts.append({"type": "text", "text": attachment_text})

    if not content_parts:
        content_parts.append({"type": "text", "text": ""})

    if len(content_parts) == 1 and content_parts[0]["type"] == "text":
        content_payload = content_parts[0]["text"]
    else:
        content_payload = content_parts

    serialised: dict = {"role": role, "content": content_payload}
    if getattr(msg, "kind", None) == "task_notification":
        # A background task's notification (plan 41): the agents service must
        # rebuild the exact HumanMessage it wrote — its additional_kwargs are
        # how the async-subagent middleware recognises and dedupes it.
        notice = getattr(msg, "task_notice", None)
        agent_kwargs = notice.get("agent_kwargs") if isinstance(notice, dict) else None
        serialised["kind"] = "task_notification"
        serialised["additional_kwargs"] = dict(agent_kwargs) if isinstance(agent_kwargs, dict) else {}
    return serialised
