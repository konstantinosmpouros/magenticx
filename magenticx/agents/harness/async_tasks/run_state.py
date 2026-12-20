"""The state of a background task's runs, as the runner keeps it (plan 41).

The errors the runner raises, how a run ended (:class:`RunOutcome`), the run
waiting behind the active one (:class:`PendingRun`) and the run a task is
executing (:class:`ActiveRun`), plus the short error texts a failed run
reports — shown to the parent's model, so free of internals.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from typing import Any

from langgraph.types import Command

#: The error text a run reports for each way it can fail. Short and free of
#: internals: deepagents shows it to the parent's model.
RUN_FAILED = "The subagent failed."
RUN_TIMED_OUT = "The subagent ran too long and was stopped."
RUN_RESTARTED = "interrupted by restart"
BUILD_FAILED = "The subagent could not be started."


class TaskRefused(Exception):
    """A request the runner will not carry out; becomes an HTTP error.

    The middleware turns any failed call into a tool result the model reads
    ("Failed to launch async subagent ..."), so a refused start or update is a
    tool error, never a hang.
    """

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class DefinitionUnavailable(Exception):
    """The agent definition a task tree is pinned to can no longer be built."""


@dataclass
class RunOutcome:
    """How one run ended, as the run itself saw it."""
    status: str
    error: str | None = None
    waiting: bool = False
    usage: dict[str, int] = field(default_factory=dict)
    # The run's final message (a successful run that did not pause), kept on
    # the task as its result.
    result: dict[str, Any] | None = None
    # The children whose outcome the run's own state records (its middleware
    # took the result in); ``None`` when the run did not end cleanly.
    seen_settled: frozenset[str] | None = None


@dataclass
class PendingRun:
    """A run waiting to start (queued behind the active one)."""
    run_id: str
    kind: str
    inputs: list[dict[str, Any]]
    command: Command | None = None


@dataclass
class ActiveRun:
    """The run a task is executing (or about to)."""
    run_id: str
    kind: str
    inputs: list[dict[str, Any]]
    command: Command | None = None
    started: bool = False
    cancel_requested: bool = False
    job: asyncio.Task[Any] | None = None
    began: float = field(default_factory=time.monotonic)
