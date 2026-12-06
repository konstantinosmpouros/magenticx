"""The user's local clock on the run context: their time zone and locale.

The agents service puts the current date and time on each new message (not in
the system prompt, so the prompt cache holds). The *time* is always its own
clock — the browser's clock is never trusted — but which zone to read it in,
and the language tag, come from the user:

* The browser sends its IANA time zone and language tag with every run start
  (``InferenceStartPayload`` / ``AgentTrialStart``). The schema already dropped
  an invalid value to ``None`` (``schema.base``); :func:`remember_client_clock`
  keeps the last valid pair on the user's row.
* Every run reads them back from that row (:func:`local_time_context`), so a
  headless run — a scheduled task, a background task's wake-up, a queued send —
  gets the user's last known zone without a browser in the loop. A scheduled
  task's own configured zone wins over the user's: its schedule is set in it.

The pair rides the shared context block, so the ``/resume`` legs of a paused
run and a retry keep it; the agents service re-validates both fail-closed.
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ScheduledTaskTable, UserTable
from schema.base import known_time_zone, locale_tag


async def remember_client_clock(
    db: AsyncSession, user_id: str, time_zone: str | None, locale: str | None
) -> None:
    """Keep the browser's time zone and locale on the user's row, each only when given.

    A missing or invalid value (already ``None``) never clears a stored one: a
    browser that sends nothing must not erase what a previous one told us. The
    row is written only when something changed, and ``updated_at`` is left as
    it was — this is a hint about the browser, not an edit of the account.
    """
    values: dict[str, Any] = {}
    changed = []
    if time_zone is not None:
        values["time_zone"] = time_zone
        changed.append(UserTable.time_zone.is_distinct_from(time_zone))
    if locale is not None:
        values["locale"] = locale
        changed.append(UserTable.locale.is_distinct_from(locale))
    if not values:
        return
    await db.execute(
        update(UserTable)
        .where(UserTable.id == user_id, or_(*changed))
        .values(**values, updated_at=UserTable.updated_at)
    )
    await db.commit()


async def local_time_context(
    db: AsyncSession, user_id: str, scheduled_task_id: str | None = None
) -> dict[str, Any]:
    """The run context's ``time_zone`` / ``locale`` entries, each only when known.

    The zone is the scheduled task's own when the run is a fire of a task that
    has one, else the user's last known. Both are re-checked on the way out, so
    a stored value this host no longer knows is dropped, not forwarded.
    """
    row = (
        await db.execute(select(UserTable.time_zone, UserTable.locale).where(UserTable.id == user_id))
    ).one_or_none()
    time_zone = known_time_zone(row.time_zone) if row else None
    locale = locale_tag(row.locale) if row else None
    if scheduled_task_id:
        task_zone = known_time_zone(
            await db.scalar(select(ScheduledTaskTable.timezone).where(ScheduledTaskTable.id == scheduled_task_id))
        )
        time_zone = task_zone or time_zone
    context: dict[str, Any] = {}
    if time_zone:
        context["time_zone"] = time_zone
    if locale:
        context["locale"] = locale
    return context


__all__ = ["local_time_context", "remember_client_clock"]
