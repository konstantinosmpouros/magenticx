"""Stopping, resuming and recovering background tasks (plan 41 §3.8, §3.9).

Part of :class:`harness.async_tasks.runner.TaskRunner`: a stop cancels a task
and its whole subtree (and, from the user, wakes nobody — D8); an approval
answer resumes a waiting task with ``Command(resume=...)``; startup recovery
turns the runs a restart cut into errors and settles their tasks without
waking them.
"""
from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from fastapi import HTTPException

from core.logging import get_logger
from core.settings import settings
from harness.async_tasks.run_state import (
    RUN_RESTARTED,
    DefinitionUnavailable,
    PendingRun,
    TaskRefused,
)
from harness.async_tasks.specs import UnknownTaskNode
from harness.async_tasks.store import SETTLED_STATUSES, now
from harness.models.errors import ProviderKeyMissing
from schema import AgentResumeRequest
from schema.inference import ResumeItem
from utils.hitl_resume import build_resume_command

logger = get_logger(__name__)


class TaskControlMixin:
    """Cancel, resume and startup recovery. Part of ``TaskRunner``: uses its store, publisher, locks and run tables."""

    # -- cancel, resume, recovery ---------------------------------------------
    async def cancel(self, task_id: str, reason: str) -> int:
        """Stop a task and its whole subtree (§3.9). Returns how many were stopped.

        ``reason``: ``parent`` (its parent's ``cancel_async_task``; the parent
        knows), ``user`` (the Stop button; D8: the orchestrator is not woken,
        the outbox item says ``cancelled_by_user``), ``scope`` (conversation
        delete, account purge; nobody is told).
        """
        cancelled = 0
        for tid in await self.store.subtree_ids(task_id):
            async with self._lock(tid):
                task = await self.store.get_task(tid)
                if task is None or task["status"] in SETTLED_STATUSES:
                    continue
                for dropped in self._queue.pop(tid, []):
                    await self.store.update_run(dropped.run_id, {"status": "interrupted", "ended_at": now()})
                active = self._active.get(tid)
                if active is not None:
                    await self._stop_active(active)
                fields: dict[str, Any] = {"settled_at": now(), "cancel_reason": reason if tid == task_id else "cascade"}
                if tid != task_id or reason != "user":
                    fields["parent_notified_at"] = now()
                await self._set_status(task, "cancelled", **fields)
                await self.publisher.expire_events(tid)
                cancelled += 1
        logger.info("async_task_cancelled", "Background task stopped with its subtree", task_id=task_id,
                    reason=reason, cancelled=cancelled)
        if reason == "user" and cancelled:
            stopped = await self.store.get_task(task_id)
            if stopped is not None and stopped.get("parent_task_id"):
                await self._user_stopped_child(stopped["parent_task_id"], task_id)
            else:
                await self._notify_parent(task_id)
        return cancelled

    async def _user_stopped_child(self, parent_id: str, child_id: str) -> None:
        """The user stopped a nested task: D8 at every depth, nobody is woken.

        Woken with the stop, the parent would carry on and could start the
        task again (and then wake the orchestrator). Instead the stop counts
        as delivered, and a parent with nothing else working and no run of
        its own settles with what it has — which, as any finished task, tells
        its own parent.
        """
        await self.store.mark_notified(child_id)
        follow_up: Callable[[], Awaitable[None]] | None = None
        async with self._lock(parent_id):
            parent = await self.store.get_task(parent_id)
            if parent is None or parent["status"] in SETTLED_STATUSES or parent_id in self._active:
                return  # a running parent reads the stop on its next step
            if parent["status"] != "waiting_children":
                return
            follow_up = await self._evaluate(parent)
        if follow_up is not None:
            await follow_up()

    async def resume(self, task: Mapping[str, Any], decisions: Mapping[str, Mapping[str, Any]]) -> dict[str, Any]:
        """Answer a waiting task's approval (§3.8): a ``resume`` run with ``Command(resume=...)``.

        The answers are checked against the checkpoint's pending interrupts
        (a stale one is a 409, as for a top-level run) with the same helper
        the ``/agents/{slug}/resume`` route uses.
        """
        task_id = task["task_id"]
        async with self._lock(task_id):
            fresh = await self.store.get_task(task_id)
            if fresh is None:
                raise TaskRefused(404, "Not found.")
            if fresh["status"] != "waiting" or task_id in self._active:
                raise TaskRefused(409, "The task is not waiting for an approval.")
            if await self.store.count_runs(task_id) >= settings.async_tasks.max_runs_per_task:
                raise TaskRefused(429, "This task has had too many runs.")
            try:
                pending_interrupts = await self.pending_interrupts(fresh)
            except (DefinitionUnavailable, UnknownTaskNode, ProviderKeyMissing) as exc:
                raise TaskRefused(409, "The task can no longer be resumed.") from exc
            if not pending_interrupts:
                raise TaskRefused(409, "The task is not waiting for an approval.")
            items = [ResumeItem(interrupt_id=key, **dict(value)) for key, value in decisions.items()]
            first = items[0]
            request = AgentResumeRequest(
                config={}, thread_id=task_id, decision=first.decision, reason=first.reason,
                value=first.value, interrupt_id=first.interrupt_id, resumes=items,
            )
            try:
                command = build_resume_command(request, pending_interrupts, logger)
            except HTTPException as exc:
                raise TaskRefused(exc.status_code, "The approval does not match what the task is waiting for.") from exc
            pending = PendingRun(run_id=str(uuid.uuid4()), kind="resume", inputs=[], command=command)
            await self.store.insert_run({
                "run_id": pending.run_id, "task_id": task_id, "kind": "resume",
                "multitask_strategy": None, "status": "pending",
            })
            await self._start(fresh, pending)
            updated = await self.store.get_task(task_id)
        return updated or dict(task)

    async def recover(self) -> None:
        """Startup (§3.8): runs a restart cut become errors, and their tasks settle.

        No run survives a restart in this process, so every pending or running
        run is an ``error("interrupted by restart")``. Their tasks are then
        evaluated deepest first: they settle as error and notify their parent
        — but are never woken (the parent decides whether to continue, with
        ``message_agent``). A ``waiting`` task stays waiting: its pause is
        in the durable checkpoint. So does one waiting for its parent's reply
        (``waiting_parent``), unless the reply is already there.
        """
        cut = await self.store.fail_unfinished_runs(RUN_RESTARTED)
        self._no_wake = set(cut)
        try:
            for task_id in await self.store.unsettled_task_ids():
                follow_up: Callable[[], Awaitable[None]] | None = None
                async with self._lock(task_id):
                    task = await self.store.get_task(task_id)
                    if task is None or task["status"] in (*SETTLED_STATUSES, "waiting"):
                        continue
                    follow_up = await self._evaluate(task)
                if follow_up is not None:
                    await follow_up()
        finally:
            self._no_wake = set()
        if cut:
            logger.info("async_tasks_recovered", "Settled background tasks a restart interrupted", count=len(cut))
