"""Executing one run of a background task, and recording how it ended (plan 41 §3.4).

Part of :class:`harness.async_tasks.runner.TaskRunner`: a run rebuilds its node
of the sub-agent tree from the definition the tree is pinned to
(``build_agent``), streams it into the task's Redis stream while summing its
token usage, reads its outcome from the durable checkpoint, then records the
run's end and starts the next queued run or evaluates the task.
"""
from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from core.logging import clear_context, get_logger, set_context
from core.settings import settings
from harness.abstractions.deep_agent.agent import DeepAgent
from harness.agent_registry.lookup import definition_candidates
from harness.agui.events import TOKEN_USAGE_EVENT_TYPE
from harness.async_tasks import metrics
from harness.async_tasks.current_action import CurrentAction
from harness.async_tasks.payloads import input_message, message_dict, parse_sse_frames
from harness.async_tasks.run_context import task_context
from harness.async_tasks.run_state import (
    BUILD_FAILED,
    RUN_FAILED,
    RUN_TIMED_OUT,
    ActiveRun,
    DefinitionUnavailable,
    RunOutcome,
)
from harness.async_tasks.specs import TaskNode, UnknownTaskNode, decode_path
from harness.async_tasks.store import RUN_FINAL_STATUSES, SETTLED_STATUSES, now
from harness.async_tasks.token import InheritedContext
from harness.models.credentials import bind_credentials
from utils.checkpointer import release_checkpoint_unless_paused

logger = get_logger(__name__)

#: The outcomes a parent's ``async_tasks`` state records for a finished child.
_TRACKED_SETTLED = frozenset({"success", "error", "cancelled"})


class RunUsage:
    """Sums the run's ``TOKEN_USAGE`` events into ``TaskOut.usage`` keys.

    A summary call of the task's own automatic compaction counts too: it is
    the sub-agent's spend.
    """

    def __init__(self) -> None:
        self.totals: dict[str, int] = {}
        # The model the calls actually went to, as the usage event reports it.
        # It names the task's model for its record and its cost: the built
        # model object does not reliably expose a plain name.
        self.model: str | None = None

    def _add(self, key: str, value: Any) -> None:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            self.totals[key] = self.totals.get(key, 0) + int(value)

    def observe(self, event: Mapping[str, Any]) -> None:
        if event.get("type") != "CUSTOM" or event.get("name") != TOKEN_USAGE_EVENT_TYPE:
            return
        value = event.get("value")
        if not isinstance(value, Mapping):
            return
        self._add("input_tokens", value.get("input_tokens"))
        self._add("output_tokens", value.get("output_tokens"))
        details_in = value.get("input_token_details")
        if isinstance(details_in, Mapping):
            self._add("cached_input_tokens", details_in.get("cache_read"))
        details_out = value.get("output_token_details")
        if isinstance(details_out, Mapping):
            self._add("reasoning_tokens", details_out.get("reasoning"))
        self._add("model_latency_ms", value.get("latency_ms"))
        self._add("calls", 1)
        model = value.get("model")
        if self.model is None and isinstance(model, str) and model:
            self.model = model


class TaskExecutionMixin:
    """Running and finishing runs. Part of ``TaskRunner``: uses its store, publisher, locks and run tables."""

    # -- executing a run ------------------------------------------------------
    async def _run_job(self, task: Mapping[str, Any], active: ActiveRun) -> None:
        """One run, start to finish. Never raises (but lets a shutdown through)."""
        task_id = task["task_id"]
        clear_context()
        set_context(
            user_id=task["user_id"], conversation_id=task["conversation_id"], agent_slug=task["agent_slug"],
            task_id=task_id, task_run_id=active.run_id,
        )
        try:
            outcome = await self._execute(task_id, active)
        except asyncio.CancelledError:
            if not active.cancel_requested:
                raise
            _uncancel()
            outcome = RunOutcome(status="interrupted")
        except Exception:
            logger.error("async_task_run_crashed", "A background task run failed unexpectedly",
                         task_id=task_id, run_id=active.run_id, exc_info=True)
            outcome = RunOutcome(status="error", error=RUN_FAILED)
        await self._finish(task_id, active, outcome)

    async def _execute(self, task_id: str, active: ActiveRun) -> RunOutcome:
        task = await self.store.get_task(task_id)
        if task is None:
            return RunOutcome(status="error", error=RUN_FAILED)
        # The owner's keys, bound in this run's own asyncio task before the
        # agent is built (it captures them): whatever the request that started
        # the task had bound never reaches here.
        bind_credentials(await self._provider_credentials(task))
        try:
            agent = await self.build_agent(task, active.run_id)
        except (DefinitionUnavailable, UnknownTaskNode, ValueError, TypeError) as exc:
            logger.warning("async_task_build_failed", "Could not build a background task's agent",
                           task_id=task_id, error_type=type(exc).__name__)
            return RunOutcome(status="error", error=BUILD_FAILED)
        async with self._lock(task_id):
            if active.cancel_requested:
                return RunOutcome(status="interrupted")
            # From here on a follow-up interrupts this run instead of joining it.
            active.started = True
            inputs = list(active.inputs)
            await self.store.update_run(active.run_id, {"status": "running", "started_at": now()})
            fresh = await self.store.get_task(task_id)
            model_known = bool(fresh is not None and fresh.get("model"))
            if fresh is not None and fresh["status"] != "running":
                await self._set_status(fresh, "running")
        payload = {"messages": [input_message(m) for m in inputs]}
        usage = RunUsage()
        action = CurrentAction()
        failed = False
        timeout = asyncio.timeout(settings.async_tasks.run_timeout_seconds)
        try:
            async with timeout, self._mcp_tools(task) as mcp_tools:
                agent.attach_tools(mcp_tools.tools)
                async for frame in agent.astream(payload, command=active.command):
                    for event in parse_sse_frames(frame):
                        usage.observe(event)
                        if usage.model and not model_known:
                            # Recorded before settle, so the settle's TaskOut
                            # carries it and the bridge can price the usage.
                            model_known = True
                            await self.store.update_task(task_id, {"model": usage.model})
                        if event.get("type") == "RUN_ERROR":
                            failed = True
                        await self.publisher.task_event(task_id, event)
                        if (doing := action.observe(event)) is not None:
                            await self.publisher.activity(task, doing)
        except TimeoutError:
            return RunOutcome(status="timeout", error=RUN_TIMED_OUT, usage=usage.totals)
        # ``BaseAgent.astream`` ends quietly when cancelled, so a stop and the
        # watchdog are told apart from a finished run here, not by an exception.
        if active.cancel_requested:
            _uncancel()
            return RunOutcome(status="interrupted", usage=usage.totals)
        current = asyncio.current_task()
        if current is not None and current.cancelling():
            # Cancelled by nobody here: the process is shutting down. The run
            # stays active in the table; startup recovery settles it.
            raise asyncio.CancelledError
        if timeout.expired():
            return RunOutcome(status="timeout", error=RUN_TIMED_OUT, usage=usage.totals)
        if failed:
            return RunOutcome(status="error", error=RUN_FAILED, usage=usage.totals)
        snapshot = await agent.compiled.aget_state(agent.run_config)
        waiting = bool(list(getattr(snapshot, "interrupts", None) or []))
        await release_checkpoint_unless_paused(agent, active.run_id)
        values = getattr(snapshot, "values", None) or {}
        messages = list(values.get("messages") or [])
        result = message_dict(messages[-1]) if messages and not waiting else None
        tracked = values.get("async_tasks") or {}
        seen = frozenset(
            str(child_id) for child_id, record in tracked.items()
            if isinstance(record, Mapping) and record.get("status") in _TRACKED_SETTLED
        )
        return RunOutcome(status="success", waiting=waiting, usage=usage.totals, result=result, seen_settled=seen)

    async def build_agent(self, task: Mapping[str, Any], run_id: str) -> DeepAgent:
        """The task's node, built from the definition its tree is pinned to.

        Candidates are the current definition and then (a user-authored agent)
        its kept versions; the first whose fingerprint is the task's
        ``definition_version`` is used. None matching is a refusal — a task
        never silently runs a different agent than the one that started it.
        """
        context = task_context(task, run_id)
        config = {"context": context, "run_config": {"configurable": {"thread_id": task["task_id"]}}}
        owner = context.get("agent_owner_id")
        chosen: DeepAgent | None = None
        async for definition in definition_candidates(task["agent_slug"], owner):
            candidate = definition.build(config=config)
            if isinstance(candidate, DeepAgent) and candidate.definition_fingerprint() == task["definition_version"]:
                chosen = candidate
                break
        if chosen is None:
            raise DefinitionUnavailable(task["agent_slug"])
        chosen.async_task_node = TaskNode(
            task_id=task["task_id"],
            depth=int(task["depth"]),
            path=tuple(decode_path(task["subagent_path"])),
            user_id=task["user_id"],
            conversation_id=task["conversation_id"],
            root_run_id=task["root_run_id"],
            branch_thread_id=task["branch_thread_id"],
            agent_slug=task["agent_slug"],
            definition_version=task["definition_version"],
            inherited=InheritedContext.model_validate(task.get("context") or {}),
        )
        return chosen

    async def _finish(self, task_id: str, active: ActiveRun, outcome: RunOutcome) -> None:
        """Record a run's end, then start the next queued run or evaluate the task."""
        follow_up: Callable[[], Awaitable[None]] | None = None
        async with self._lock(task_id):
            if self._active.get(task_id) is active:
                del self._active[task_id]
            metrics.record_active(len(self._active))
            run = await self.store.get_run(active.run_id)
            status = outcome.status
            fields: dict[str, Any] = {"usage": outcome.usage, "ended_at": now()}
            if run is not None and run["status"] in RUN_FINAL_STATUSES:
                status = run["status"]  # already ended by a stop or an interrupting update
            else:
                fields.update(status=status, error=outcome.error, waiting=outcome.waiting)
                if status == "success" and outcome.result is not None:
                    await self.store.update_task(task_id, {"result": outcome.result})
            await self.store.update_run(active.run_id, fields)
            task = await self.store.get_task(task_id)
            metrics.record_run_seconds(
                seconds=time.monotonic() - active.began, status=status, kind=active.kind,
                task_id=task_id, depth=int(task["depth"]) if task else 0,
            )
            if task is None:
                return
            if task["status"] == "cancelled":
                # A stop settles the task (and announces it) before the run it
                # interrupted gets here with that run's usage. Announce it again
                # so the bridge books the spend; it adds only the delta since
                # its last booking, so nothing is counted twice.
                if outcome.usage:
                    await self._publish("TASK_SETTLED", task_id)
                return
            if outcome.seen_settled is not None:
                await self._reconcile_deliveries(task_id, outcome.seen_settled)
            queued = self._queue.get(task_id)
            if queued:
                pending = queued.pop(0)
                if not queued:
                    self._queue.pop(task_id, None)
                await self._start(task, pending)
                return
            follow_up = await self._evaluate(task)
        if follow_up is not None:
            await follow_up()

    async def _reconcile_deliveries(self, task_id: str, seen: frozenset[str]) -> None:
        """Make ``parent_notified_at`` of ``task_id``'s children match what its run took in.

        A read of a settled child by the parent marks it delivered
        (``utils.async_tasks``), but a read the middleware abandoned (its pull
        timed out after ``runs.get`` answered) never reaches the model. The
        parent's own state is the truth: a child it records as finished was
        delivered; a settled child it does not record was not, and is taken
        back so ``_evaluate`` wakes the parent with it. A child the parent
        stopped itself (``cancel_reason="parent"``) needs no telling.
        """
        for child in await self.store.children(task_id):
            if child["status"] not in SETTLED_STATUSES:
                continue
            if child["task_id"] in seen:
                await self.store.mark_notified(child["task_id"])
            elif child.get("parent_notified_at") is not None and child.get("cancel_reason") != "parent":
                await self.store.clear_notified(child["task_id"])
                logger.info(
                    "async_task_delivery_taken_back", "A child's result never reached its parent; it will be woken",
                    task_id=task_id, child_task_id=child["task_id"],
                )


def _uncancel() -> None:
    """Clear the cancellation this task absorbed, so its bookkeeping can still await."""
    current = asyncio.current_task()
    if current is not None and current.cancelling():
        current.uncancel()
