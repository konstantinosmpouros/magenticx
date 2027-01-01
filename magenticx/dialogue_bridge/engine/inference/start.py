from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any, cast

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import AgentTable, ConversationTable, MessageTable, UserTable
from core.settings import settings
from schema import (
    CommandInvocation,
    CommandOut,
    ConversationDetail,
    ConversationSource,
    ConversationSummary,
    InferenceStartPayload,
    InferenceStartResponse,
    MessageIn,
    MessageOut,
)
from engine.agents import model_availability
from engine.conversations import nested
from engine.agents.catalog import get_agent_by_id, is_hidden_agent
from engine.agents.command_agents import chain_command_name, check_build_start, route_turn
from engine.conversations.sources import insert_conversation_sources
from engine.conversations.file_branches import resolve_file_branch
from engine.conversations.live_pages.ask import refuse_page_ask, settle_page_ask
from engine.documents.canvas_edit import check_canvas_edit, refuse_without_conversation
from engine.agents.commands import check_invocation
from engine.conversations.conversations import (
    _preview,
    copy_uploads,
    init_conv,
    init_message,
    load_kept_uploads,
)
from engine.inference.history import newest_message_below, resolve_inference_message_path
from engine.inference.runs.payloads import _load_message, build_run_out_from_message
from engine.inference.runs.records import create_inference_run_record
from engine.inference.steering import carry_interjections
from engine.conversations.sharing import (
    create_conversation_from_share_record,
    load_active_share,
    snapshot_sources,
)
from engine.conversations.titles import fallback_title, title_in_background
from utils.validators import load_conversation_full, validate_convId_full


def _require_message(payload: InferenceStartPayload) -> MessageIn:
    if payload.message is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="message is required for this inference mode.")
    if payload.message.sender != "user":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Inference start messages must be user messages.")
    return payload.message


def _message_by_id(messages: list[MessageTable], message_id: str, *, detail: str = "Message not found.") -> MessageTable:
    match = next((message for message in messages if message.id == message_id), None)
    if not match:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=detail)
    return match


async def _resolve_agent_or_400(agent_id: str | None, *, fallback_id: str | None = None) -> AgentTable:
    """Resolve an active agent by id, falling back to ``fallback_id``.

    Used by retry/edit to inherit the original branch's agent: if that agent has
    since been deactivated it can't actually run, so we fall back to the
    conversation's (last-used) agent rather than failing the run.
    """
    agent = await get_agent_by_id(agent_id) if agent_id else None
    if agent is None and fallback_id and fallback_id != agent_id:
        agent = await get_agent_by_id(fallback_id)
    if agent is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown or inactive agent.")
    return agent


async def _resolve_rerun_agent(
    requested_id: str | None, *, original_id: str | None, conversation_agent_id: str | None
) -> AgentTable:
    """The agent a retry or an edit runs with.

    The client sends the header picker's agent, exactly as a send does, and it
    wins: the user chose it. It is resolved strictly — an unknown or inactive
    agent is a 400, never silently swapped for another. Whether the user may
    run it (a platform agent, or a custom agent they own) is enforced for every
    run in ``create_inference_run_record`` (403).

    Without one (a queued start or a client from before this), the original
    answer's agent is reused, falling back to the conversation's when that one
    has since been deactivated.
    """
    if requested_id:
        return await _resolve_agent_or_400(requested_id)
    return await _resolve_agent_or_400(original_id, fallback_id=conversation_agent_id)


async def _check_stored_command(
    db: AsyncSession, user_id: str, agent: AgentTable, prompt: MessageTable
) -> CommandOut | None:
    """Refuse (422) a retry whose prompt's slash command the run's agent does not offer.

    A retry re-runs the command its user message holds. That was checked
    against the agent it was sent to; once the retry goes to another agent it
    is checked against that one exactly like a send, so an unknown command
    fails here with a clear detail instead of running as something else.
    """
    if prompt.command is None:
        return None
    try:
        invocation = CommandInvocation.model_validate(prompt.command)
    except ValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="The retried message's command can't be run.",
        ) from exc
    return await check_invocation(db, user_id, agent, invocation)


async def start_inference_flow(
    *,
    db: AsyncSession,
    user: UserTable,
    payload: InferenceStartPayload,
    scheduled_task_id: str | None = None,
    started_by_message_id: str | None = None,
    before_commit: Callable[[MessageTable], Awaitable[None]] | None = None,
) -> InferenceStartResponse:
    """Start an answer: a new conversation's, or the next in one.

    ``started_by_message_id`` is the answer whose agent opens the ``new``
    conversation (plan 57); it is stored with it, as ``scheduled_task_id`` is.
    ``before_commit`` is given the answer's row in the start's own transaction,
    so what a caller notes of it is there exactly when the answer is.
    """
    user_id = user.id
    mode = payload.mode
    # A continued share's frozen citation sources, kept for the new conversation below.
    shared_sources: list[ConversationSource] = []
    # A retry's own effort, stored on its answer row (None = the prompt's).
    retry_effort: str | None = None
    if mode in ("new", "shared_continue"):
        # A canvas edit (plan 44 4.3) needs the conversation holding its
        # document; these modes create theirs. Refused before any row exists.
        refuse_without_conversation(payload.message)
        refuse_page_ask(payload.message)
    # A new conversation's generated title, written once the start commits.
    schedule_title: Callable[[], None] | None = None
    # The turn's slash command as the catalog lists it (an agent command
    # hands the turn to its own agent, below).
    command: CommandOut | None = None
    # Where a nested conversation (`/btw`) is opened, checked before it exists.
    place = await nested.find_place(db, user_id, payload.nestedIn) if payload.nestedIn is not None else None
    if mode == "new":
        conversation, parent_message_id, agent, schedule_title = await _create_new_conversation_start(
            db, user, payload, place
        )
        conversation.started_by_message_id = started_by_message_id
        conversation.scheduled_task_id = scheduled_task_id
    elif mode == "send":
        conversation, parent_message_id, agent = await _append_user_message_start(db, user_id, payload)
    elif mode == "edit":
        conversation, parent_message_id, agent = await _create_edit_branch_start(db, user_id, payload)
    elif mode == "retry":
        conversation, parent_message_id, agent, retry_effort, command = await _create_retry_start(db, user_id, payload)
    elif mode == "shared_continue":
        conversation, parent_message_id, agent, shared_sources = await _create_shared_continue_start(
            db, user, payload
        )
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unsupported inference start mode.")

    # A slash command (plan 35) is checked against the agent's catalog before
    # anything commits; a retry re-runs the command its user message already
    # holds, checked in _create_retry_start only when the retry goes to another
    # agent than the one it was sent to. The agents service checks again.
    if mode != "retry" and payload.message is not None and payload.message.command is not None:
        command = await check_invocation(db, user_id, agent, payload.message.command)
    # Plan 50 R10: an agent command (/workflow) runs this one turn on its own
    # agent, and a hidden agent answers only that command or a reply to one of
    # its answers (engine/agents/command_agents.py). Its runs are counted
    # against the hourly build limit, after its models are checked — so a user
    # without a provider gets the usual message and nothing is written.
    run_agent = await route_turn(
        agent, command, messages=conversation.messages, user_message_id=parent_message_id
    )
    switched = run_agent.id != agent.id
    agent = run_agent
    if is_hidden_agent(agent):
        await check_build_start(
            db, user_id, agent, command,
            follow_up_command=chain_command_name(conversation.messages, parent_message_id, agent.id),
        )
    # A canvas edit (plan 44 4.3) must name a version of one of THIS
    # conversation's documents — checked with the agents service now, the
    # conversation's ownership already established above. Retry re-runs the
    # stored one, which was checked when it was sent.
    if mode != "retry" and payload.message is not None and payload.message.canvasEdit is not None:
        await check_canvas_edit(user_id, conversation.id, payload.message.canvasEdit,
                                branch=await resolve_file_branch(db, conversation.id, parent_message_id))

    # For new/send/edit/shared_continue the backend creates the run parent inside this request,
    # so any client path necessarily ends before the real parent. Retry is the
    # only start mode where the client can provide a path ending at the run parent.
    message_path = payload.messagePath if mode == "retry" else None
    # Read before create_run_and_respond expires every loaded row.
    conversation_id = conversation.id
    retried_answer_id = payload.targetMessageId if mode == "retry" else None

    async def carry_into_retry(new_answer: MessageTable) -> None:
        # A retry answers everything the user said, including what they sent
        # while the retried answer ran (steering); an edit rewrites the turn,
        # so it starts clean.
        await carry_interjections(db, from_answer_id=retried_answer_id, to_answer_id=new_answer.id)
        # The effort this answer runs with when it is not its prompt's
        # (engine/inference/effort.py reads the answer row first).
        new_answer.effort = retry_effort

    started = await create_run_and_respond(
        db=db,
        user_id=user_id,
        conversation=conversation,
        parent_message_id=parent_message_id,
        message_path=message_path,
        agent=agent,
        mode=mode,
        scheduled_task_id=scheduled_task_id,
        before_commit=carry_into_retry if retried_answer_id else before_commit,
        models_checked=(mode == "new" and not switched) or is_hidden_agent(agent),
    )
    if schedule_title is not None:
        schedule_title()
    if place is not None:
        # Like the shared sources below: after the commit, before the run launches.
        await nested.copy_parent_files(user_id, conversation_id, place)
    if shared_sources:
        # After the commit, so a start that failed leaves no sources behind;
        # before the run launches, so its first load already resolves the copied
        # answers' citations. Best-effort: a failure is logged, never raised.
        await insert_conversation_sources(user_id, conversation_id, shared_sources)
    return started


async def create_run_and_respond(
    *,
    db: AsyncSession,
    user_id: str,
    conversation: ConversationTable,
    parent_message_id: str,
    message_path: list[str] | None,
    agent: Any,
    mode: str,
    scheduled_task_id: str | None = None,
    trial: bool = False,
    before_commit: Callable[[MessageTable], Awaitable[None]] | None = None,
    model_definition: dict[str, Any] | None = None,
    models_checked: bool = False,
) -> InferenceStartResponse:
    """The shared tail of every start: create the run, commit, answer.

    ``agent`` is an agent row, or a "Try it" trial's stand-in for a draft
    that has none (plan 40). ``before_commit`` runs with the new run's row
    before anything is committed — a trial stashes its draft there, so a run
    whose draft could not be kept is never created. ``trial`` reloads the
    conversation through the trial lookup (every other route cannot see it).

    Every model the run's agent tree uses must be on an active provider of
    the user's (``model_availability.require_run_models``) — checked here,
    before the run row, for every kind of start; ``model_definition`` is a
    trial's draft, and
    ``models_checked`` says the caller already checked (a new conversation,
    before its title call).
    """
    if not models_checked:
        await model_availability.require_run_models(db, user_id, agent, definition=model_definition)
    assistant_message = await create_inference_run_record(
        db=db,
        user_id=user_id,
        conversation=conversation,
        parent_message_id=parent_message_id,
        message_path=message_path,
        agent=agent,
        mode=mode,
        scheduled_task_id=scheduled_task_id,
    )
    conversation_id = conversation.id
    assistant_message_id = assistant_message.id
    await nested.touch_parent(db, conversation)
    if before_commit is not None:
        await before_commit(assistant_message)
    await db.commit()
    db.expire_all()

    detail = await load_conversation_full(db, user_id, conversation_id, trial=trial)
    loaded_message = await _load_message(db, assistant_message_id)
    if loaded_message is None:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Inference run start could not be loaded after creation.")

    return InferenceStartResponse(
        detail=ConversationDetail.model_validate(detail),
        summary=ConversationSummary.model_validate(detail),
        run=build_run_out_from_message(loaded_message, user_id=user_id),
        message=MessageOut.model_validate(loaded_message),
    )


async def _create_new_conversation_start(
    db: AsyncSession,
    user: UserTable,
    payload: InferenceStartPayload,
    place: nested.NestedPlace | None,
) -> tuple[ConversationTable, str, AgentTable, Callable[[], None] | None]:
    """Create the conversation and its first message for a ``new`` start.

    Its title is the one given, else the first message's words for now: the
    generated title is written in the background once the start commits (the
    returned callable schedules it; ``None`` when a title was given), so the
    agent starts answering without waiting for the title call. ``place`` is
    where it is nested, if it is.
    """
    if not payload.agentId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="agentId is required for new inference starts.")
    first_message = _require_message(payload)
    agent = await get_agent_by_id(payload.agentId)
    if agent is None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown or inactive agent.")
    # Blocked runs are refused before the title call spends anything (plan 47).
    run_models = await model_availability.require_run_models(db, user.id, agent)

    explicit_title = (payload.title or "").strip() or None
    title = explicit_title or fallback_title(first_message, agent.name)
    conversation = await init_conv(
        db=db,
        user=user,
        agent=agent,
        is_private=place.is_private if place else payload.isPrivate,
        title=title,
        first_message=first_message,
        nested_parent_id=place.parent_id if place else None,
        nested_message_id=place.message_id if place else None,
    )
    if place is not None:
        conversation.approval_mode = place.approval_mode
    await db.flush()
    db.expire(conversation, ["messages"])
    conversation = await validate_convId_full(user.id, conversation.id, db)
    first = conversation.messages[-1] if conversation.messages else None
    if first is None:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail="Conversation first message was not created.")
    if explicit_title:
        return conversation, first.id, agent, None
    conversation_id = conversation.id
    main_model = run_models.effective.get("main")

    def schedule_title() -> None:
        title_in_background(conversation_id, first_message, fallback=title, user_id=user.id, model=main_model)

    return conversation, first.id, agent, schedule_title


async def _append_user_message_start(
    db: AsyncSession,
    user_id: str,
    payload: InferenceStartPayload,
) -> tuple[ConversationTable, str, AgentTable]:
    """Add a ``send``'s user message at the end of the thread it was written in.

    A screen sends from the last message it shows. When that message already
    has replies, the screen was behind (another device continued the
    conversation), so the message goes after the newest of them instead of
    opening a branch nobody asked for. A branch the person chose to read is
    kept: only what follows its own last message is looked at. Branching on
    purpose is the ``edit`` and ``retry`` modes.

    A follow-up to a hidden agent (a workflow draft, a research report) answers
    that agent's own answer, so it stays under it when the conversation has gone
    on with another agent.
    """
    if not payload.conversationId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="conversationId is required for send inference starts.")
    if not payload.parentMessageId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="parentMessageId is required for send inference starts.")
    if not payload.agentId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="agentId is required for send inference starts.")
    message = _require_message(payload)
    agent = await _resolve_agent_or_400(payload.agentId)
    conversation = await validate_convId_full(user_id, payload.conversationId, db)
    _message_by_id(conversation.messages, payload.parentMessageId, detail="Parent message does not belong to this conversation.")
    resolve_inference_message_path(conversation.messages, payload.parentMessageId, payload.messagePath)
    parent_id = newest_message_below(conversation.messages, payload.parentMessageId)
    if is_hidden_agent(agent) and _message_by_id(conversation.messages, parent_id).agent_id != agent.id:
        parent_id = payload.parentMessageId
    message = await settle_page_ask(user_id, conversation.id, message, editing=False)
    created = await init_message(db, conversation, message, parent_message_id=parent_id)
    _touch_conversation_from_user_message(conversation, message)
    await db.flush()
    db.expire(conversation, ["messages"])
    conversation = await validate_convId_full(user_id, conversation.id, db)
    return conversation, created.id, agent


async def _create_edit_branch_start(
    db: AsyncSession,
    user_id: str,
    payload: InferenceStartPayload,
) -> tuple[ConversationTable, str, AgentTable]:
    if not payload.conversationId or not payload.targetMessageId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="conversationId and targetMessageId are required for edit inference starts.")
    message = _require_message(payload)
    conversation = await validate_convId_full(user_id, payload.conversationId, db)
    target = _message_by_id(conversation.messages, payload.targetMessageId, detail="Edited message does not belong to this conversation.")
    if target.sender != "user":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only user messages can be edited into a new inference branch.")
    # The edited branch runs on the header picker's agent when the client sends
    # it, else on the agent that originally answered this prompt. The command
    # the edit keeps is checked against that agent like a send's
    # (start_inference_flow).
    original_reply = next(
        (m for m in conversation.messages if m.parent_message_id == target.id and m.sender == "ai"),
        None,
    )
    agent = await _resolve_rerun_agent(
        payload.agentId,
        original_id=getattr(original_reply, "agent_id", None),
        conversation_agent_id=conversation.agent_id,
    )
    # The files the user kept from the edited message, checked before anything
    # is written; together with the new ones they are still one message's worth.
    kept = await load_kept_uploads(db, target.id, payload.keepAttachmentIds)
    if len(kept) + len(message.attachments) > settings.attachments.max_per_message:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"No more than {settings.attachments.max_per_message} attachments are allowed per message.",
        )
    kept_bytes = sum(len(row.blob.data) for row in kept)
    new_bytes = sum(item.size or 0 for item in message.attachments)
    if kept_bytes + new_bytes > settings.attachments.max_total_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Total attachment payload exceeds the {settings.attachments.max_total_bytes // (1024 * 1024)} MB limit.",
        )
    message = await settle_page_ask(user_id, conversation.id, message, editing=True)
    created = await init_message(db, conversation, message, parent_message_id=target.parent_message_id)
    copy_uploads(db, created.id, kept)
    _touch_conversation_from_user_message(conversation, message)
    await db.flush()
    db.expire(conversation, ["messages"])
    conversation = await validate_convId_full(user_id, conversation.id, db)
    return conversation, created.id, agent


async def _create_retry_start(
    db: AsyncSession,
    user_id: str,
    payload: InferenceStartPayload,
) -> tuple[ConversationTable, str, AgentTable, str | None, CommandOut | None]:
    """Resolve a retry: its conversation, the prompt it re-answers, its agent, its effort,
    and the prompt's command when it had to be checked again.

    The effort is the one stored on the new answer row (``None`` = the
    prompt's own). A retry on the retried answer's agent keeps whatever that
    answer ran with; one handed to another agent takes the effort the client
    sends for it (the picker's), since the prompt's was picked for the old one.
    """
    if not payload.conversationId or not payload.targetMessageId:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="conversationId and targetMessageId are required for retry inference starts.")
    conversation = await validate_convId_full(user_id, payload.conversationId, db)
    target = _message_by_id(conversation.messages, payload.targetMessageId, detail="Retry target does not belong to this conversation.")
    if target.sender != "ai":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Only AI messages can be retried.")
    parent_message_id = cast(str | None, target.parent_message_id)
    if not parent_message_id:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Retry target is missing a parent prompt.")
    prompt = _message_by_id(conversation.messages, parent_message_id, detail="Retry parent message does not belong to this conversation.")
    # The retry runs on the header picker's agent when the client sends it,
    # else on the agent that produced the message being retried.
    agent = await _resolve_rerun_agent(
        payload.agentId, original_id=target.agent_id, conversation_agent_id=conversation.agent_id
    )
    if agent.id == target.agent_id and not is_hidden_agent(agent):
        # Same agent: the command was checked when it was sent.
        return conversation, parent_message_id, agent, payload.effort or target.effort, None
    # Another agent, or a hidden one (an agent command's): the stored command
    # decides again, so a retried /workflow goes back to its own agent.
    command = await _check_stored_command(db, user_id, agent, prompt)
    effort = (payload.effort or target.effort) if agent.id == target.agent_id else payload.effort
    return conversation, parent_message_id, agent, effort, command


async def _create_shared_continue_start(
    db: AsyncSession,
    user: UserTable,
    payload: InferenceStartPayload,
) -> tuple[ConversationTable, str, AgentTable, list[ConversationSource]]:
    """Import a full share as the viewer's own conversation and add their message.

    Also returns the snapshot's frozen citation sources (plan 42): the copied
    answers' markers name the sharer's sources, which the new conversation's
    own registry does not have until the caller stores them under it.
    """
    if not payload.sharedConversationToken:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="sharedConversationToken is required for shared conversation inference starts.")
    message = _require_message(payload)
    share = await load_active_share(payload.sharedConversationToken, db)
    conversation, parent_message_id = await create_conversation_from_share_record(
        db=db,
        share=share,
        current_user=user,
        first_message=message,
    )
    agent = await _resolve_agent_or_400(payload.agentId or conversation.agent_id, fallback_id=conversation.agent_id)
    return conversation, parent_message_id, agent, snapshot_sources(share)


def _touch_conversation_from_user_message(conversation: ConversationTable, message: MessageIn) -> None:
    preview = _preview(message.content) or (message.attachments[0].name if message.attachments else None)
    if preview is not None:
        conversation.last_message_preview = preview
        conversation.last_message_at = datetime.now()
