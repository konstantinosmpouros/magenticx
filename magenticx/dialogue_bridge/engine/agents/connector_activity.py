"""Recent activity: what the agents did with a connector, and in which chat.

A connector acts in the user's own accounts, so its page says what was done
there. Each finished answer (``_finish_run``) and each settled background task
(``apply_status_entry``) leaves one row per tool it called, in the same
transaction, from the ``TOOL_USAGE`` events the agents service marks with the
tool's ``server/tool`` key.

Metadata only: which tool, how often, whether it failed, where and when. What
was sent, read or searched is never in the event, so it cannot be here. The
rows go with their conversation. A workflow's own steps are not in a
conversation, so they are not listed; its run page shows them.
"""
from __future__ import annotations

from collections.abc import Iterable
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ConnectorActivityTable, ConversationTable
from schema import ConnectorActivityItem, ConnectorActivityResponse

#: The newest rows a connector's page can show.
MAX_ITEMS = 30

#: One connector call: the server's id, its own tool name, whether it failed.
ConnectorCall = tuple[str, str, bool]


def connector_call(value: Any) -> ConnectorCall | None:
    """The connector call a ``TOOL_USAGE`` value reports, or None for any other tool."""
    key = value.get("mcp_key") if isinstance(value, dict) else None
    server_id, _, tool = key.partition("/") if isinstance(key, str) else ("", "", "")
    return (server_id[:64], tool[:200], value.get("status") == "error") if server_id and tool else None


def calls_in(events: Iterable[Any]) -> list[ConnectorCall]:
    """The connector calls in a background task's stored events, each once."""
    calls: dict[str, ConnectorCall] = {}
    for event in events:
        if not isinstance(event, dict) or event.get("name") != "TOOL_USAGE":
            continue
        call = connector_call(event.get("value"))
        if call is not None:
            calls[str(event["value"].get("tool_call_id"))] = call
    return list(calls.values())


async def record_activity(
    db: AsyncSession, *, user_id: str, conversation_id: str, source_id: str, calls: Iterable[ConnectorCall]
) -> None:
    """Write what one answer or task (``source_id``) did. A task that settles
    again, after a message put it back to work, replaces its own rows."""
    totals: dict[tuple[str, str], list[int]] = {}
    for server_id, tool, failed in calls:
        total = totals.setdefault((server_id, tool), [0, 0])
        total[0] += 1
        total[1] += int(failed)
    if not totals:
        return
    statement = insert(ConnectorActivityTable).values([
        {"user_id": user_id, "conversation_id": conversation_id, "source_id": source_id,
         "server_id": server_id, "tool": tool, "calls": count, "errors": errors}
        for (server_id, tool), (count, errors) in totals.items()
    ])
    await db.execute(statement.on_conflict_do_update(
        index_elements=["source_id", "server_id", "tool"],
        set_={"calls": statement.excluded.calls, "errors": statement.excluded.errors},
    ))


async def list_activity(db: AsyncSession, user_id: str, server_id: str) -> ConnectorActivityResponse:
    """The newest things done with one connector, newest first."""
    row = ConnectorActivityTable
    found = await db.execute(
        select(row.id, row.tool, row.calls, row.errors, row.created_at,
               row.conversation_id, ConversationTable.title, ConversationTable.is_private)
        .join(ConversationTable, ConversationTable.id == row.conversation_id)
        .where(row.user_id == user_id, row.server_id == server_id)
        .order_by(row.created_at.desc(), row.id)
        .limit(MAX_ITEMS)
    )
    return ConnectorActivityResponse(items=[
        ConnectorActivityItem(
            id=item.id, tool=item.tool, calls=item.calls, errors=item.errors, at=item.created_at,
            conversation_id=None if item.is_private else item.conversation_id,
            conversation_title=None if item.is_private else item.title,
        )
        for item in found
    ])
