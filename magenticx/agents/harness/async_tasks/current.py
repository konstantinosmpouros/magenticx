"""The process-wide ``TaskRunner``, installed by the lifespan.

Apart from the runner's own module on purpose: that one loads the agent
abstractions, and a deep agent's build needs the handle (``talk``), so it must
be importable without them.
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import HTTPException

if TYPE_CHECKING:
    from harness.async_tasks.runner import TaskRunner

_runner: TaskRunner | None = None


def set_task_runner(runner: TaskRunner | None) -> None:
    global _runner
    _runner = runner


def get_task_runner() -> TaskRunner:
    """The runner, or a 503 before the lifespan has started it."""
    if _runner is None:
        raise HTTPException(status_code=503, detail="Background tasks are not available.")
    return _runner


__all__ = ["get_task_runner", "set_task_runner"]
