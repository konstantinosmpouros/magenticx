"""The TaskRunner: runs background tasks, settles them, and wakes their parents (plan 41 §3.4 to §3.8).

One ``asyncio`` task per active run, in this process. A run rebuilds its node
of the agent's sub-agent tree through the very same ``build_deep_agent`` path
a top-level run uses — the definition pinned when the root run started, the
task's own run context rebuilt from its row, its own MCP session, the shared
durable checkpointer on the thread ``task_id`` — and streams through the
AG-UI normalizer into Redis (``task:{task_id}:events``).

**Lifecycle of a task** (statuses of §14.1)::

    pending ─► running ─► success | error | cancelled         (settled)
                 │  ▲
                 │  └── update / resume / wake ── waiting, waiting_children
                 ├─► waiting           (its run paused on an approval)
                 └─► waiting_children  (its run ended; a child has not settled)

**Settle (§3.5).** A task settles when its latest run has ended, nothing is
queued, it is not waiting for an approval, and every child has settled. Its
parent is then told:

* a task parent with an active run learns it by itself (deepagents' pull
  before each model call); one that is idle is woken with a new run whose
  input is the child's notification (``notification.py``); one that is
  waiting for an approval is woken after it resumes;
* the orchestrator (depth 1) gets an outbox row (``parent_notified_at`` NULL)
  and a ``tasks:outbox`` doorbell; the bridge wakes it.

``parent_notified_at`` also records a delivery by pull: the router marks it
when the parent reads the settled task (``utils.async_tasks``).

**Concurrency.** Every transition of a task happens under that task's lock;
two locks are never held at once (a child's settle reaches its parent only
after the child's lock is released), so there is no lock-order deadlock.
One process holds a task's runs — the middleware's client is in process —
so this assumes one agents replica, as on Dennis today.

The runner is one class, :class:`TaskRunner`, assembled from one module per
phase of that lifecycle:

* ``launch``      — creating tasks and runs, reopening, launching a run's job;
* ``execution``   — executing a run, and recording how it ended;
* ``settlement``  — settling, waking parents, what a parent reads;
* ``control``     — stop (with the subtree), resume, startup recovery;

beside the state they share (``run_state``), a run's inputs (``run_context``)
and the plain-data shapes it reads and writes (``payloads``). This module keeps
the shared bookkeeping (locks, the active and queued runs, status changes) and
the process-wide runner.
"""
from __future__ import annotations

import asyncio
from collections.abc import Mapping
from typing import Any

from fastapi import HTTPException

# First, on purpose: ``execution`` loads the agent abstractions, and
# ``harness.async_tasks.specs`` (imported by the phases below) imports them
# back. Loaded the other way round, ``specs`` would be half-initialised when
# the deep agent's modules import from it.
from harness.async_tasks.execution import TaskExecutionMixin

# isort: split
from harness.async_tasks.control import TaskControlMixin
from harness.async_tasks.events import TaskStreamPublisher
from harness.async_tasks.launch import TaskLaunchMixin
from harness.async_tasks.payloads import task_out_from_row
from harness.async_tasks.run_context import (
    McpToolsFactory,
    ProviderCredentialsFactory,
    task_mcp_tools,
    task_provider_credentials,
)
from harness.async_tasks.run_state import ActiveRun, PendingRun
from harness.async_tasks.settlement import TaskSettlementMixin
from harness.async_tasks.store import SETTLED_STATUSES, AsyncTaskStore


class TaskRunner(TaskLaunchMixin, TaskExecutionMixin, TaskSettlementMixin, TaskControlMixin):
    """Runs, settles and wakes background tasks (see module doc)."""

    def __init__(
        self,
        store: AsyncTaskStore,
        publisher: TaskStreamPublisher,
        *,
        mcp_tools: McpToolsFactory = task_mcp_tools,
        provider_credentials: ProviderCredentialsFactory = task_provider_credentials,
    ) -> None:
        self.store = store
        self.publisher = publisher
        self._mcp_tools = mcp_tools
        self._provider_credentials = provider_credentials
        self._active: dict[str, ActiveRun] = {}
        self._queue: dict[str, list[PendingRun]] = {}
        self._locks: dict[str, asyncio.Lock] = {}
        self._jobs: set[asyncio.Task[Any]] = set()
        # Tasks a restart cut: recovery settles them but never wakes them.
        self._no_wake: set[str] = set()
        # Set at shutdown: no new run starts (a finishing run's follow-up
        # stays queued in the table, and startup recovery settles it).
        self._closed = False

    # -- bookkeeping -----------------------------------------------------------
    def _lock(self, task_id: str) -> asyncio.Lock:
        lock = self._locks.get(task_id)
        if lock is None:
            lock = self._locks[task_id] = asyncio.Lock()
        return lock

    def is_active(self, task_id: str) -> bool:
        """Whether the task has a run this process is executing."""
        return task_id in self._active

    async def idle(self) -> None:
        """Wait until no run is executing (tests, shutdown)."""
        while self._jobs:
            await asyncio.gather(*list(self._jobs), return_exceptions=True)

    async def shutdown(self) -> None:
        """Stop every run. Their rows stay active; startup recovery settles them."""
        self._closed = True
        for job in list(self._jobs):
            job.cancel()
        await asyncio.gather(*list(self._jobs), return_exceptions=True)
        await self.publisher.aclose()

    async def task_out(self, task: Mapping[str, Any]) -> dict[str, Any]:
        """A task row in the ``TaskOut`` wire shape (§14.1)."""
        usage = (await self.store.usage_totals([task["task_id"]])).get(task["task_id"], {})
        return task_out_from_row(task, usage)

    async def _publish(self, event: str, task_id: str) -> None:
        task = await self.store.get_task(task_id)
        if task is not None:
            await self.publisher.status(event, await self.task_out(task))

    async def _set_status(self, task: dict[str, Any], status: str, **fields: Any) -> None:
        if task["status"] == status and not fields:
            return
        await self.store.update_task(task["task_id"], {"status": status, **fields})
        task.update({"status": status, **fields})
        await self._publish("TASK_SETTLED" if status in SETTLED_STATUSES else "TASK_STATUS", task["task_id"])


# The process-wide runner, installed by the lifespan.
_runner: TaskRunner | None = None


def set_task_runner(runner: TaskRunner | None) -> None:
    global _runner
    _runner = runner


def get_task_runner() -> TaskRunner:
    """The runner, or a 503 before the lifespan has started it."""
    if _runner is None:
        raise HTTPException(status_code=503, detail="Background tasks are not available.")
    return _runner
