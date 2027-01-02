"""How the workflows and schedules of a conversation stand now, for their cards in its PDF.

A run's events tell how each stood when it was made. It may have been paused,
changed or deleted since, and a document must not state what is no longer so:
a card says a state, and the next run, only as read here. What is deleted, is
not this person's or cannot be reached is missing, and its card says neither.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import ScheduledTaskTable, WorkflowScheduleTable
from core.logging import get_logger
from engine.automation.workflows import list_workflows
from engine.conversations.share_pdf.parts import Part, Present, Schedule, Workflow
from engine.conversations.share_pdf.words import Words
from schema import WorkflowOut
from schema.base import known_time_zone

logger = get_logger(__name__)


async def load_present(db: AsyncSession, user_id: str, parts: list[Part], words: Words) -> dict[str, Present]:
    """The present of each workflow and schedule among ``parts``, by its id: at most two queries and one call."""
    present: dict[str, Present] = {}
    schedules = {part.id for part in parts if isinstance(part, Schedule) and part.id}
    if schedules:
        rows = await db.scalars(
            select(ScheduledTaskTable).where(ScheduledTaskTable.user_id == user_id, ScheduledTaskTable.id.in_(schedules))
        )
        present |= {row.id: _of_schedule(row, words) for row in rows}
    flows = {part.id: part for part in parts if isinstance(part, Workflow) and part.id}
    if flows:
        rows = await db.scalars(
            select(WorkflowScheduleTable).where(
                WorkflowScheduleTable.user_id == user_id, WorkflowScheduleTable.workflow_id.in_(flows)
            )
        )
        timed = {row.workflow_id: _of_schedule(row, words) for row in rows}
        try:
            listed = await list_workflows(user_id)
        except HTTPException as exc:
            logger.warning("pdf_workflows_unavailable", "A PDF export shows its workflows without their state",
                           status_code=exc.status_code)
            listed = []
        present |= {item.id: _of_workflow(flows[item.id], item, timed.get(item.id)) for item in listed if item.id in flows}
    return present


def _of_schedule(row: ScheduledTaskTable | WorkflowScheduleTable, words: Words) -> Present:
    zone = known_time_zone(row.timezone)
    clock = ZoneInfo(zone) if zone else words.zone

    def on_its_clock(moment: datetime) -> datetime:
        return (moment if moment.tzinfo else moment.replace(tzinfo=UTC)).astimezone(clock).replace(tzinfo=None)

    spec = row.schedule_spec or {}
    times: dict[str, Any] = {}
    if row.schedule_kind == "cron":
        times = {"cron": spec.get("cron_expr")}
    elif row.schedule_kind == "interval":
        times = {"everySeconds": spec.get("interval_seconds")}
    elif isinstance(spec.get("run_at"), str):
        times = {"runAt": on_its_clock(datetime.fromisoformat(spec["run_at"])).isoformat()}
    runs = row.status == "active" and row.next_run_at is not None
    return Present(
        row.status if row.status in ("active", "paused") else "", times, on_its_clock(row.next_run_at) if runs else None
    )


def _of_workflow(part: Workflow, now: WorkflowOut, timed: Present | None) -> Present:
    """As the chat's card says it: on, paused, or not on yet (the workflow, or the changes this answer made to it)."""
    times = timed.times if timed else {}
    if now.liveVersionNo is None:
        return Present("workflow_needs", times)
    if timed and timed.state == "paused":
        return Present("paused", times)
    if part.state != "on" and now.unpublishedChanges:
        return Present("workflow_needs_change", times)
    if part.starts.get("kind") == "trigger.schedule" and not (timed and timed.state):
        # Its schedule is spent or switched off: it is there, and nothing starts it.
        return Present("", times)
    return Present("workflow_on_changed" if part.existing else "workflow_on", times)


__all__ = ["load_present"]
