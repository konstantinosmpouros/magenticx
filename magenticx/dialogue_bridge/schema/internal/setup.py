"""Internal (agents → bridge) shape of what a user has set up, as an agent sees it.

Names, states and ids only: never a key, a hint of one, an account's address, a
prompt or a workflow's steps.
"""
from typing import Literal

from pydantic import BaseModel, Field

from schema.base import UTCDateTime

SetupConnectorState = Literal[
    "on", "off", "sign_in_needed", "key_needed", "tools_changed", "unreachable",
]


class SetupConnectorOut(BaseModel):
    id: str
    name: str
    state: SetupConnectorState
    #: What the user's sign-in allows there, where the service tells reading from writing.
    access: str | None = None


class SetupItemOut(BaseModel):
    """Something with a page of its own and nothing more to say."""
    id: str
    name: str


class SetupScheduleOut(BaseModel):
    name: str
    agent: str | None = None
    #: Its rule in words: "every day", "cron 0 8 * * 1 (Europe/Athens)".
    when: str
    #: ``active`` | ``paused`` | ``completed`` | ``failed``.
    status: str
    next_run_at: UTCDateTime | None = None
    last_run_status: str | None = None


class SetupWorkflowOut(BaseModel):
    id: str
    name: str
    #: Published: it can run. False is a draft.
    published: bool
    when: str | None = None


class SetupProviderOut(BaseModel):
    name: str
    #: ``active`` (its models can be picked) or why not (``broken``, ``inactive``, …).
    state: str


class UserSetupOut(BaseModel):
    """At most ``limit`` of each kind."""
    limit: int
    connectors: list[SetupConnectorOut] = Field(default_factory=list)
    #: Services of the catalogue the user has not added.
    connectors_to_add: list[SetupItemOut] = Field(default_factory=list)
    schedules: list[SetupScheduleOut] = Field(default_factory=list)
    #: ``None`` when they could not be read just now.
    workflows: list[SetupWorkflowOut] | None = None
    agents: list[SetupItemOut] = Field(default_factory=list)
    providers: list[SetupProviderOut] = Field(default_factory=list)
