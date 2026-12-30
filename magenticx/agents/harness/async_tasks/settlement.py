"""Settling background tasks and waking their parents (plan 41 §3.5).

Part of :class:`harness.async_tasks.runner.TaskRunner`. A task settles when its
latest run has ended, nothing is queued, it is not waiting for an approval or
for its parent's reply (``messaging``) and every child has settled; its parent
is then told — a running task pulls the result itself, an idle one is woken
with a run whose input is the child's notification, the orchestrator gets an
outbox row. Also what a parent or the
bridge reads of a task: its notification, its outbox item, its pending
approvals.
"""
from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from core.logging import get_logger
from core.settings import settings
from harness.async_tasks.notification import (
    build_notification,
    final_content,
    notification_payload,
    report_of,
    text_preview,
)
from harness.async_tasks.payloads import jsonable, result_messages
from harness.async_tasks.run_state import RUN_FAILED, DefinitionUnavailable, PendingRun
from harness.async_tasks.specs import UnknownTaskNode
from harness.async_tasks.store import SETTLED_STATUSES, now
from harness.models.credentials import credentials_bound
from harness.models.errors import ProviderKeyMissing

logger = get_logger(__name__)

#: A task's status as its latest run ended.
_SETTLED_FROM_RUN = {"success": "success", "error": "error", "timeout": "error", "interrupted": "cancelled"}


class TaskSettlementMixin:
    """Settling, waking and what the parent reads. Part of ``TaskRunner``: uses its store, publisher, locks and run tables."""

    # -- settling and waking ---------------------------------------------------
    async def _evaluate(self, task: dict[str, Any]) -> Callable[[], Awaitable[None]] | None:
        """Decide what a task with no run in flight is now (§3.5). Caller holds its lock.

        Returns the parent notification to run once the lock is released.
        """
        task_id = task["task_id"]
        if task["status"] in SETTLED_STATUSES or task_id in self._active:
            return None
        latest = next(iter(await self.store.list_runs(task_id, limit=1)), None)
        if latest is not None and latest["status"] == "success" and latest.get("waiting"):
            await self._set_status(task, "waiting")
            return None
        finished = latest is not None and latest["status"] == "success"
        children = await self.store.children(task_id)
        working = [c for c in children if c["status"] not in SETTLED_STATUSES]
        if (finished or working) and task_id not in self._no_wake:
            mail = await self.store.mail_for_task(task_id)
            if mail:
                await self._start_mail_run(task, mail)
                return None
        undelivered = [
            c for c in children if c["status"] in SETTLED_STATUSES and c.get("parent_notified_at") is None
        ]
        if undelivered and task_id not in self._no_wake:
            # A child settled while this task was busy and its result was not
            # pulled in time: wake this task with it now (§3.5).
            await self._wake(task, undelivered[0])
            return None
        asked = await self.store.open_questions(task_id)
        if working:
            await self._set_status(task, "waiting_children")
            if asked or any(c["status"] != "waiting_parent" for c in working):
                return None
            # Every child waits for this task's reply, and nothing else will
            # wake it: they go on without one.
            return lambda: self._release([c["task_id"] for c in working])
        if finished and asked:
            await self._set_status(task, "waiting_parent")
            parent_id = task["parent_task_id"]
            # An idle parent that already read the message has to decide now.
            return (lambda: self._poke(parent_id)) if parent_id is not None else None
        if latest is None:
            settled, error = "error", RUN_FAILED
        else:
            settled = _SETTLED_FROM_RUN.get(str(latest["status"]), "error")
            error = (latest.get("error") or RUN_FAILED) if settled == "error" else None
        preview = None
        if settled == "success":
            preview = text_preview(final_content(result_messages(task)), settings.async_tasks.result_preview_chars)
        await self._set_status(task, settled, settled_at=now(), result_preview=preview, error=error)
        await self.publisher.expire_events(task_id)
        logger.info("async_task_settled", "Background task settled", task_id=task_id, status=settled,
                    depth=task["depth"])
        return lambda: self._notify_parent(task_id)

    async def _wake(self, task: dict[str, Any], child: Mapping[str, Any]) -> None:
        """Start a run on ``task`` whose input is ``child``'s notification (caller holds the lock)."""
        message = await self.notification_for(child)
        await self.store.mark_notified(child["task_id"])
        pending = PendingRun(run_id=str(uuid.uuid4()), kind="wake", inputs=[message])
        await self.store.insert_run({
            "run_id": pending.run_id, "task_id": task["task_id"], "kind": "wake",
            "multitask_strategy": None, "status": "pending",
        })
        logger.info("async_task_woken", "Woke a task with its child's result", task_id=task["task_id"],
                    child_task_id=child["task_id"])
        await self._start(task, pending)

    async def _notify_parent(self, task_id: str) -> None:
        """Tell a settled task's parent (§3.5). Runs with no lock held."""
        task = await self.store.get_task(task_id)
        if task is None or task.get("parent_notified_at") is not None or task["status"] not in SETTLED_STATUSES:
            return
        if task["parent_task_id"] is None:
            await self.publisher.outbox(await self.outbox_item(task))
            return
        await self._child_settled(task["parent_task_id"], task_id)

    async def _child_settled(self, parent_id: str, child_id: str) -> None:
        """A child of ``parent_id`` settled: wake the parent if nothing else will tell it."""
        follow_up: Callable[[], Awaitable[None]] | None = None
        async with self._lock(parent_id):
            parent = await self.store.get_task(parent_id)
            child = await self.store.get_task(child_id)
            if parent is None or child is None or child.get("parent_notified_at") is not None:
                return
            if parent["status"] in SETTLED_STATUSES:
                # A stopped parent has no one to report to.
                await self.store.mark_notified(child_id)
                return
            if parent_id in self._active or parent_id in self._no_wake:
                return  # its run pulls the result (or a restart cut it: recovery decides)
            if parent["status"] in ("waiting", "pending"):
                return  # woken after it resumes (_evaluate at its run's end)
            follow_up = await self._evaluate(parent)
        if follow_up is not None:
            await follow_up()

    # -- what the parent reads -------------------------------------------------
    async def notification_for(self, task: Mapping[str, Any]) -> dict[str, Any]:
        """The notification message for a settled task (``notification.py``)."""
        latest = next(iter(await self.store.list_runs(task["task_id"], limit=1)), None)
        status = task["status"] if task["status"] in SETTLED_STATUSES else "error"
        result = final_content(result_messages(task)) if status == "success" else None
        return build_notification(
            task_id=task["task_id"],
            agent_name=task["name"],
            status=status,
            run_id=latest["run_id"] if latest else None,
            result=result,
        )

    async def outbox_item(self, task: Mapping[str, Any]) -> dict[str, Any]:
        """The ``OutboxItem`` (§14.2) for a settled depth-1 task."""
        notification = notification_payload(await self.notification_for(task))
        return {
            "task_id": task["task_id"],
            "user_id": task["user_id"],
            "conversation_id": task["conversation_id"],
            "branch_thread_id": task["branch_thread_id"],
            "root_run_id": task["root_run_id"],
            "agent_slug": task["agent_slug"],
            "interactive": bool(task.get("interactive", True)),
            "status": task["status"],
            "report": report_of(notification["content"]),
            "notification": notification,
        }

    async def pending_interrupts(self, task: Mapping[str, Any]) -> list[Any]:
        """What a waiting task is paused on, read from its durable checkpoint.

        Reading it builds the agent, and building it needs its models' keys:
        the owner's, as for a run. The request that asks (an approval, a
        look at the task) carries none.
        """
        with credentials_bound(await self._provider_credentials(task)):
            agent = await self.build_agent(task, f"probe-{uuid.uuid4()}")
            await agent.ensure_built()
            snapshot = await agent.compiled.aget_state(agent.run_config)
        return list(snapshot.interrupts or [])

    async def interrupts_view(self, task: Mapping[str, Any]) -> dict[str, list[dict[str, Any]]]:
        """``Thread.interrupts`` of a waiting task: ``{task_id: [{id, value}]}``."""
        try:
            pending = await self.pending_interrupts(task)
        except (DefinitionUnavailable, UnknownTaskNode, ProviderKeyMissing, ValueError) as exc:
            logger.warning("async_task_interrupts_unreadable", "Could not read a waiting task's interrupts",
                           task_id=task["task_id"], error_type=type(exc).__name__)
            return {}
        items = [{"id": str(getattr(i, "id", "")), "value": jsonable(getattr(i, "value", None))} for i in pending]
        return {task["task_id"]: items} if items else {}
