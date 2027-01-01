import base64
import hashlib
from copy import deepcopy
from datetime import UTC, datetime, timezone
from typing import Any, List, Optional

from fastapi import HTTPException, status
from sqlalchemy import ColumnElement, Select, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from core.database import (
    AgentTable,
    AttachmentTable,
    b64_encode,
    BlobTable,
    ConversationReportTable,
    ConversationShareTable,
    ConversationTable,
    MessageTable,
    UserTable,
)
from core.settings import settings
from schema import AttachmentIn, MessageIn
from engine.conversations.live_pages.ask import refuse_page_ask, shared_page_ask
from engine.conversations.workspace_names import WorkspaceNames
from engine.inference.steering import interjections_by_answer


async def init_conv(
    db: AsyncSession,
    user: UserTable,
    agent: AgentTable,
    is_private: bool,
    title: Optional[str],
    first_message: MessageIn,
    *,
    nested_parent_id: str | None = None,
    nested_message_id: str | None = None,
) -> ConversationTable:
    """Add a conversation and its first message; ``nested_*`` is where it is nested, if it is.

    Set before the message, whose uploads take names its parent's do not hold.
    """
    if first_message.canvasEdit is not None:
        # A canvas edit (plan 44 4.3) names a document of an existing
        # conversation; a conversation being created holds none yet.
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="A canvas edit is sent in the conversation that holds the document.",
        )
    refuse_page_ask(first_message)
    # Pre-populate the conversation shell so we have ids for downstream inserts.
    conv = ConversationTable(
        user_id=user.id,
        agent_id=agent.id,
        agent_name=agent.name,
        is_private=is_private,
        title=title,
        nested_parent_id=nested_parent_id,
        nested_message_id=nested_message_id,
        last_message_preview=_preview(first_message.content)
        or (first_message.attachments[0].name if first_message.attachments else None),
    )
    db.add(conv)
    await db.flush()  # Ensure conv.id exists before creating the first message.

    # Immediately persist the first message within the same transaction.
    await init_message(db, conv, first_message, parent_message_id=None)
    return conv


async def init_message(
    db: AsyncSession,
    conv: ConversationTable,
    payload: MessageIn,
    parent_message_id: str | None = None,
) -> MessageTable:
    # Create the ORM row for the inbound payload, mirroring all metadata.
    msg = MessageTable(
        conversation_id=conv.id,
        parent_message_id=parent_message_id,
        # Stamped here, not by the database: Postgres's now() is fixed for the
        # whole transaction, so a user message and the AI reply created with it
        # would tie and come back in whatever order an index scan yields.
        created_at=datetime.now(timezone.utc).replace(tzinfo=None),
        sender=payload.sender,
        content=payload.content,
        reasoning_steps=payload.thinking,
        reasoning_time_seconds=payload.thinkingTime,
        is_error=bool(payload.error) if payload.error is not None else False,
        error_message=payload.errorMessage,
        raw_events=payload.rawEvents,
        command=payload.command.model_dump() if payload.command else None,
        effort=payload.effort,
        canvas_edit=payload.canvasEdit.model_dump() if payload.canvasEdit else None,
        page_ask=payload.pageAsk.model_dump() if payload.pageAsk else None,
    )
    db.add(msg)
    await db.flush()  # Assign msg.id for attachment inserts.

    if payload.attachments:
        # Persist attachment rows (and blobs) tied to the new message id.
        await init_attachments(db, conv.id, msg.id, payload.attachments)

    return msg


async def init_attachments(
    db: AsyncSession, conversation_id: str, message_id: str, items: List[AttachmentIn]
) -> None:
    """Store a message's uploads, each with its hash and its stable name in the
    agent's ``/conversation/input/`` folder (engine/conversations/workspace_names.py)."""
    names = await WorkspaceNames.load(db, conversation_id)
    for item in items:
        try:
            # Validate user data is real base64 before storing raw bytes.
            raw = base64.b64decode(item.dataB64, validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail=f"Attachment '{item.name}' is not valid base64.")
        sha256 = hashlib.sha256(raw).hexdigest()
        attach = AttachmentTable(
            message_id=message_id,
            file_name=item.name,
            mime_type=item.mime,
            size_bytes=item.size if item.size is not None else len(raw),
            content_sha256=sha256,
            workspace_name=names.assign(item.name, sha256),
            blob=BlobTable(data=raw),
        )
        db.add(attach)


async def load_kept_uploads(
    db: AsyncSession, source_message_id: str, attachment_ids: List[str]
) -> List[AttachmentTable]:
    """The uploads of ``source_message_id`` an edit keeps, with their bytes.

    Every id must be an upload of that very message: an id from another
    message (or another user's) is refused, never quietly dropped, so an edit
    cannot pull in a file its message never had.
    """
    if not attachment_ids:
        return []
    result = await db.execute(
        select(AttachmentTable)
        .options(selectinload(AttachmentTable.blob))
        .where(
            AttachmentTable.id.in_(attachment_ids),
            AttachmentTable.message_id == source_message_id,
            AttachmentTable.origin == "upload",
        )
    )
    by_id = {row.id: row for row in result.scalars().all()}
    if len(by_id) != len(attachment_ids) or any(row.blob is None for row in by_id.values()):
        raise HTTPException(status_code=400, detail="A kept attachment does not belong to the edited message.")
    # In the order the client listed them, which is the order it shows them.
    return [by_id[attachment_id] for attachment_id in attachment_ids]


def copy_uploads(db: AsyncSession, message_id: str, sources: List[AttachmentTable]) -> None:
    """Give ``message_id`` its own copy of each upload in ``sources``.

    A copy, not a shared row: a blob belongs to one attachment and goes with
    it (migration 0030), so deleting the old branch must not take the new
    one's file. The hash and the ``/conversation/input/`` name go along —
    same bytes under the same name is the same file to the agent.
    """
    for source in sources:
        db.add(AttachmentTable(
            message_id=message_id,
            file_name=source.file_name,
            mime_type=source.mime_type,
            size_bytes=source.size_bytes,
            content_sha256=source.content_sha256,
            workspace_name=source.workspace_name,
            blob=BlobTable(data=source.blob.data),
        ))


async def set_conversation_archive_state(
    db: AsyncSession,
    conv: ConversationTable,
    archived: bool,
) -> None:
    conv.is_archived = archived
    conv.archived_at = datetime.now(timezone.utc).replace(tzinfo=None) if archived else None
    if archived:
        # An archived conversation leaves the sidebar, so it leaves Pinned too —
        # and stops counting against the pin cap. Unarchiving does not restore it.
        conv.is_pinned = False
        conv.pinned_at = None
    elif conv.nested_parent_id is not None:
        # Back in the sidebar means back under its parent, so that comes back too.
        await db.execute(
            update(ConversationTable)
            .where(ConversationTable.id == conv.nested_parent_id, ConversationTable.is_archived.is_(True))
            .values(is_archived=False, archived_at=None)
            .execution_options(synchronize_session=False)
        )
    await db.commit()
    await db.refresh(
        conv,
        attribute_names=[
            "title",
            "updated_at",
            "last_message_preview",
            "agent",
            "is_archived",
            "archived_at",
            "is_pinned",
            "pinned_at",
        ],
    )


async def set_conversation_pin_state(
    db: AsyncSession,
    conv: ConversationTable,
    pinned: bool,
) -> None:
    """Pin a conversation to the sidebar's Pinned section, or unpin it.

    Idempotent: asking for the state it is already in changes nothing, so a
    repeated pin keeps its place instead of jumping to the top.

    Only conversations with a row of their own in the sidebar can be pinned —
    private ones never have, archived ones have left it, nested ones are under
    their parent — and a user holds at most
    ``settings.conversations.max_pinned`` pins, which is what lets the UI load
    them all in one bounded request.

    The flag is written with a Core UPDATE that sets ``updated_at`` to itself:
    the ORM's ``onupdate=now()`` would otherwise mark the conversation as just
    active, and unpinning would drop it at the top of Chats instead of back in
    its place by recency.
    """
    if conv.is_pinned == pinned:
        return
    if pinned:
        if conv.is_private or conv.is_archived or conv.nested_parent_id is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Only conversations in your chat history can be pinned.",
            )
        # Serialise this user's pin requests on their users row, so two
        # concurrent pins cannot both pass the cap check below.
        await db.execute(select(UserTable.id).where(UserTable.id == conv.user_id).with_for_update())
        pinned_count = await db.scalar(
            select(func.count())
            .select_from(ConversationTable)
            .where(ConversationTable.user_id == conv.user_id, ConversationTable.is_pinned.is_(True))
        )
        limit = settings.conversations.max_pinned
        if (pinned_count or 0) >= limit:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"You can pin up to {limit} conversations. Unpin one first.",
            )

    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conv.id)
        .values(
            is_pinned=pinned,
            pinned_at=datetime.now(timezone.utc).replace(tzinfo=None) if pinned else None,
            updated_at=ConversationTable.updated_at,
        )
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(conv, attribute_names=["is_pinned", "pinned_at", "updated_at", "agent"])


async def mark_conversation_seen(db: AsyncSession, user_id: str, conversation_id: str) -> bool:
    """The person has this conversation in front of them: it is not unread any more.

    Not activity, so ``updated_at`` keeps its value (as in the pin above). The caller commits.
    Returns whether it was unread: most calls say it again.
    """
    result = await db.execute(
        update(ConversationTable)
        .where(
            ConversationTable.id == conversation_id,
            ConversationTable.user_id == user_id,
            ConversationTable.is_unread.is_(True),
        )
        .values(is_unread=False, updated_at=ConversationTable.updated_at)
        .execution_options(synchronize_session=False)
    )
    return bool(result.rowcount)


async def set_conversation_unread_state(db: AsyncSession, conv: ConversationTable, unread: bool) -> None:
    """Mark a conversation unread, or read, from its row's menu. Not activity either."""
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conv.id)
        .values(is_unread=unread, updated_at=ConversationTable.updated_at)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(conv, attribute_names=["is_unread", "updated_at", "agent"])


def stage_conversation_report(
    db: AsyncSession,
    conv: ConversationTable,
    *,
    user_id: str,
    message_id: str | None,
    reason: str,
    details: str | None,
) -> None:
    """Add a report of ``conv`` (optionally of one of its messages) to the session and
    flag the conversation reported. Not committed — the route commits."""
    db.add(
        ConversationReportTable(
            conversation_id=conv.id,
            user_id=user_id,
            message_id=message_id,
            reason=reason,
            details=details,
        )
    )
    conv.is_reported = True
    conv.reported_at = datetime.now(timezone.utc).replace(tzinfo=None)


async def save_private_conversation(db: AsyncSession, conv: ConversationTable) -> int:
    """Turn a private conversation into a normal one ("Save chat"). One-way.

    The conversation joins the user's chat list at the top (its ``updated_at``
    moves to now, as any activity would), and from then on shows up in search,
    suggestions and the Usage list, which all filter on ``is_private``.

    Its messages go back on the embedding sweeper's queue: while private, the
    sweeper looked at them and marked them checked without a vector (privacy
    was final then). Clearing ``embedding_checked_at`` lets the next passes
    embed them like any other conversation's, so memory search finds them.
    Their own ``updated_at`` is left as it was — this is bookkeeping, not an edit.

    The conversations nested under it are saved with it, and only so.

    Returns the number of messages queued. 409 if the conversation is not private
    or is itself a nested one.
    """
    if not conv.is_private:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Conversation is already saved.",
        )
    if conv.nested_parent_id is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="A nested conversation is saved with the one it belongs to.",
        )
    saved = or_(ConversationTable.id == conv.id, ConversationTable.nested_parent_id == conv.id)
    now = datetime.now(UTC).replace(tzinfo=None)
    await db.execute(
        update(ConversationTable)
        .where(saved, ConversationTable.is_private.is_(True))
        .values(is_private=False, updated_at=now)
        .execution_options(synchronize_session=False)
    )
    queued = await db.execute(
        update(MessageTable)
        .where(MessageTable.conversation_id.in_(select(ConversationTable.id).where(saved)))
        .values(embedding_checked_at=None, updated_at=MessageTable.updated_at)
        .execution_options(synchronize_session=False)
    )
    await db.commit()
    await db.refresh(conv, attribute_names=["is_private", "updated_at", "agent"])
    return queued.rowcount or 0


def _preview(text: Optional[str]) -> Optional[str]:
    MAX_PREVIEW_LEN = 40
    if not text:
        return None
    # Collapse whitespace/newlines so previews stay compact in the UI.
    s = text.strip().replace("\r", " ").replace("\n", " ")
    return s[:MAX_PREVIEW_LEN]


def build_message_lineage(messages: list[MessageTable], target_message_id: str) -> list[MessageTable]:
    lookup = {message.id: message for message in messages}
    target = lookup.get(target_message_id)
    if target is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Fork target message does not belong to this conversation.",
        )
    if target.sender != "ai":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only AI messages can be used as a fork target.",
        )
    if not target.content and not target.attachments:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot fork from an unfinished AI message.",
        )

    lineage: list[MessageTable] = []
    current: MessageTable | None = target
    seen: set[str] = set()
    while current is not None:
        if current.id in seen:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Conversation branch is cyclic.")
        seen.add(current.id)
        lineage.append(current)

        parent_id = current.parent_message_id
        if not parent_id:
            break
        current = lookup.get(parent_id)
        if current is None:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Conversation branch is incomplete.")

    lineage.reverse()
    return lineage


async def clone_branch_to_conversation(
    *,
    db: AsyncSession,
    source_conv: ConversationTable,
    branch: list[MessageTable],
    forked_message_id: str,
) -> ConversationTable:
    target_message = branch[-1]
    fallback_attachment_name = target_message.attachments[0].file_name if target_message.attachments else None
    now = datetime.now(timezone.utc).replace(tzinfo=None)

    forked_conv = ConversationTable(
        user_id=source_conv.user_id,
        agent_id=source_conv.agent_id,
        forked_parent_id=source_conv.id,
        forked_message_id=forked_message_id,
        # A fork of a nested conversation is nested too: it needs the same parent's context.
        nested_parent_id=source_conv.nested_parent_id,
        nested_message_id=source_conv.nested_message_id,
        agent_name=source_conv.agent_name,
        title=source_conv.title,
        is_private=source_conv.is_private,
        is_archived=False,
        is_pinned=False,
        is_reported=False,
        archived_at=None,
        pinned_at=None,
        reported_at=None,
        last_message_preview=_preview(target_message.content) or fallback_attachment_name,
        last_message_at=now,
        updated_at=now,
    )
    db.add(forked_conv)
    await db.flush()

    # What the user sent while an answer ran hangs off that answer, outside the
    # tree the branch walks (`ConversationTable.messages` leaves it out), so it
    # is fetched here and cloned right after its answer — or the fork would
    # lose those messages and its history would no longer match the answers.
    interjections = await interjections_by_answer(db, [m.id for m in branch if m.sender == "ai"])
    message_id_map: dict[str, str] = {}
    for source_message in branch:
        # NOTE: deliberately does NOT copy checkpoint_thread_id / checkpoint_id.
        # The fork is a brand-new conversation with its own durable checkpoint
        # thread — carrying the source's thread ids would make the fork resume
        # or fork against another conversation's (and potentially another
        # user's) live checkpoint. Leaving them NULL makes the fork's first run
        # cold-seed a fresh, isolated thread (full-history reconstruction).
        cloned_message = MessageTable(
            conversation_id=forked_conv.id,
            parent_message_id=message_id_map.get(source_message.parent_message_id),
            sender=source_message.sender,
            content=source_message.content,
            liked=source_message.liked,
            agent_id=source_message.agent_id,
            agent_name=source_message.agent_name,
            reasoning_steps=deepcopy(source_message.reasoning_steps),
            reasoning_time_seconds=source_message.reasoning_time_seconds,
            is_error=source_message.is_error,
            error_message=source_message.error_message,
            raw_events=deepcopy(source_message.raw_events),
            command=deepcopy(source_message.command),
            effort=source_message.effort,
            canvas_edit=deepcopy(source_message.canvas_edit),
            # The fork's copy of the page keeps its version ids.
            page_ask=deepcopy(source_message.page_ask),
            # A background-task notice row forks as a notice (plan 41).
            kind=source_message.kind,
            task_notice=deepcopy(source_message.task_notice),
            # The run's start/end ride along so the fork's answers keep their
            # "Worked for ..." duration. No streaming_status: the copy is no run.
            streaming_started_at=source_message.streaming_started_at,
            streaming_completed_at=source_message.streaming_completed_at,
            created_at=source_message.created_at,
            updated_at=source_message.updated_at,
        )
        db.add(cloned_message)
        await db.flush()
        message_id_map[source_message.id] = cloned_message.id

        for source_attachment in source_message.attachments:
            source_blob = source_attachment.blob
            cloned_blob = BlobTable(data=source_blob.data) if source_blob is not None else None
            cloned_attachment = AttachmentTable(
                message_id=cloned_message.id,
                file_name=source_attachment.file_name,
                mime_type=source_attachment.mime_type,
                size_bytes=source_attachment.size_bytes,
                # Carried over, or a generated file would turn into an
                # "upload" in the copy and lose its card.
                origin=source_attachment.origin,
                title=source_attachment.title,
                summary=source_attachment.summary,
                content_sha256=source_attachment.content_sha256,
                presented=source_attachment.presented,
                # The fork has the same documents (the agents service copies their
                # versions), so its cards open the same canvas paths.
                source_path=source_attachment.source_path,
                # A saved remote image keeps its URL, so the fork's chat finds
                # it where the answer's Markdown names it (no new fetch).
                source_url=source_attachment.source_url,
                # The fork's history names its uploads by these, so they move
                # with the file (the agent reads them in the fork too).
                workspace_name=source_attachment.workspace_name,
                blob=cloned_blob,
                created_at=source_attachment.created_at,
                updated_at=source_attachment.updated_at,
            )
            db.add(cloned_attachment)

        for interjection in interjections.get(source_message.id, []):
            db.add(MessageTable(
                conversation_id=forked_conv.id,
                parent_message_id=cloned_message.id,
                sender=interjection.sender,
                kind=interjection.kind,
                content=interjection.content,
                created_at=interjection.created_at,
                updated_at=interjection.updated_at,
            ))

    return forked_conv


def build_share_snapshot(source_conv: ConversationTable, branch: list[MessageTable]) -> dict:
    return {
        "title": source_conv.title,
        "shareMode": "branch",
        "agent": {
            "id": source_conv.agent.id,
            "name": source_conv.agent.name,
            "description": source_conv.agent.description,
            "icon": source_conv.agent.icon,
            "version": source_conv.agent.version,
            "isActive": source_conv.agent.is_active,
        },
        "messages": [_message_to_share_snapshot(message) for message in branch],
    }


def _message_to_share_snapshot(message: MessageTable) -> dict:
    return {
        "id": message.id,
        "parentMessageId": message.parent_message_id,
        "content": message.content,
        "sender": message.sender,
        "liked": message.liked,
        "created_at": message.created_at.isoformat() if message.created_at else None,
        "updated_at": message.updated_at.isoformat() if message.updated_at else None,
        "attachments": [
            _attachment_to_share_snapshot(attachment) for attachment in message.attachments if is_shareable(attachment)
        ],
        "thinking": deepcopy(message.reasoning_steps),
        "thinkingTime": message.reasoning_time_seconds,
        "error": message.is_error,
        "errorMessage": message.error_message,
        "rawEvents": _public_events(message.raw_events),
        # The run's start/end, so a shared answer shows its "Worked for ..." time.
        "startedAt": message.streaming_started_at.isoformat() if message.streaming_started_at else None,
        "completedAt": message.streaming_completed_at.isoformat() if message.streaming_completed_at else None,
        # Just the name — the chip on a shared user message (plan 35).
        "command": deepcopy(message.command),
        "pageAsk": shared_page_ask(message),
        # A background-task notice (plan 41): the public keys only, never the
        # notification's agent kwargs.
        "kind": message.kind,
        "taskNotice": _public_task_notice(message.task_notice) if message.kind else None,
    }


def _public_events(events: Any) -> list:
    """An answer's events for a share, without the reports its sub-agents gave it."""
    public = deepcopy(events) or []
    for event in public:
        value = event.get("value") if isinstance(event, dict) and event.get("name") == "TASK_SETTLED_INLINE" else None
        if isinstance(value, dict):
            value.pop("text", None)
    return public


def _public_task_notice(notice: Any) -> dict | None:
    """The keys of a stored task notice a share may carry: never what the agents
    wrote each other (``text``)."""
    if not isinstance(notice, dict):
        return None
    return {key: notice.get(key) for key in ("task_id", "name", "status", "duration_ms")}


def is_shareable(attachment: AttachmentTable) -> bool:
    """Whether a file may leave the owner's account (share links, PDF export).

    Uploads and the files the agent presented, yes. A file the agent only wrote
    — stored so the owner never loses it — is the owner's alone. A saved remote
    image (``remote_image``) is part of the answer as shown, so a share carries
    it too: the viewer sees the picture without anyone fetching it again (the
    PDF export leaves it out — see ``share_pdf.scope.conversation_turns``).
    """
    return attachment.origin != "generated" or bool(attachment.presented)


def _attachment_to_share_snapshot(attachment: AttachmentTable) -> dict:
    blob_data = attachment.blob.data if attachment.blob is not None else None
    return {
        "id": attachment.id,
        "name": attachment.file_name,
        "mime": attachment.mime_type,
        # So an imported share keeps an artifact an artifact (its card).
        "origin": attachment.origin,
        "title": attachment.title,
        "summary": attachment.summary,
        # A saved remote image's URL: how the shared chat places it in the
        # answer's Markdown (and how an import keeps it a remote image). Keyed
        # like AttachmentOut's field, which the public share view validates.
        "source_url": attachment.source_url,
        "size": attachment.size_bytes,
        "timestamp": attachment.created_at.isoformat() if attachment.created_at else None,
        "data": b64_encode(blob_data) if blob_data else None,
    }


def conversation_summaries_query(
    user_id: str, *, archived: bool = False, pinned: bool = False, grouped: bool | None = None,
    unscheduled: bool = False,
) -> Select:
    """Build the paginated summary query behind one of the user's conversation lists.

    The sidebar shows disjoint lists — Pinned (``pinned=True``, newest pin
    first), the user's own groups (``grouped=True``, those of all the groups
    together) and Recent (``grouped=False``), both most recent first — so a
    conversation never appears twice, and a pinned one is under Pinned also when
    it is in a group. ``grouped=None`` is every unpinned one, which is what a
    client that knows no groups lists. ``unscheduled=True`` leaves out of Recent the ones a
    schedule made, for a client that shows them under the schedule's own row; one its user
    pinned or put in a group is listed there all the same. ``archived=True`` is the archive, where nothing is
    pinned (archiving clears the pin) and ``pinned`` is ignored.

    A nested conversation is no row of the sidebar's lists: it comes with its
    parent (``nested``). The archive lists those archived on their own; the
    others are out of sight with their parent.
    """
    stmt = (
        select(ConversationTable)
        .options(selectinload(ConversationTable.agent))
        .where(
            ConversationTable.user_id == user_id,
            ConversationTable.is_private == False,
            # Implied by is_private today; explicit so a trial (plan 40) can
            # never surface here whatever happens to the private flag.
            ConversationTable.is_trial.is_(False),
            ConversationTable.is_archived == archived,
        )
    )
    if archived:
        return stmt.order_by(
            ConversationTable.archived_at.desc(), ConversationTable.updated_at.desc()
        )
    stmt = stmt.where(ConversationTable.is_pinned == pinned, ConversationTable.nested_parent_id.is_(None)).options(
        selectinload(ConversationTable.nested.and_(ConversationTable.is_archived.is_(False)))
        .selectinload(ConversationTable.agent)
    )
    if pinned:
        return stmt.order_by(ConversationTable.pinned_at.desc(), ConversationTable.updated_at.desc())
    if grouped is not None:
        stmt = stmt.where(
            ConversationTable.group_id.is_not(None) if grouped else ConversationTable.group_id.is_(None)
        )
    if unscheduled:
        stmt = stmt.where(ConversationTable.scheduled_task_id.is_(None))
    return stmt.order_by(ConversationTable.updated_at.desc(), ConversationTable.id)


async def get_conversation_with_agent(db: AsyncSession, conversation_id: str) -> ConversationTable:
    """Reload a conversation with its agent eagerly loaded (e.g. after a fork)."""
    result = await db.execute(
        select(ConversationTable)
        .options(selectinload(ConversationTable.agent))
        .where(ConversationTable.id == conversation_id)
    )
    return result.scalar_one()


async def get_share_for_owner(
    db: AsyncSession, share_id: str, conversation_id: str, owner_user_id: str
) -> ConversationShareTable | None:
    """Load a share link scoped to its owning user and conversation."""
    result = await db.execute(
        select(ConversationShareTable).where(
            ConversationShareTable.id == share_id,
            ConversationShareTable.conversation_id == conversation_id,
            ConversationShareTable.owner_user_id == owner_user_id,
        )
    )
    return result.scalar_one_or_none()


async def list_owned_shares(
    db: AsyncSession, owner_user_id: str, page: int, size: int, *filters: ColumnElement[bool]
) -> List[ConversationShareTable]:
    """Return a page of share links owned by the user, newest first, narrowed by ``filters``."""
    result = await db.execute(
        select(ConversationShareTable)
        .where(ConversationShareTable.owner_user_id == owner_user_id, *filters)
        .order_by(ConversationShareTable.created_at.desc())
        .offset((page - 1) * size)
        .limit(size)
    )
    return list(result.scalars().all())
