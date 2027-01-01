"""Internal (agents → bridge) shapes of the schedule tools: what an agent asks for in a chat with its user.

Words an agent and its user use, not the columns': a moment in the user's own
time zone, "every so many minutes", an agent by its name. The engine turns them
into the ordinary ``ScheduledTaskCreate`` / ``ScheduledTaskUpdate``, whose rules
then hold for a schedule made in a chat as for one made in the form.
"""
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from schema.base import known_time_zone
from schema.internal.conversations import AgentCallIn, SkippedChangeOut
from schema.internal.setup import SetupWorkflowOut

#: What a run may do by itself. "Ask about the tools I chose" is left to the form.
AgentScheduleApprovals = Literal["ask_changes", "always_ask", "autopilot"]


class AgentScheduleWhen(BaseModel):
    """When it runs: once, every so many minutes, or by a cron rule. Exactly one."""
    model_config = ConfigDict(extra="forbid")

    once: datetime | None = None
    every_minutes: int | None = Field(None, ge=1, le=527_040)
    cron: str | None = Field(None, max_length=120)
    #: The zone ``once`` and ``cron`` are read in. Never assumed.
    timezone: str | None = Field(None, max_length=64)

    @model_validator(mode="after")
    def _one_rule_in_a_known_zone(self) -> "AgentScheduleWhen":
        if sum(value is not None for value in (self.once, self.every_minutes, self.cron)) != 1:
            raise ValueError("Give exactly one of once, every_minutes and cron.")
        if self.every_minutes is None:
            self.timezone = known_time_zone(self.timezone)
            if self.timezone is None:
                raise ValueError("A known time zone is needed, like Europe/Athens.")
        return self


class AgentSchedulesIn(AgentCallIn):
    """``list_schedules``: all of them, or one with its instruction."""
    id: str | None = Field(None, max_length=64)


class AgentScheduleCreateIn(AgentCallIn):
    """``create_schedule``."""
    title: str = Field(min_length=1, max_length=200)
    instruction: str = Field(min_length=1, max_length=8000)
    when: AgentScheduleWhen
    #: By name. Empty: the agent of the chat.
    agent: str | None = Field(None, max_length=200)
    one_chat: bool = False
    approvals: AgentScheduleApprovals = "ask_changes"
    notify: bool = True
    #: Its last day, in the same zone as its times.
    ends_on: date | None = None
    ends_after_runs: int | None = Field(None, ge=1, le=100_000)


class AgentScheduleUpdateIn(AgentCallIn):
    """``update_schedule``. ``title`` is the one it has now: what the user approved. What is left out stays."""
    id: str = Field(min_length=1, max_length=64)
    title: str = Field(max_length=200)
    new_title: str | None = Field(None, min_length=1, max_length=200)
    instruction: str | None = Field(None, min_length=1, max_length=8000)
    when: AgentScheduleWhen | None = None
    agent: str | None = Field(None, max_length=200)
    one_chat: bool | None = None
    approvals: AgentScheduleApprovals | None = None
    notify: bool | None = None
    ends_on: date | None = None
    ends_after_runs: int | None = Field(None, ge=1, le=100_000)
    no_end: bool = False
    paused: bool | None = None


class AgentScheduleRef(BaseModel):
    """One schedule to delete, by its id and the title it has now."""
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    title: str = Field(max_length=200)


class AgentSchedulesDeleteIn(AgentCallIn):
    """``delete_schedule``."""
    schedules: list[AgentScheduleRef] = Field(min_length=1, max_length=50)


class AgentScheduleOut(BaseModel):
    """A schedule as an agent sees it. Every time is in ``time_zone``."""
    id: str
    title: str
    when: str
    time_zone: str
    #: ``active``, ``paused``, ``completed``, ``failed``; or what its run does now.
    state: str
    next_runs: list[str]
    last_run: str | None = None
    agent: str | None = None
    one_chat: bool
    approvals: str
    notify: bool
    ends: str | None = None
    link: str
    instruction: str | None = None


class AgentSchedulesOut(BaseModel):
    """The user's schedules, and the workflows that start by a clock (only to be told of)."""
    schedules: list[AgentScheduleOut]
    #: How many older ones were left out.
    more: int = 0
    #: None: they could not be read now.
    workflows: list[SetupWorkflowOut] | None = None


class AgentSchedulesDeletedOut(BaseModel):
    done: list[AgentScheduleRef]
    skipped: list[SkippedChangeOut]
