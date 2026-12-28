"""What an agent may do with its user's conversations (plan 57): list, rename, pin and archive them.

The agent asks through the internal endpoints while it answers; the approval,
when the conversation's mode wants one, was given before the call. Nothing here
deletes, and everything can be undone the same way.

Each change names the conversation by its id **and** the title it has now. The
approval card shows those titles, so a call whose title is not the real one
changes nothing: what was approved is what is done.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import exists, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from core.database import ConversationTable, MessageTable, UserPreferencesTable, UserTable
from core.settings import settings
from engine.agents.catalog import get_agent_by_id, is_hidden_agent
from engine.conversations.search import build_like_pattern, clean_search_query, in_sight
from engine.inference.runs.decisions import run_is_interactive
from schema import (
    AgentConversationOut,
    AgentConversationsOut,
    ConversationChangeIn,
    ConversationsChangeIn,
    ConversationsChangeOut,
    SkippedChangeOut,
)

#: One page of ``list_conversations``; also the most one call may change.
PAGE_SIZE = 50
_UNTITLED = "Untitled chat"
_ACTIVE = ("queued", "running")


def may_manage_conversations(run: MessageTable, conversation: ConversationTable, agent: Any) -> bool:
    """Whether this answer's agent may start conversations and tidy the user's.

    Only in a chat with the user: not for a schedule, a private conversation, a
    builder's trial, or an agent that runs behind a command.
    """
    return (
        run_is_interactive(run)
        and not conversation.is_private
        and not conversation.is_trial
        and not is_hidden_agent(agent)
    )


async def calling_run(
    db: AsyncSession, user_id: str, conversation_id: str, run_id: str, *, lock: bool = False
) -> tuple[MessageTable, ConversationTable]:
    """The answer an agent is calling from, and its conversation, both checked.

    ``404`` unless the answer is being written now in a conversation of this
    user's; ``403`` where the agent has no such ability. ``lock`` makes the
    calls of one answer wait for each other.
    """
    query = select(MessageTable).where(MessageTable.id == run_id, MessageTable.conversation_id == conversation_id)
    run = (await db.execute(query.with_for_update() if lock else query)).scalar_one_or_none()
    conversation = await db.get(ConversationTable, conversation_id)
    if run is None or conversation is None or conversation.user_id != user_id or run.streaming_status not in _ACTIVE:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such answer in progress.")
    agent = await get_agent_by_id(run.agent_id) if run.agent_id else None
    if not may_manage_conversations(run, conversation, agent):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not available in this conversation.")
    return run, conversation


def title_of(conversation: ConversationTable) -> str:
    """The title an agent knows the conversation by. Never words of its messages."""
    return (conversation.title or "").strip() or _UNTITLED


def _users_own(user_id: str) -> tuple:
    return (
        ConversationTable.user_id == user_id,
        ConversationTable.is_private.is_(False),
        ConversationTable.is_trial.is_(False),
    )


def _for_agent(row: ConversationTable, current_id: str) -> AgentConversationOut:
    """A conversation as an agent sees it."""
    return AgentConversationOut(
        id=row.id, title=title_of(row), created_at=row.created_at, last_used_at=row.updated_at,
        pinned=row.is_pinned, archived=row.is_archived, nested_under=row.nested_parent_id,
        current=row.id == current_id,
    )


async def list_for_agent(
    db: AsyncSession, user_id: str, conversation_id: str, *, words: str, archived: bool, page: int
) -> AgentConversationsOut:
    """One page of the user's conversations, most recent first: titles and dates, never content.

    ``words`` looks in the titles; in the messages too only when the user lets
    their agents search past conversations.
    """
    where = [*_users_own(user_id), ConversationTable.is_archived.is_(True) if archived else in_sight()]
    query = clean_search_query(words)
    if query:
        pattern = build_like_pattern(query)
        matches = [ConversationTable.title.ilike(pattern, escape="\\")]
        searchable = await db.scalar(
            select(UserPreferencesTable.search_past_convs).where(UserPreferencesTable.user_id == user_id)
        )
        if searchable:
            matches.append(exists().where(
                MessageTable.conversation_id == ConversationTable.id,
                MessageTable.content.ilike(pattern, escape="\\"),
            ))
        where.append(or_(*matches))
    total = await db.scalar(select(func.count()).select_from(ConversationTable).where(*where)) or 0
    rows = (
        await db.execute(
            select(ConversationTable)
            .where(*where)
            .order_by(ConversationTable.updated_at.desc(), ConversationTable.id)
            .offset((page - 1) * PAGE_SIZE)
            .limit(PAGE_SIZE)
        )
    ).scalars().all()
    return AgentConversationsOut(
        total=total,
        page=page,
        pages=max(1, -(-total // PAGE_SIZE)),
        conversations=[_for_agent(row, conversation_id) for row in rows],
    )


@dataclass
class _Changes:
    """The conversations one call changed, and those it left alone and why."""

    skipped: list[SkippedChangeOut] = field(default_factory=list)
    touched: set[str] = field(default_factory=set)


async def _set(db: AsyncSession, conversation_id: str, **values: Any) -> None:
    """Write to one conversation without counting it as used: its place in the list
    and its two dates stay, unless ``values`` sets them."""
    kept = {"updated_at": ConversationTable.updated_at, "last_message_at": ConversationTable.last_message_at}
    await db.execute(
        update(ConversationTable)
        .where(ConversationTable.id == conversation_id)
        .values(**{**kept, **values})
        .execution_options(synchronize_session=False)
    )


def _now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


async def change_for_agent(
    db: AsyncSession, user_id: str, conversation_id: str, change: ConversationsChangeIn
) -> tuple[ConversationsChangeOut, list[ConversationTable]]:
    """Make one kind of change to several of the user's conversations, in one transaction.

    One that cannot be changed is skipped with its reason; the others go on.
    Also returns every row that changed, for the sidebars. Commits.
    """
    changes = _Changes()
    if change.action == "pin":
        # One at a time per user, as from the row's menu, so the cap holds.
        await db.execute(select(UserTable.id).where(UserTable.id == user_id).with_for_update())
    ids = {item.id for item in change.conversations}
    found = {
        row.id: row
        for row in (
            await db.execute(select(ConversationTable).where(ConversationTable.id.in_(ids), *_users_own(user_id)))
        ).scalars()
    }
    current = await db.get(ConversationTable, conversation_id)
    in_use = {conversation_id, current.nested_parent_id if current is not None else None}
    pins_left = settings.conversations.max_pinned
    if change.action == "pin":
        pins_left -= await db.scalar(
            select(func.count())
            .select_from(ConversationTable)
            .where(ConversationTable.user_id == user_id, ConversationTable.is_pinned.is_(True))
        ) or 0
    seen: set[str] = set()
    for item in change.conversations:
        if item.id in seen:
            continue
        seen.add(item.id)
        row = found.get(item.id)
        reason = _refusal(row, item, change.action, in_use=in_use, pins_left=pins_left)
        if row is None or reason is not None:
            changes.skipped.append(SkippedChangeOut(id=item.id, title=item.title, reason=reason or "not found"))
            continue
        if change.action == "pin" and not row.is_pinned:
            pins_left -= 1
        await _apply(db, row, item, change.action, changes)
    await db.commit()
    rows = await _reload(db, changes.touched)
    by_id = {row.id: row for row in rows}
    done = [
        _for_agent(by_id[item.id], conversation_id) for item in change.conversations if item.id in by_id
    ]
    return ConversationsChangeOut(done=done, skipped=changes.skipped), rows


def _refusal(
    row: ConversationTable | None, item: ConversationChangeIn, action: str, *, in_use: set[str | None], pins_left: int
) -> str | None:
    """Why this one is left as it is; ``None`` when it may change."""
    if row is None:
        return "not found"
    if title_of(row) != item.title.strip():
        return f"its title is “{title_of(row)}”, not the one given"
    if action == "archive" and row.id in in_use:
        return "it is the conversation we are in"
    if action == "pin":
        if row.is_archived:
            return "it is archived"
        if row.nested_parent_id is not None:
            return "a nested conversation cannot be pinned"
        if not row.is_pinned and pins_left <= 0:
            return f"at most {settings.conversations.max_pinned} conversations can be pinned"
    return None


async def _apply(
    db: AsyncSession, row: ConversationTable, item: ConversationChangeIn, action: str, changes: _Changes
) -> None:
    """One conversation's change, as its row's menu makes it."""
    changes.touched.add(row.id)
    if action == "rename":
        await _set(db, row.id, title=item.new_title)
    elif action in ("pin", "unpin"):
        pinned = action == "pin"
        if row.is_pinned != pinned:
            await _set(db, row.id, is_pinned=pinned, pinned_at=_now() if pinned else None)
    elif action == "archive":
        if not row.is_archived:
            await _set(db, row.id, is_archived=True, archived_at=_now(), is_pinned=False, pinned_at=None)
    elif row.is_archived:
        # Back in the sidebar counts as used, so it is not archived again the
        # next day; a nested one brings back the conversation it is under.
        for back in filter(None, (row.id, row.nested_parent_id)):
            await _set(db, back, is_archived=False, archived_at=None, updated_at=_now())
            changes.touched.add(back)


async def _reload(db: AsyncSession, ids: set[str]) -> list[ConversationTable]:
    if not ids:
        return []
    return list((
        await db.execute(
            select(ConversationTable)
            .options(selectinload(ConversationTable.agent))
            .where(ConversationTable.id.in_(ids))
            .execution_options(populate_existing=True)
        )
    ).scalars())
