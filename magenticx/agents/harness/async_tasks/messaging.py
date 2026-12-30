"""Messages between a task and the agent that started it, while the work runs (plan 56).

Part of :class:`harness.async_tasks.runner.TaskRunner`. Nobody waits: a message
is stored and its sender goes on. It is then delivered the way a settled
child's result is:

* a reader with a run in flight takes it before its next model call
  (``harness.async_tasks.talk``) — nothing is interrupted;
* an idle task is woken with a run whose input is the message;
* the orchestrator is woken by the bridge, through ``tasks:outbox``;
* a task that had finished goes on, on its own thread, with the message as its
  new instruction (``launch.create_run``).

A task that needs its parent's reply and has nothing else to do is
``waiting_parent``: it holds no slot and survives a restart, and the reply
starts it again. A parent that has gone idle without replying, with nothing
left that could wake it, releases its children with ``NO_REPLY``.

Only a task and its direct parent can write to each other, checked against the
signed launch claims on every call. A message is information, never an
approval: the gates inside the task still ask the user.
"""
from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Any

from core.logging import get_logger
from harness.agui.events import TASK_MESSAGE_EVENT_TYPE
from harness.async_tasks.activity import BadSearch, SessionQuery, read_messages, render_session, actions_of
from harness.async_tasks.mail import NO_REPLY, mail_data, mail_message
from harness.async_tasks.mail_store import Direction
from harness.async_tasks.notification import notification_payload
from harness.async_tasks.run_state import PendingRun, TaskRefused
from harness.async_tasks.specs import decode_path, graph_id_for
from harness.async_tasks.store import SETTLED_STATUSES
from harness.async_tasks.token import LaunchClaims, same_parent

logger = get_logger(__name__)

#: Messages one task may be sent, and may send its parent, in its life: two
#: agents must not be able to keep each other busy.
MAX_MESSAGES = 20
MAX_MESSAGE_CHARS = 4_000

_NOT_FOUND = "You have no such sub-agent. Use the task_id `start_async_task` returned; `list_async_tasks` shows yours."


def _bounded(text: str) -> str:
    text = text.strip()
    if not text:
        raise TaskRefused(400, "The message is empty.")
    if len(text) > MAX_MESSAGE_CHARS:
        raise TaskRefused(400, f"The message is too long: at most {MAX_MESSAGE_CHARS} characters.")
    return text


class TaskMessagingMixin:
    """Writing, reading and delivering. Part of ``TaskRunner``: uses its store, publisher, locks and run tables."""

    # -- what the tools do -----------------------------------------------------
    async def check_subagent(self, claims: LaunchClaims, task_id: str, query: SessionQuery) -> str:
        """What one of the caller's own sub-agents has done so far."""
        task = await self._own_child(claims, task_id)
        actions = actions_of(await read_messages(task_id))
        try:
            return await asyncio.to_thread(
                render_session, actions, name=task["name"], status=task["status"], query=query)
        except BadSearch as exc:
            raise TaskRefused(400, str(exc)) from exc

    async def message_child(
        self, claims: LaunchClaims, task_id: str, text: str, *, may_continue: bool
    ) -> dict[str, Any] | None:
        """The caller writes to its sub-agent. Returns the run it started when the
        sub-agent had finished, ``None`` when it reads the message in its work.

        ``may_continue``: the caller knows the sub-agent has finished. Without
        it a finished one is refused, since its result is about to arrive.
        """
        text = _bounded(text)
        await self._own_child(claims, task_id)
        async with self._lock(task_id):
            task = await self.store.get_task(task_id)
            if task is None:
                raise TaskRefused(404, _NOT_FOUND)
            if task["status"] == "waiting":
                raise TaskRefused(409, (
                    "This sub-agent is waiting for the user's approval and reads nothing until they answer. Tell the "
                    "user it is waiting for them."
                ))
            finished = task["status"] in SETTLED_STATUSES
            if not finished:
                await self._store_mail(task_id, "down", text)
                await self.store.mark_replied(task_id)
        if not finished:
            await self._poke(task_id)
            return None
        if not may_continue:
            raise TaskRefused(409, "Not sent: it has just finished, and its result reaches you next. Read that first.")
        if task["definition_version"] != claims.definition_version:
            raise TaskRefused(409, "You were changed since this sub-agent worked, so it cannot go on. Start a new one.")
        return await self.create_run(
            task,
            assistant_id=graph_id_for(task["agent_slug"], task["definition_version"], decode_path(task["subagent_path"])),
            messages=[{"role": "user", "content": text}],
            strategy="enqueue",
        )

    async def message_parent(self, claims: LaunchClaims, text: str, *, needs_reply: bool) -> None:
        """The calling task writes to the agent that started it."""
        text = _bounded(text)
        task_id = claims.caller_task_id
        if task_id is None:
            raise TaskRefused(400, "Nobody started you: talk to the user.")
        async with self._lock(task_id):
            task = await self.store.get_task(task_id)
            if task is None or task["status"] in SETTLED_STATUSES:
                raise TaskRefused(409, "This task has ended.")
            message_id = await self._store_mail(task_id, "up", text, needs_reply=needs_reply)
        if task["parent_task_id"] is not None:
            await self._poke(task["parent_task_id"])
            return
        mail = await self.store.get_mail(message_id)
        if mail is not None:
            await self.publisher.outbox(self.mail_outbox_item(task, mail))

    async def _own_child(self, claims: LaunchClaims, task_id: str) -> dict[str, Any]:
        task = await self.store.get_task(task_id)
        if task is None or not same_parent(claims, task):
            raise TaskRefused(404, _NOT_FOUND)
        return task

    async def _store_mail(self, task_id: str, direction: Direction, text: str, *, needs_reply: bool = False) -> str:
        """Store a message under the limit (the caller holds the task's lock)."""
        if await self.store.count_mail(task_id, direction) >= MAX_MESSAGES:
            raise TaskRefused(429, f"The limit of {MAX_MESSAGES} messages is reached. Go on without another one.")
        message_id = f"m_{uuid.uuid4().hex[:16]}"
        await self.store.insert_mail(
            message_id=message_id, task_id=task_id, direction=direction, text=text, needs_reply=needs_reply
        )
        logger.info("async_task_message_sent", "A message between a task and its parent was stored",
                    task_id=task_id, direction=direction, needs_reply=needs_reply)
        return message_id

    # -- delivery ---------------------------------------------------------------
    async def inbox(self, claims: LaunchClaims) -> list[dict[str, Any]]:
        """Everything the calling run has not read yet, oldest first."""
        if claims.caller_task_id is not None:
            return await self.store.mail_for_task(claims.caller_task_id)
        return await self.store.mail_for_orchestrator(
            user_id=claims.user_id, conversation_id=claims.conversation_id,
            branch_thread_id=claims.branch_thread_id, agent_slug=claims.agent_slug,
        )

    async def mark_read(self, mail: Sequence[Mapping[str, Any]]) -> None:
        """The messages are in their reader's conversation."""
        for item in mail:
            await self.store.mark_mail_read(item["message_id"])

    def mail_outbox_item(self, task: Mapping[str, Any], mail: Mapping[str, Any]) -> dict[str, Any]:
        """The ``OutboxItem`` that wakes the orchestrator with a message."""
        return {
            "kind": "message",
            "message_id": mail["message_id"],
            "task_id": task["task_id"],
            "user_id": task["user_id"],
            "conversation_id": task["conversation_id"],
            "branch_thread_id": task["branch_thread_id"],
            "root_run_id": task["root_run_id"],
            "agent_slug": task["agent_slug"],
            "interactive": bool(task.get("interactive", True)),
            "notification": notification_payload(mail_message(mail)),
        }

    async def _poke(self, task_id: str) -> None:
        """Let an idle task look at what waits for it. Called with no lock held.

        A task with a run in flight reads by itself; one paused on an approval
        reads after it resumes.
        """
        follow_up: Callable[[], Awaitable[None]] | None = None
        async with self._lock(task_id):
            task = await self.store.get_task(task_id)
            if task is None or task["status"] in (*SETTLED_STATUSES, "waiting", "pending"):
                return
            follow_up = await self._evaluate(task)
        if follow_up is not None:
            await follow_up()

    async def _start_mail_run(self, task: dict[str, Any], mail: Sequence[Mapping[str, Any]]) -> None:
        """Wake an idle task with what waits for it (the caller holds its lock)."""
        pending = PendingRun(run_id=str(uuid.uuid4()), kind="message", inputs=[mail_message(item) for item in mail])
        await self.store.insert_run({
            "run_id": pending.run_id, "task_id": task["task_id"], "kind": "message",
            "multitask_strategy": None, "status": "pending",
        })
        await self.mark_read(mail)
        for item in mail:
            # The run's own input is not an event of it, so its timeline is told here.
            await self.publisher.task_event(task["task_id"], {
                "type": "CUSTOM", "name": TASK_MESSAGE_EVENT_TYPE, "value": mail_data(item),
                "timestamp": int(time.time() * 1000),
            })
        logger.info("async_task_woken_by_message", "Woke a task with a message",
                    task_id=task["task_id"], messages=len(mail))
        await self._start(task, pending)

    # -- a parent that will not reply --------------------------------------------
    async def _release(self, task_ids: Sequence[str]) -> None:
        """Tell each task that no reply comes, and let it go on (no lock held)."""
        for task_id in task_ids:
            async with self._lock(task_id):
                if not await self.store.open_questions(task_id):
                    continue
                await self.store.insert_mail(
                    message_id=f"m_{uuid.uuid4().hex[:16]}", task_id=task_id, direction="down", text=NO_REPLY
                )
                await self.store.mark_replied(task_id, unread_too=True)
            await self._poke(task_id)

    async def release_unanswered(self, claims: LaunchClaims) -> None:
        """A run with no user behind it ends: what its sub-agents asked and it read
        but did not reply to will never be answered, so they go on without it."""
        asked = []
        for task in await self.store.list_tasks(claims.user_id, claims.conversation_id, 500):
            if task["status"] not in SETTLED_STATUSES and same_parent(claims, task):
                if any(q["read_at"] is not None for q in await self.store.open_questions(task["task_id"])):
                    asked.append(task["task_id"])
        await self._release(asked)


__all__ = ["MAX_MESSAGES", "MAX_MESSAGE_CHARS", "TaskMessagingMixin"]
