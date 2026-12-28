"""Starting background tasks and their runs (plan 41 §3.4).

Part of :class:`harness.async_tasks.runner.TaskRunner`: a new task under the
caps (``threads.create``), a new run of one — its start or a follow-up, with
the interrupt / enqueue / reject strategies and the pending guard
(``runs.create``) — reopening a settled task, and launching a run's job.
"""
from __future__ import annotations

import asyncio
import contextvars
import time
import uuid
from collections.abc import Mapping, Sequence
from typing import Any

from core.logging import get_logger
from core.settings import settings
from harness.abstractions.agent_spec import MAX_SUBAGENT_DEPTH
from harness.agui.events import TASK_INPUT_EVENT_TYPE
from harness.async_tasks import metrics
from harness.async_tasks.payloads import message_text
from harness.async_tasks.run_state import ActiveRun, PendingRun, TaskRefused
from harness.async_tasks.specs import decode_path, encode_path, graph_id_for
from harness.async_tasks.store import SETTLED_STATUSES, now
from harness.async_tasks.token import LaunchClaims

logger = get_logger(__name__)

#: The description kept on a task's row (TaskOut.description), at most.
_DESCRIPTION_CHARS = 2000


class TaskLaunchMixin:
    """Creating tasks and runs. Part of ``TaskRunner``: uses its store, publisher, locks and run tables."""

    # -- creating tasks and runs ---------------------------------------------
    async def create_task(self, claims: LaunchClaims, subagent_name: str) -> dict[str, Any]:
        """A new task (``threads.create``), a child of the caller in ``claims``.

        Refused when the tree would be too deep, the caller is no longer
        running, or a cap is reached — all fail closed.
        """
        depth = claims.caller_depth + 1
        if depth > MAX_SUBAGENT_DEPTH:
            raise TaskRefused(400, f"Sub-agents may nest at most {MAX_SUBAGENT_DEPTH} levels.")
        if claims.caller_task_id is not None:
            caller = await self.store.get_task(claims.caller_task_id)
            if (
                caller is None
                or caller["user_id"] != claims.user_id
                or caller["conversation_id"] != claims.conversation_id
                or caller["status"] in SETTLED_STATUSES
            ):
                raise TaskRefused(409, "The calling task is not running.")
        caps = settings.async_tasks
        if await self.store.count_active_for_user(claims.user_id) >= caps.max_active_per_user:
            raise TaskRefused(429, "Too many background tasks are running; wait for one to finish.")
        siblings = await self.store.count_active_children(
            parent_task_id=claims.caller_task_id,
            conversation_id=claims.conversation_id,
            branch_thread_id=claims.branch_thread_id,
        )
        if siblings >= caps.max_children_per_task:
            raise TaskRefused(429, "Too many sub-agent tasks are open here; wait for one to finish.")
        task = {
            "task_id": str(uuid.uuid4()),
            "user_id": claims.user_id,
            "conversation_id": claims.conversation_id,
            "root_run_id": claims.root_run_id,
            "branch_thread_id": claims.branch_thread_id,
            "parent_task_id": claims.caller_task_id,
            "depth": depth,
            "agent_slug": claims.agent_slug,
            "definition_version": claims.definition_version,
            "subagent_path": encode_path([*claims.caller_path, subagent_name]),
            "interactive": claims.context.interactive,
            "context": claims.context.model_dump(mode="json"),
            "status": "pending",
            "name": subagent_name,
        }
        await self.store.insert_task(task)
        logger.info("async_task_created", "Background task created", task_id=task["task_id"], depth=depth,
                    agent_slug=claims.agent_slug)
        await self._publish("TASK_STARTED", task["task_id"])
        stored = await self.store.get_task(task["task_id"])
        if stored is None:
            raise TaskRefused(500, "The task could not be stored.")
        return stored

    async def create_run(
        self,
        task: Mapping[str, Any],
        *,
        assistant_id: str,
        messages: Sequence[Mapping[str, Any]],
        strategy: str,
    ) -> dict[str, Any]:
        """A new run of ``task`` (``runs.create``): its start, or a follow-up.

        * The first run starts the task.
        * While a run is active: ``interrupt`` (the default, D2) stops it and
          runs the follow-up next, on the same thread; ``enqueue`` queues it;
          ``reject`` refuses. **Pending guard:** a first run that has not
          started yet is not cancelled — the follow-up joins its input, so the
          original task text is never lost (§3.4).
        * A task waiting (for children or an approval) runs the follow-up now.
        * A settled task is **reopened**: running again, ``settled_at`` and
          ``parent_notified_at`` cleared, same thread (§3.4, §3.8).
        """
        task_id = task["task_id"]
        expected = graph_id_for(task["agent_slug"], task["definition_version"], decode_path(task["subagent_path"]))
        if assistant_id != expected:
            raise TaskRefused(400, "assistant_id does not name this task's sub-agent.")
        inputs = [{"role": "user", "content": m["content"]} for m in messages]
        async with self._lock(task_id):
            fresh = await self.store.get_task(task_id)
            if fresh is None:
                raise TaskRefused(404, "Not found.")
            active = self._active.get(task_id)
            if fresh["status"] == "waiting":
                # Paused on the user's approval: a follow-up would drop that
                # request (deepagents does) without the user deciding it.
                raise TaskRefused(
                    409,
                    "This task is waiting for the user's approval and continues when they answer it. "
                    "Do not write to it; tell the user it is waiting for them.",
                )
            if active is not None and not active.started and strategy != "reject":
                active.inputs.extend(inputs)
                if active.kind != "start":
                    await self._announce_input(task_id, inputs)
                run = await self.store.get_run(active.run_id)
                logger.info("async_task_update_folded", "Follow-up joined a run that had not started",
                            task_id=task_id, run_id=active.run_id)
                if run is None:
                    raise TaskRefused(500, "The run could not be read.")
                return run
            runs_so_far = await self.store.count_runs(task_id)
            if runs_so_far >= settings.async_tasks.max_runs_per_task:
                raise TaskRefused(429, "This task has had too many runs; start a new task instead.")
            if active is not None and strategy == "reject":
                raise TaskRefused(409, "The task is busy.")
            kind = "start" if runs_so_far == 0 else "update"
            if kind == "update":
                await self._announce_input(task_id, inputs)
                # The new instruction stands for the reply to anything it asked.
                await self.store.mark_replied(task_id, unread_too=True)
            if kind == "start" and not fresh.get("description"):
                description = "\n".join(message_text(m) for m in inputs).strip()[:_DESCRIPTION_CHARS]
                await self.store.update_task(task_id, {"description": description or None})
            pending = PendingRun(run_id=str(uuid.uuid4()), kind=kind, inputs=inputs)
            await self.store.insert_run({
                "run_id": pending.run_id, "task_id": task_id, "kind": kind,
                "multitask_strategy": strategy, "status": "pending",
            })
            if active is not None and strategy == "enqueue":
                self._queue.setdefault(task_id, []).append(pending)
            elif active is not None:
                # Interrupt: drop whatever was queued, stop the active run; the
                # follow-up starts as soon as that run has wound down.
                for dropped in self._queue.pop(task_id, []):
                    await self.store.update_run(dropped.run_id, {"status": "interrupted", "ended_at": now()})
                self._queue[task_id] = [pending]
                await self._stop_active(active)
            else:
                if fresh["status"] in SETTLED_STATUSES:
                    await self._reopen(fresh)
                await self._start(fresh, pending)
            run = await self.store.get_run(pending.run_id)
        if run is None:
            raise TaskRefused(500, "The run could not be read.")
        return run

    async def _announce_input(self, task_id: str, inputs: Sequence[Mapping[str, Any]]) -> None:
        """Put a follow-up's instruction in the task's own stream (TASK_INPUT), so
        its drill-down shows what the parent asked, where the new run begins.
        The first run's input is the task's description, shown already."""
        text = "\n\n".join(t for t in (message_text(m).strip() for m in inputs) if t)
        if text:
            await self.publisher.task_event(task_id, {
                "type": "CUSTOM", "name": TASK_INPUT_EVENT_TYPE,
                "value": {"text": text}, "timestamp": int(time.time() * 1000),
            })

    async def _reopen(self, task: dict[str, Any]) -> None:
        """A settled task runs again (§3.4): its settle and notification are cleared."""
        await self.store.update_task(task["task_id"], {
            "status": "running", "reopened_at": now(), "settled_at": None, "parent_notified_at": None,
            "result_preview": None, "error": None, "cancel_reason": None,
        })
        task.update(status="running", settled_at=None, parent_notified_at=None)
        await self.publisher.persist_events(task["task_id"])
        # Announced like any status change: the bridge clears the settle it
        # mirrored (and the "handled" mark a Stop left), so the card shows the
        # task running again and its next settle wakes the orchestrator.
        await self._publish("TASK_STATUS", task["task_id"])
        logger.info("async_task_reopened", "A settled background task was reopened", task_id=task["task_id"])

    async def _stop_active(self, active: ActiveRun) -> None:
        """Mark the active run interrupted and cancel its job (no await: the job
        winds down on its own and needs this task's lock to finish)."""
        await self.store.update_run(active.run_id, {"status": "interrupted", "ended_at": now()})
        active.cancel_requested = True
        if active.job is not None:
            active.job.cancel()

    async def _start(self, task: dict[str, Any], pending: PendingRun) -> None:
        """Launch a run's job (the caller holds the task's lock)."""
        task_id = task["task_id"]
        if self._closed:
            return
        active = ActiveRun(run_id=pending.run_id, kind=pending.kind, inputs=list(pending.inputs), command=pending.command)
        self._active[task_id] = active
        # A fresh context: the run outlives the request that started it, and its
        # logs must carry the task, not that request's id.
        job = asyncio.create_task(
            self._run_job(task, active), name=f"async-task-{task_id}", context=contextvars.Context()
        )
        active.job = job
        self._jobs.add(job)
        job.add_done_callback(self._jobs.discard)
        metrics.record_active(len(self._active))
        if task["status"] != "running" and task["status"] != "pending":
            await self._set_status(task, "running")
