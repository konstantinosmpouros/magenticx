"""The background leg of a workflow run: one task per run at a time, in this process.

The reader (:mod:`engine.automation.workflow_runs.upstream`) feeds a bounded
queue; the writer here assigns each event the next ``seq``, persists the
buffer in short transactions **then** publishes it to the run's Redis
stream, and ends the leg with the run's new status.
"""
from __future__ import annotations

import asyncio
import contextlib
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import HTTPException
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

# Module object, not names: workflow_triggers starts runs through this package,
# so a ``from`` import in either direction would be circular.
import engine.automation.workflow_triggers as workflow_triggers
from core.database import SessionLocal, WorkflowRunEventTable, WorkflowRunTable
from core.logging import get_logger
from core.settings import settings
from engine.account.providers import access as provider_access

# Module object: transitions imports workflow_triggers, which imports this
# package's modules back (see transitions).
from engine.automation.workflow_runs import transitions as run_transitions

# Through the module object, so a patched leg_inputs / _read_stream is the one a leg calls.
from engine.automation.workflow_runs import upstream as run_upstream
from engine.automation.workflow_runs.events import _event_row, _is_interrupt, _wire_event
from engine.automation.workflow_runs.leg_request import _first_leg_test_fields, _run_request_body
from engine.automation.workflow_runs.state import (
    _KEPT_PAST_CAP,
    _QUEUE_SIZE,
    ACTIVE_STATUSES,
    DECISION_MARKER,
    HITL_INTERRUPT,
    TRUNCATION_MARKER,
    _now,
    workflow_event_log,
)
from engine.automation.workflow_runs.upstream import (
    _EOF,
    _upstream_failure_message,
    _UpstreamFailure,
)

logger = get_logger(__name__)


class _Superseded(Exception):
    """The row stopped being ``running`` under the leg (cancel, watchdog)."""


_CANCEL = object()


@dataclass
class _Leg:
    """What one streaming leg has seen so far."""
    run_id: str
    next_seq: int
    persisted: int
    buffer: list[dict[str, Any]] = field(default_factory=list)
    interrupted: bool = False
    finished: bool = False
    error: str | None = None
    truncated: bool = False


class WorkflowRunManager:
    """The in-process owner of each streaming leg: one task per run at a time."""

    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._queues: dict[str, asyncio.Queue[Any]] = {}

    def launch(
        self, run_id: str, resume: dict[str, Any] | None = None, first_leg: dict[str, Any] | None = None
    ) -> None:
        if self.has_live_task(run_id):
            return
        queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=_QUEUE_SIZE)
        self._queues[run_id] = queue
        task = asyncio.create_task(self._run(run_id, resume, queue, first_leg))
        self._tasks[run_id] = task

        def _forget(done: asyncio.Task[None]) -> None:
            if self._tasks.get(run_id) is done:
                self._tasks.pop(run_id, None)
                self._queues.pop(run_id, None)

        task.add_done_callback(_forget)

    def has_live_task(self, run_id: str) -> bool:
        task = self._tasks.get(run_id)
        return bool(task and not task.done())

    async def wait(self, run_id: str, seconds: float) -> bool:
        """Wait for the leg this process streams to end; ``False`` when it still runs after ``seconds``."""
        task = self._tasks.get(run_id)
        if task is None:
            return True
        done, _ = await asyncio.wait({task}, timeout=seconds)
        return bool(done)

    def request_cancel(self, run_id: str) -> bool:
        """Wake this process's leg of the run, if it has one, to stop now."""
        queue = self._queues.get(run_id)
        if queue is None or not self.has_live_task(run_id):
            return False
        # A full queue means the writer is behind; it still stops at its next
        # persist, which finds the row no longer running.
        with contextlib.suppress(asyncio.QueueFull):
            queue.put_nowait(_CANCEL)
        return True

    async def _run(
        self, run_id: str, resume: dict[str, Any] | None, queue: asyncio.Queue[Any],
        first_leg: dict[str, Any] | None,
    ) -> None:
        reader: asyncio.Task[None] | None = None
        try:
            async with SessionLocal() as db:
                run = await db.get(WorkflowRunTable, run_id)
                if run is None:
                    return
                if resume is None:
                    claimed = await db.execute(
                        update(WorkflowRunTable)
                        .where(WorkflowRunTable.id == run_id, WorkflowRunTable.status == "queued")
                        .values(status="running", updated_at=_now())
                    )
                    if not claimed.rowcount:
                        return
                    await db.commit()
                    await db.refresh(run)
                elif run.status != "running":
                    return
                leg = _Leg(run_id=run_id, next_seq=run.event_count + 1, persisted=run.event_count)
                body = _run_request_body(run, resume)
                if run.mode == "test" and resume is None:
                    source = (
                        await db.get(WorkflowRunTable, run.forked_from_run_id)
                        if run.forked_from_run_id else None
                    )
                    if run.forked_from_run_id and source is None:
                        await run_transitions._transition(run_id, expected=("running",), new_status="failed",
                                          error="The run this test continues from no longer exists.")
                        return
                    body.update(first_leg if first_leg is not None else await _first_leg_test_fields(db, run, source))
                if resume is None and run.trigger_kind == "workflow" and run.triggered_by_run_id:
                    trigger_source = await workflow_triggers.trigger_source(db, run.triggered_by_run_id)
                    if trigger_source is not None:
                        body["trigger_source"] = trigger_source
                user_id = run.user_id
                decision_workflow = await self._interrupt_block(db, run_id) if resume else None

            if resume is not None:
                # A fresh stream for the new leg (the paused one was set to expire).
                try:
                    await workflow_event_log.discard(run_id)
                except Exception:
                    logger.warning("workflow_run_stream_reset_failed", "Could not reset a run's live stream",
                                   run_id=run_id, exc_info=True)
            await run_transitions._announce(run)
            if resume is not None:
                self._buffer(leg, {
                    "type": "CUSTOM",
                    "name": DECISION_MARKER,
                    "value": {k: v for k, v in resume.items() if v is not None},
                    "timestamp": int(time.time() * 1000),
                    **({"workflow": decision_workflow} if decision_workflow else {}),
                })

            try:
                leg_setup = await run_upstream.leg_inputs(
                    user_id, body["workflow_id"], body["version_no"], run_id, snapshot_id=body.get("snapshot_id")
                )
            except provider_access.ProviderAccessError as exc:
                await run_transitions._transition(run_id, expected=("running",), new_status="failed", error=exc.message)
                return
            except HTTPException:
                await run_transitions._transition(run_id, expected=("running",), new_status="failed",
                                  error="The workflow's models could not be checked. Try again.")
                return
            if leg_setup.agent_steps:
                body["agent_steps"] = leg_setup.agent_steps
            reader = asyncio.create_task(run_upstream._read_stream(body, user_id, queue, leg_setup.headers))
            outcome = await self._consume(leg, queue)
            if outcome == "cancelled":
                return
            await self._flush(leg)
            if leg.error is not None:
                await run_transitions._transition(run_id, expected=("running",), new_status="failed", error=leg.error)
            elif leg.interrupted:
                await run_transitions._transition(run_id, expected=("running",), new_status="waiting")
            elif leg.finished:
                await run_transitions._transition(run_id, expected=("running",), new_status="succeeded")
            else:
                await run_transitions._transition(run_id, expected=("running",), new_status="failed",
                                  error="The workflow stream ended unexpectedly.")
        except _Superseded:
            logger.info("workflow_run_superseded", "Workflow run leg stopped: the run is no longer running",
                        run_id=run_id)
        except asyncio.CancelledError:
            await run_transitions._transition(run_id, expected=ACTIVE_STATUSES, new_status="failed",
                              error="The run was interrupted.")
        except Exception:
            logger.error("workflow_run_failed", "Workflow run leg failed", run_id=run_id, exc_info=True)
            try:
                await run_transitions._transition(run_id, expected=ACTIVE_STATUSES, new_status="failed",
                                  error="The workflow run failed unexpectedly.")
            except Exception:
                logger.error("workflow_run_fail_mark_failed", "Could not mark a workflow run failed",
                             run_id=run_id, exc_info=True)
        finally:
            if reader is not None and not reader.done():
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)

    @staticmethod
    async def _interrupt_block(db: AsyncSession, run_id: str) -> dict[str, Any] | None:
        """The ``workflow`` block of the approval being answered, so the
        decision marker lands on the same node in the timeline."""
        recent = (
            await db.execute(
                select(WorkflowRunEventTable.payload)
                .where(WorkflowRunEventTable.run_id == run_id, WorkflowRunEventTable.type == "CUSTOM")
                .order_by(WorkflowRunEventTable.seq.desc())
                .limit(20)
            )
        ).scalars()
        for payload in recent:
            if isinstance(payload, dict) and payload.get("name") == HITL_INTERRUPT:
                block = payload.get("workflow")
                return block if isinstance(block, dict) else None
        return None

    async def _consume(self, leg: _Leg, queue: asyncio.Queue[Any]) -> str:
        """Drain the reader's queue into persisted batches until the leg ends.

        Returns ``"ended"`` (stream over, RUN_ERROR seen or upstream failure
        recorded on ``leg``) or ``"cancelled"``.
        """
        cfg = settings.workflows
        loop = asyncio.get_running_loop()
        deadline = loop.time() + cfg.stream_max_seconds
        flush_at: float | None = None
        while True:
            now = loop.time()
            if now >= deadline:
                leg.error = "The workflow ran past its time limit."
                return "ended"
            if leg.buffer and flush_at is not None and now >= flush_at:
                await self._flush(leg)
                flush_at = None
            wait = deadline - now if flush_at is None else max(0.0, min(flush_at, deadline) - now)
            try:
                item = await asyncio.wait_for(queue.get(), timeout=wait)
            except TimeoutError:
                continue
            if item is _CANCEL:
                # The cancel wrote the status already; buffered events go unsaved.
                return "cancelled"
            if item is _EOF:
                return "ended"
            if isinstance(item, _UpstreamFailure):
                leg.error = _upstream_failure_message(item.exc)
                return "ended"
            self._buffer(leg, item)
            if item.get("type") == "RUN_ERROR":
                message = item.get("message")
                leg.error = (str(message)[:1000] if message else None) or "The workflow failed."
                return "ended"
            if len(leg.buffer) >= cfg.persist_batch_size:
                await self._flush(leg)
                flush_at = None
            elif flush_at is None:
                flush_at = loop.time() + cfg.persist_interval_ms / 1000

    def _buffer(self, leg: _Leg, event: dict[str, Any]) -> None:
        """Fold one event into the leg's state and queue it for persistence,
        honouring the per-run event cap."""
        event_type = event.get("type")
        if event_type == "RUN_FINISHED":
            leg.finished = True
        elif _is_interrupt(event):
            leg.interrupted = True
        cap = settings.workflows.max_events_per_run
        if leg.persisted + len(leg.buffer) >= cap and event_type not in _KEPT_PAST_CAP and not _is_interrupt(event):
            if not leg.truncated:
                leg.truncated = True
                marker = {"type": "CUSTOM", "name": TRUNCATION_MARKER,
                          "value": {"maxEvents": cap}, "timestamp": int(time.time() * 1000)}
                leg.buffer.append(_event_row(leg.run_id, leg.next_seq, marker))
                leg.next_seq += 1
            return
        leg.buffer.append(_event_row(leg.run_id, leg.next_seq, event))
        leg.next_seq += 1

    async def _flush(self, leg: _Leg) -> None:
        """Persist the buffer in one transaction — only while the row is still
        ``running`` — then publish it to live viewers."""
        if not leg.buffer:
            return
        rows, leg.buffer = leg.buffer, []
        async with SessionLocal() as db:
            still_running = await db.execute(
                update(WorkflowRunTable)
                .where(WorkflowRunTable.id == leg.run_id, WorkflowRunTable.status == "running")
                .values(event_count=leg.persisted + len(rows), updated_at=_now())
            )
            if not still_running.rowcount:
                await db.rollback()
                raise _Superseded()
            await db.execute(insert(WorkflowRunEventTable), rows)
            await db.commit()
        leg.persisted += len(rows)
        try:
            await workflow_event_log.append(leg.run_id, {"type": "events", "events": [_wire_event(r) for r in rows]})
        except Exception:
            # Viewers catch up from the database on their next connect.
            logger.warning("workflow_run_publish_failed", "Could not publish workflow run events",
                           run_id=leg.run_id, exc_info=True)

workflow_run_manager = WorkflowRunManager()


async def launch_or_fail(
    run_id: str, resume: dict[str, Any] | None = None, *, first_leg: dict[str, Any] | None = None
) -> None:
    """Launch a leg; if even that fails, the run must not sit live forever.

    ``first_leg``: what feeds a test run, when its caller chose it (``start_workflow_test_run``).
    """
    try:
        workflow_run_manager.launch(run_id, resume, first_leg)
    except Exception:
        logger.error("workflow_run_launch_failed", "Could not launch a workflow run", run_id=run_id, exc_info=True)
        await run_transitions._transition(run_id, expected=ACTIVE_STATUSES, new_status="failed",
                          error="The run could not be started.")
        raise

