"""The user's schedules in the hands of the agent they are talking to (the built-in group Automations).

The agent asks through the internal endpoints while it answers; its user
approved the call before it came, in every approval mode. What it asks for
becomes an ordinary create, update or delete of ``engine.automation.scheduled_tasks``,
so a schedule made in a chat is the one the form would have made.

A change names its schedule by the id **and** the title it has now: the
approval card shows that title, so what was approved is what is done. Every
refusal is one plain sentence, which the agent reads and acts on.
"""
from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import MessageTable, ScheduledTaskTable, UserTable
from core.settings import settings
from engine.account.setup_overview import when_in_words, workflows_for_agent
from engine.agents.catalog import get_cached_agents, is_hidden_agent, list_user_agents
from engine.automation.scheduled_task_views import scheduled_tasks_out
from engine.automation.scheduled_tasks import (
    compute_next_run_at,
    create_scheduled_task,
    delete_scheduled_task,
    get_scheduled_task,
    list_scheduled_tasks_for_user,
    update_scheduled_task,
)
from engine.inference.runs.state import ACTIVE_RUN_STATUSES
from schema import (
    AgentScheduleCreateIn,
    AgentScheduleOut,
    AgentScheduleRef,
    AgentSchedulesDeletedOut,
    AgentSchedulesOut,
    AgentScheduleUpdateIn,
    AgentScheduleWhen,
    ScheduledTaskCreate,
    ScheduledTaskOut,
    ScheduledTaskUpdate,
    SkippedChangeOut,
)
from schema.base import known_time_zone

#: The most schedules one answer may create.
MAX_CREATED = 5
#: The most one list shows, newest first.
MAX_LISTED = 100
_NEXT_RUNS = 3
_UNTITLED_CHARS = 80


def _refuse(reason: str, code: int = status.HTTP_422_UNPROCESSABLE_CONTENT) -> HTTPException:
    return HTTPException(code, reason)


def _title_of(task: ScheduledTaskTable | ScheduledTaskOut) -> str:
    """The title an agent knows it by; an untitled one goes by the start of its instruction."""
    return (task.title or "").strip() or " ".join(task.prompt.split())[:_UNTITLED_CHARS]


async def _users_zone(db: AsyncSession, user_id: str) -> str:
    """The user's last known zone, for what has none of its own (an interval, a moment)."""
    return known_time_zone(await db.scalar(select(UserTable.time_zone).where(UserTable.id == user_id))) or "UTC"


# ------------------------------------------------------------------ what the agent asks -> the form's fields
def _timing(when: AgentScheduleWhen) -> dict[str, Any]:
    if when.every_minutes is not None:
        return {"scheduleKind": "interval", "intervalSeconds": when.every_minutes * 60}
    if when.cron is not None:
        return {"scheduleKind": "cron", "cronExpr": when.cron, "timezone": when.timezone}
    moment = when.once if when.once.tzinfo else when.once.replace(tzinfo=ZoneInfo(when.timezone))
    return {"scheduleKind": "one_off", "runAt": moment}


def _end(ends_on: date | None, ends_after_runs: int | None, zone: str) -> dict[str, Any]:
    """Its end. The last day counts whole."""
    last = None
    if ends_on is not None:
        last = datetime.combine(ends_on, time(23, 59, 59), tzinfo=ZoneInfo(zone))
    return {"maxRuns": ends_after_runs, "expiresAt": last}


def _checked(schema: type[ScheduledTaskCreate] | type[ScheduledTaskUpdate], values: dict[str, Any]) -> Any:
    """The form's own rules over what the agent asked for; the first one broken, as a sentence."""
    try:
        return schema(**{key: value for key, value in values.items() if value is not None})
    except ValidationError as exc:
        raise _refuse(exc.errors()[0]["msg"].removeprefix("Value error, ")) from exc


async def _agent_named(db: AsyncSession, user_id: str, name: str) -> str:
    """The id of the user's agent called ``name``, whatever its case."""
    agents = [a for a in (*get_cached_agents(), *await list_user_agents(db, user_id)) if not is_hidden_agent(a)]
    wanted = " ".join(name.split()).casefold()
    for agent in agents:
        if agent.name.casefold() == wanted:
            return agent.id
    raise _refuse(f"There is no agent called “{name}”. The agents: {', '.join(agent.name for agent in agents)}.")


# ------------------------------------------------------------------ a schedule -> what the agent sees
def _local(moment: datetime, zone: str) -> str:
    return f"{moment.replace(tzinfo=UTC).astimezone(ZoneInfo(zone)):%A %Y-%m-%d %H:%M}"


def _next_runs(task: ScheduledTaskTable) -> Iterator[datetime]:
    """Its next few moments, as the scheduler will come to them."""
    moment = task.next_run_at if task.status == "active" else None
    left = _NEXT_RUNS if task.max_runs is None else min(_NEXT_RUNS, task.max_runs - (task.run_count or 0))
    while moment is not None and left > 0 and (task.expires_at is None or moment <= task.expires_at):
        yield moment
        left -= 1
        moment = compute_next_run_at(task.schedule_kind, task.schedule_spec or {}, task.timezone, after=moment)


def _when(task: ScheduledTaskTable, zone: str) -> str:
    run_at = (task.schedule_spec or {}).get("run_at")
    if task.schedule_kind == "one_off" and run_at:
        return f"once, {_local(datetime.fromisoformat(run_at), zone)}"
    return when_in_words(task.schedule_kind, task.schedule_spec, None)


def _last_run(out: ScheduledTaskOut, zone: str) -> str | None:
    """When it last ran and how it went. A run that never began left no answer to read it from."""
    if out.lastRunAt is None:
        return None
    result = out.lastRunStatus if out.lastRunStatus in ("failed", "skipped") else out.liveStatus or out.lastRunStatus
    said = f": {out.lastError}" if out.lastError and result in ("failed", "skipped") else ""
    return f"{_local(out.lastRunAt.replace(tzinfo=None), zone)}, {result}{said}"


async def _for_agent(
    db: AsyncSession, tasks: list[ScheduledTaskTable], zone: str, *, instruction: bool = False
) -> list[AgentScheduleOut]:
    shown = []
    for task, out in zip(tasks, await scheduled_tasks_out(db, tasks), strict=True):
        own_zone = task.timezone if task.schedule_kind == "cron" and known_time_zone(task.timezone) else zone
        ends = [
            f"after {task.max_runs} runs ({task.run_count or 0} so far)" if task.max_runs is not None else None,
            _local(task.expires_at, own_zone) if task.expires_at is not None else None,
        ]
        state = task.status
        if out.isWaiting:
            state = "its run waits for the user"
        elif out.liveStatus in ACTIVE_RUN_STATUSES:
            state = "running now"
        shown.append(AgentScheduleOut(
            id=task.id, title=_title_of(task), when=_when(task, own_zone), time_zone=own_zone, state=state,
            next_runs=[_local(moment, own_zone) for moment in _next_runs(task)], last_run=_last_run(out, own_zone),
            agent=task.agent_name, one_chat=task.target_mode == "bound", approvals=task.approval_mode,
            notify=task.notify, ends=" or ".join(filter(None, ends)) or None, link=f"/schedules/{task.id}",
            instruction=task.prompt if instruction else None,
        ))
    return shown


# ------------------------------------------------------------------ the four calls
async def list_for_agent(db: AsyncSession, user_id: str, schedule_id: str | None) -> AgentSchedulesOut:
    """Every schedule and every workflow on a clock, or one schedule with its instruction."""
    zone = await _users_zone(db, user_id)
    if schedule_id:
        task = await get_scheduled_task(db, user_id, schedule_id)
        if task is None:
            raise _refuse("There is no such schedule.", status.HTTP_404_NOT_FOUND)
        return AgentSchedulesOut(schedules=await _for_agent(db, [task], zone, instruction=True), workflows=[])
    tasks = await list_scheduled_tasks_for_user(db, user_id)
    workflows = await workflows_for_agent(db, user_id)
    return AgentSchedulesOut(
        schedules=await _for_agent(db, tasks[:MAX_LISTED], zone),
        more=max(0, len(tasks) - MAX_LISTED),
        workflows=None if workflows is None else [workflow for workflow in workflows if workflow.when],
    )


async def create_for_agent(
    db: AsyncSession, user_id: str, run: MessageTable, asked: AgentScheduleCreateIn
) -> AgentScheduleOut:
    """Create a schedule for the agent that is writing ``run``, whose row the caller locked. Commits.

    The limit of one answer counts what was made since it began: an approval
    ends the agent's own part of a run, so only the rows remember. One that is
    already there is refused, which is also what a retried answer meets.
    """
    zone = asked.when.timezone or await _users_zone(db, user_id)
    create = _checked(ScheduledTaskCreate, {
        "agentId": await _agent_named(db, user_id, asked.agent) if asked.agent else run.agent_id,
        "title": asked.title, "prompt": asked.instruction, "targetMode": "bound" if asked.one_chat else "fresh",
        "approvalMode": asked.approvals, "notify": asked.notify,
        **_timing(asked.when), **_end(asked.ends_on, asked.ends_after_runs, zone),
    })
    tasks = await list_scheduled_tasks_for_user(db, user_id)
    began = run.streaming_started_at or run.created_at
    if sum(task.created_at >= began for task in tasks) >= MAX_CREATED:
        raise _refuse(f"At most {MAX_CREATED} schedules can be created in one answer.", status.HTTP_409_CONFLICT)
    same = next((task for task in tasks if task.status == "active" and _is_same(task, create)), None)
    if same is not None:
        raise _refuse(
            f"The user already has this schedule, with the same instruction and time: “{_title_of(same)}” (id {same.id}).",
            status.HTTP_409_CONFLICT,
        )
    user = await db.get(UserTable, user_id)
    task = await create_scheduled_task(db, user, create)
    return (await _for_agent(db, [task], zone))[0]


def _is_same(task: ScheduledTaskTable, create: ScheduledTaskCreate) -> bool:
    spec = task.schedule_spec or {}
    if task.prompt != create.prompt or task.schedule_kind != create.scheduleKind:
        return False
    if create.scheduleKind == "interval":
        return spec.get("interval_seconds") == create.intervalSeconds
    if create.scheduleKind == "cron":
        return (spec.get("cron_expr"), task.timezone) == (create.cronExpr, create.timezone)
    return spec.get("run_at") == create.runAt.isoformat()


def _mismatch(task: ScheduledTaskTable | None, title: str) -> str | None:
    """Why the schedule an agent named is not the one its user approved."""
    if task is None:
        return "not found"
    if _title_of(task) != title.strip():
        return f"its title is “{_title_of(task)}”, not the one given"
    return None


async def update_for_agent(db: AsyncSession, user_id: str, asked: AgentScheduleUpdateIn) -> AgentScheduleOut:
    """Change what the agent named of one schedule. Commits."""
    task = await get_scheduled_task(db, user_id, asked.id, lock=True)
    wrong = _mismatch(task, asked.title)
    if wrong is not None:
        raise _refuse(f"Nothing was changed: {wrong}.", status.HTTP_409_CONFLICT)
    zone = (asked.when.timezone if asked.when else known_time_zone(task.timezone)) or await _users_zone(db, user_id)
    values = {
        "title": asked.new_title, "prompt": asked.instruction, "approvalMode": asked.approvals, "notify": asked.notify,
        "agentId": await _agent_named(db, user_id, asked.agent) if asked.agent else None,
        "targetMode": None if asked.one_chat is None else "bound" if asked.one_chat else "fresh",
        "clearEnd": asked.no_end or None,
        "status": None if asked.paused is None else "paused" if asked.paused else "active",
        **(_timing(asked.when) if asked.when else {}), **_end(asked.ends_on, asked.ends_after_runs, zone),
    }
    if all(value is None for value in values.values()):
        raise _refuse("Nothing to change was given.")
    task = await update_scheduled_task(db, task, _checked(ScheduledTaskUpdate, values))
    return (await _for_agent(db, [task], zone))[0]


async def delete_for_agent(
    db: AsyncSession, user_id: str, schedules: list[AgentScheduleRef]
) -> AgentSchedulesDeletedOut:
    """Delete several schedules, each in its own commit; one that cannot be is skipped with its reason.

    Their chats stay, as ordinary ones: deleting those too is the user's own to do.
    """
    done: list[AgentScheduleRef] = []
    skipped: list[SkippedChangeOut] = []
    for item in {item.id: item for item in schedules}.values():
        task = await get_scheduled_task(db, user_id, item.id, lock=True)
        wrong = _mismatch(task, item.title)
        if wrong is not None:
            skipped.append(SkippedChangeOut(id=item.id, title=item.title, reason=wrong))
            continue
        await delete_scheduled_task(db, task)
        done.append(item)
    return AgentSchedulesDeletedOut(done=done, skipped=skipped)


__all__ = ["MAX_CREATED", "create_for_agent", "delete_for_agent", "list_for_agent", "update_for_agent"]
