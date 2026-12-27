"""The Archived chats and Shared links pages: long lists, grouped by month and searchable.

The page first asks how many rows each month holds, then loads the rows of the
months the person opens, a page at a time. Months are in UTC.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from sqlalchemy import ColumnElement, and_, extract, func, not_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from core.database import ConversationShareTable, ConversationTable
from engine.conversations.search import build_like_pattern
from schema import MonthCount

ShareState = Literal["active", "ended"]


def matches_title(title: InstrumentedAttribute, query: str | None) -> list[ColumnElement[bool]]:
    """The filter for what was typed in the search box; none when it is empty."""
    typed = (query or "").strip()
    return [title.ilike(build_like_pattern(typed), escape="\\")] if typed else []


def in_month(moment: InstrumentedAttribute, month: str | None) -> list[ColumnElement[bool]]:
    """The filter for one ``YYYY-MM`` (the route checked its shape); none when not asked."""
    if month is None:
        return []
    year, number = (int(part) for part in month.split("-"))
    following = datetime(year + number // 12, number % 12 + 1, 1)
    return [moment >= datetime(year, number, 1), moment < following]


def share_is(state: ShareState, now: datetime) -> ColumnElement[bool]:
    """Whether a link still opens ("active") or has expired or been revoked ("ended")."""
    active = and_(
        ConversationShareTable.is_active.is_(True),
        ConversationShareTable.revoked_at.is_(None),
        or_(ConversationShareTable.expires_at.is_(None), ConversationShareTable.expires_at > now),
    )
    return active if state == "active" else not_(active)


async def _count_months(
    db: AsyncSession, moment: InstrumentedAttribute, *where: ColumnElement[bool]
) -> list[MonthCount]:
    """How many matching rows each month holds, newest month first."""
    year, month = extract("year", moment), extract("month", moment)
    rows = await db.execute(
        select(year, month, func.count())
        .where(moment.is_not(None), *where)
        .group_by(year, month)
        .order_by(year.desc(), month.desc())
    )
    return [MonthCount(month=f"{int(y):04d}-{int(m):02d}", count=count) for y, m, count in rows]


async def count_archived_months(db: AsyncSession, user_id: str, query: str | None) -> list[MonthCount]:
    """The user's archived chats per month of archiving (the rows ``/archived`` lists)."""
    return await _count_months(
        db,
        ConversationTable.archived_at,
        ConversationTable.user_id == user_id,
        ConversationTable.is_private.is_(False),
        ConversationTable.is_trial.is_(False),
        ConversationTable.is_archived.is_(True),
        *matches_title(ConversationTable.title, query),
    )


async def count_share_months(
    db: AsyncSession, user_id: str, state: ShareState, query: str | None, now: datetime
) -> list[MonthCount]:
    """The user's share links in ``state`` per month they were made in."""
    return await _count_months(
        db,
        ConversationShareTable.created_at,
        ConversationShareTable.owner_user_id == user_id,
        share_is(state, now),
        *matches_title(ConversationShareTable.title, query),
    )


def share_filters(
    state: ShareState | None, month: str | None, query: str | None, now: datetime
) -> list[Any]:
    """What narrows ``/shares`` to one group of the page; empty = every link."""
    return [
        *([share_is(state, now)] if state else []),
        *in_month(ConversationShareTable.created_at, month),
        *matches_title(ConversationShareTable.title, query),
    ]
