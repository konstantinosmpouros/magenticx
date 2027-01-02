"""The rows of a data export, read in keyset pages on short sessions.

Every query walks an index in order (no sort, no temp file) and no session,
connection or transaction outlives its page. Attachment bytes come in
``EXPORT_CHUNK_BYTES`` slices.
"""
from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.sql import Select

from core.database import (
    AttachmentTable,
    BlobTable,
    ConversationGroupTable,
    ConversationGroupWorkflowTable,
    ConversationTable,
    ConversationTaskTable,
    MessageTable,
    MessageUsageTable,
    ProblemReportTable,
    ScheduleFireTable,
    SessionLocal,
    ToolUsageTable,
    ConnectorActivityTable,
    UserAgentModelOverrideTable,
    UserMcpServerTable,
    UserModelServerTable,
    UserProviderTable,
    WorkflowRunEventTable,
    WorkflowRunTable,
    WorkflowScheduleTable,
    WorkflowTriggerTable,
)
from core.database.models import UserIdentityTable, UserSessionTable
from core.settings import settings
from engine.account.data_export.columns import (
    _ATTACHMENTS,
    _CONVERSATION_GROUPS,
    _CONVERSATION_TASKS,
    _CONVERSATIONS,
    _DEVICES,
    _GROUPED_WORKFLOWS,
    _MCP_SERVERS,
    _MESSAGE_USAGE,
    _MESSAGES,
    _MODEL_OVERRIDES,
    _PROBLEM_REPORTS,
    _SCHEDULE_FIRES,
    _SIGN_IN_METHODS,
    _TOOL_USAGE,
    _CONNECTOR_ACTIVITY,
    _WORKFLOW_RUN_EVENTS,
    _WORKFLOW_RUNS,
    _WORKFLOW_SCHEDULES,
    _WORKFLOW_TRIGGERS,
)
from engine.account.data_export.formats import attachment_archive_path, problem_picture_path
from engine.account.providers import export as provider_export


async def _pages(build: Callable[[Optional[tuple]], Select], key: Callable[[dict], tuple]) -> AsyncIterator[dict]:
    """Every row of a keyset-paged query, one short session per page.

    ``build(after)`` returns the query for the page after ``after`` (``None`` for
    the first page); ``key(row)`` is the keyset of a row. No session, connection
    or transaction outlives its page.
    """
    after: Optional[tuple] = None
    size = settings.export.page_rows
    while True:
        async with SessionLocal() as session:
            rows = [dict(row._mapping) for row in (await session.execute(build(after).limit(size))).all()]
        for row in rows:
            yield row
        if len(rows) < size:
            return
        after = key(rows[-1])


def _by_id(base: Select, column) -> Callable[[Optional[tuple]], Select]:
    def build(after: Optional[tuple]) -> Select:
        query = base.order_by(column)
        return query if after is None else query.where(column > after[0])
    return build


async def _provider_rows(user_id: str) -> AsyncIterator[dict]:
    """The user's model providers (plan 47): id, state, dates, model count — never a key.

    One row per configured provider (a handful), ordered by the unique
    ``(user_id, provider_id)`` index.
    """
    base = select(*provider_export.EXPORT_COLUMNS).where(UserProviderTable.user_id == user_id)
    async for row in _pages(_by_id(base, UserProviderTable.provider_id), lambda r: (r["provider_id"],)):
        yield provider_export.export_row(row)


async def _model_server_rows(user_id: str) -> AsyncIterator[dict]:
    """The user's custom model servers (plan 47 §3.12): name, URL, models and their facts — never a key.

    The key lives in ``user_secrets`` (exported as a hint in ``secrets.ndjson``),
    never on this row. Ordered by the primary key.
    """
    base = select(*provider_export.EXPORT_SERVER_COLUMNS).where(UserModelServerTable.user_id == user_id)
    async for row in _pages(_by_id(base, UserModelServerTable.id), lambda r: (r["id"],)):
        yield row


def _sign_in_method_rows(user_id: str) -> AsyncIterator[dict]:
    """The account's linked sign-in methods, keyset-paged on the primary key."""
    base = select(*_SIGN_IN_METHODS).where(UserIdentityTable.user_id == user_id)
    return _pages(_by_id(base, UserIdentityTable.id), lambda r: (r["id"],))


def _device_rows(user_id: str) -> AsyncIterator[dict]:
    """The devices the account is signed in on, keyset-paged on the primary key."""
    base = select(*_DEVICES).where(UserSessionTable.user_id == user_id)
    return _pages(_by_id(base, UserSessionTable.id), lambda r: (r["id"],))


async def _problem_report_rows(user_id: str, include_files: bool) -> AsyncIterator[dict]:
    """The problems the user reported, each with where its picture is in this archive."""
    base = select(*_PROBLEM_REPORTS).where(ProblemReportTable.user_id == user_id)
    async for row in _pages(_by_id(base, ProblemReportTable.id), lambda r: (r["id"],)):
        has_picture = row.pop("picture_mime") is not None
        row["archive_path"] = problem_picture_path(row["id"]) if include_files and has_picture else None
        yield row


def _model_override_rows(user_id: str) -> AsyncIterator[dict]:
    """The user's model per agent slot, keyset-paged on the primary key."""
    base = select(*_MODEL_OVERRIDES).where(UserAgentModelOverrideTable.user_id == user_id)

    def build(after: Optional[tuple]) -> Select:
        query = base.order_by(UserAgentModelOverrideTable.agent_slug, UserAgentModelOverrideTable.slot)
        if after is None:
            return query
        return query.where(
            (UserAgentModelOverrideTable.agent_slug > after[0])
            | ((UserAgentModelOverrideTable.agent_slug == after[0]) & (UserAgentModelOverrideTable.slot > after[1]))
        )

    return _pages(build, lambda r: (r["agent_slug"], r["slot"]))


async def _mcp_server_rows(user_id: str) -> AsyncIterator[dict]:
    """The user's MCP servers (plan 46), each with its tool names instead of the snapshot.

    Ordered by server_id within the user: the primary key, no sort.
    """
    base = select(*_MCP_SERVERS).where(UserMcpServerTable.user_id == user_id)
    async for row in _pages(_by_id(base, UserMcpServerTable.server_id), lambda r: (r["server_id"],)):
        snapshot = row.pop("tools_snapshot", None)
        tools = snapshot.get("tools") if isinstance(snapshot, dict) else None
        row["tools"] = [str(t.get("name")) for t in tools or [] if isinstance(t, dict) and t.get("name")]
        yield row


# A builder "Try it" chat (plan 40) is a scratch pad, not the user's history:
# it is left out of the export with everything hanging off it.
def _conversation_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_CONVERSATIONS).where(ConversationTable.user_id == user_id, ConversationTable.is_trial.is_(False))
    return _pages(_by_id(base, ConversationTable.id), lambda r: (r["id"],))


async def _conversation_ids(user_id: str) -> AsyncIterator[str]:
    base = select(ConversationTable.id).where(ConversationTable.user_id == user_id, ConversationTable.is_trial.is_(False))
    async for row in _pages(_by_id(base, ConversationTable.id), lambda r: (r["id"],)):
        yield row["id"]


def _message_rows(conversation_id: str) -> AsyncIterator[dict]:
    # Ordered range scan on ix_messages_conversation_id_id: no sort. Keyed on id,
    # not created_at — a timestamp can come back at a different precision than it
    # is bound at (SQLite drops the fraction), which would skip rows at a page
    # boundary. Readers wanting chronology sort by created_at.
    return _pages(_by_id(select(*_MESSAGES).where(MessageTable.conversation_id == conversation_id),
                         MessageTable.id), lambda r: (r["id"],))


def _attachment_rows(conversation_id: str) -> AsyncIterator[dict]:
    base = (select(*_ATTACHMENTS)
            .join(MessageTable, MessageTable.id == AttachmentTable.message_id)
            .where(MessageTable.conversation_id == conversation_id))
    return _pages(_by_id(base, AttachmentTable.id), lambda r: (r["id"],))


async def _all_messages(user_id: str) -> AsyncIterator[dict]:
    async for conversation_id in _conversation_ids(user_id):
        async for row in _message_rows(conversation_id):
            yield row


async def _all_conversation_tasks(user_id: str) -> AsyncIterator[dict]:
    # Per conversation, on ix_conversation_tasks_conversation_id, like messages.
    async for conversation_id in _conversation_ids(user_id):
        base = select(*_CONVERSATION_TASKS).where(ConversationTaskTable.conversation_id == conversation_id)
        async for row in _pages(_by_id(base, ConversationTaskTable.task_id), lambda r: (r["task_id"],)):
            yield row


async def _all_message_usage(user_id: str) -> AsyncIterator[dict]:
    # Per conversation, like messages: each page is a small range on
    # ix_message_usage_conversation_id rather than a sort over every row the
    # user owns.
    async for conversation_id in _conversation_ids(user_id):
        base = select(*_MESSAGE_USAGE).where(MessageUsageTable.conversation_id == conversation_id)
        async for row in _pages(_by_id(base, MessageUsageTable.id), lambda r: (r["id"],)):
            yield row


async def _all_tool_usage(user_id: str) -> AsyncIterator[dict]:
    # Per conversation, on ix_tool_usage_conversation_id, like message_usage.
    async for conversation_id in _conversation_ids(user_id):
        base = select(*_TOOL_USAGE).where(ToolUsageTable.conversation_id == conversation_id)
        async for row in _pages(_by_id(base, ToolUsageTable.id), lambda r: (r["id"],)):
            yield row


def _connector_activity_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_CONNECTOR_ACTIVITY).where(ConnectorActivityTable.user_id == user_id)
    return _pages(_by_id(base, ConnectorActivityTable.id), lambda r: (r["id"],))


def _conversation_group_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_CONVERSATION_GROUPS).where(ConversationGroupTable.user_id == user_id)
    return _pages(_by_id(base, ConversationGroupTable.id), lambda r: (r["id"],))


def _grouped_workflow_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_GROUPED_WORKFLOWS).where(ConversationGroupWorkflowTable.user_id == user_id)
    return _pages(_by_id(base, ConversationGroupWorkflowTable.workflow_id), lambda r: (r["workflow_id"],))


def _schedule_fire_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_SCHEDULE_FIRES).where(ScheduleFireTable.user_id == user_id)
    return _pages(_by_id(base, ScheduleFireTable.id), lambda r: (r["id"],))


def _workflow_schedule_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_WORKFLOW_SCHEDULES).where(WorkflowScheduleTable.user_id == user_id)
    return _pages(_by_id(base, WorkflowScheduleTable.workflow_id), lambda r: (r["workflow_id"],))


def _workflow_trigger_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_WORKFLOW_TRIGGERS).where(WorkflowTriggerTable.user_id == user_id)
    return _pages(_by_id(base, WorkflowTriggerTable.workflow_id), lambda r: (r["workflow_id"],))


def _workflow_run_rows(user_id: str) -> AsyncIterator[dict]:
    base = select(*_WORKFLOW_RUNS).where(WorkflowRunTable.user_id == user_id)
    return _pages(_by_id(base, WorkflowRunTable.id), lambda r: (r["id"],))


async def _all_workflow_run_events(user_id: str) -> AsyncIterator[dict]:
    # Per run, as an ordered range on the (run_id, seq) primary key.
    async for run in _workflow_run_rows(user_id):
        base = select(*_WORKFLOW_RUN_EVENTS).where(WorkflowRunEventTable.run_id == run["id"])
        async for row in _pages(_by_id(base, WorkflowRunEventTable.seq), lambda r: (r["seq"],)):
            yield row


async def _all_attachments(user_id: str, include_files: bool) -> AsyncIterator[dict]:
    async for conversation_id in _conversation_ids(user_id):
        async for row in _attachment_rows(conversation_id):
            blob_id = row.pop("blob_id")
            row["archive_path"] = (attachment_archive_path(row["id"], row["file_name"])
                                   if include_files and blob_id else None)
            yield row


async def _blob_slices(blob_id: str) -> AsyncIterator[bytes]:
    """An attachment's bytes, ``EXPORT_CHUNK_BYTES`` at a time."""
    size = settings.export.chunk_bytes
    position = 1
    while True:
        async with SessionLocal() as session:
            chunk = (await session.execute(
                select(func.substring(BlobTable.data, position, size)).where(BlobTable.id == blob_id)
            )).scalar_one_or_none()
        if not chunk:
            return
        data = chunk.tobytes() if isinstance(chunk, memoryview) else bytes(chunk)
        yield data
        if len(data) < size:
            return
        position += len(data)

async def _single_row(columns: tuple, where) -> Optional[dict]:
    async with SessionLocal() as session:
        row = (await session.execute(select(*columns).where(where))).first()
    return dict(row._mapping) if row else None

