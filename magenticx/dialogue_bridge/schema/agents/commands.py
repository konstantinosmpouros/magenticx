"""Slash commands (plan 35): an invocation on a user message, and the catalog the
composer's ``/`` menu lists (proxied from the agents service)."""
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

#: What follows the ``/`` — the agents service's ``COMMAND.md`` name rule.
COMMAND_NAME_PATTERN = r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$"


class CommandInvocation(BaseModel):
    """The command a user message runs. Only the name: the command's argument is
    the message's content, and its instruction lives in the agents service —
    never sent by the browser."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=40, pattern=COMMAND_NAME_PATTERN)


class CommandOut(BaseModel):
    """One command for one agent; ``available`` false keeps it listed, with the reason.

    An ``agent`` command (plan 50 R10: ``/workflow``) hands its turn to another
    platform agent: ``agent`` is its slug and ``agentName`` the name the
    composer shows ("Workflow builder").
    """

    name: str
    kind: Literal["action", "prompt", "agent"]
    description: str
    argumentHint: str = ""
    readOnly: bool = False
    source: str = "builtin"
    available: bool = True
    unavailableReason: Optional[str] = None
    agent: Optional[str] = None
    agentName: Optional[str] = None
    #: The requirement the user lacks when that is why it is unavailable
    #: (``web_search``: no web search server in Plugins; plan 06).
    unavailableCode: Optional[str] = None
    #: An agent command's own hourly start limit (``None`` = ``BUILDS_PER_HOUR``).
    runsPerHour: Optional[int] = Field(default=None, ge=1, le=100)
    #: An agent command's longest wait on the user, in seconds (``None`` = no limit):
    #: past it the run manager cancels the paused run (plan 06 §3.4).
    pauseSeconds: Optional[int] = Field(default=None, ge=60, le=86_400)
    #: When a run counts against ``runsPerHour``: every ``turn`` on the agent, or only
    #: the ``start`` the agent reports (plan 06: a research counts when its plan starts).
    countsOn: Literal["turn", "start"] = "turn"


class CommandListResponse(BaseModel):
    """The ``/`` menu for one (user, agent)."""

    commands: List[CommandOut]


class CommandStartIn(BaseModel):
    """The agents service counting one start of a ``countsOn: "start"`` command (internal; plan 06)."""

    model_config = ConfigDict(extra="forbid")

    user_id: str = Field(min_length=1, max_length=128)
    #: The hidden agent that answers the command (its slug).
    agent: str = Field(min_length=1, max_length=80, pattern=r"^[a-z0-9][a-z0-9-]*$")
    command: str = Field(min_length=1, max_length=40, pattern=r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")
