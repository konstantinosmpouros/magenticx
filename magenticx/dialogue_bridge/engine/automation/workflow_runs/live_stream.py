"""The event stream of one run, for the UI: its history from the database, then the live tail.

Gap-free by construction: the Redis position is taken before the database is
read, and a leg persists every event before publishing it.
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

from core.database import SessionLocal, WorkflowRunTable
from core.logging import get_logger
from core.settings import settings
from engine.automation.workflow_runs.queries import _events_after
from engine.automation.workflow_runs.state import (
    _REPLAY_PAGE,
    ACTIVE_STATUSES,
    TAIL_END_STATUSES,
    _status_frame,
    workflow_event_log,
)
from engine.automation.workflow_runs.upstream import _EOF
from schema import (
    WorkflowRunEventOut,
)

logger = get_logger(__name__)


def _sse(frame: dict[str, Any], event_id: int | None = None) -> bytes:
    head = f"id: {event_id}\n" if event_id is not None else ""
    return f"{head}data: {json.dumps(frame, ensure_ascii=False, separators=(',', ':'))}\n\n".encode()


async def _current_run(run_id: str) -> WorkflowRunTable | None:
    async with SessionLocal() as db:
        return await db.get(WorkflowRunTable, run_id)


async def _replay(run_id: str, after_seq: int) -> AsyncIterator[tuple[int, bytes]]:
    """Persisted events after ``after_seq``, a short session per page."""
    while True:
        async with SessionLocal() as db:
            page = await _events_after(db, run_id, after_seq, _REPLAY_PAGE)
            frames = [(e.seq, WorkflowRunEventOut.model_validate(e).model_dump(mode="json")) for e in page]
        for seq, wire in frames:
            yield seq, _sse({"type": "event", "event": wire}, seq)
            after_seq = seq
        if len(frames) < _REPLAY_PAGE:
            return


async def stream_run_events(run_id: str, after_seq: int) -> AsyncIterator[bytes]:
    """SSE for one run: the run's status, its events after ``after_seq`` from the
    database, then — while a leg is streaming — the live tail from Redis, until
    the run ends or pauses. Each event frame carries ``id: <seq>``, so a
    reconnecting ``EventSource`` resumes exactly where it left off.

    Gap-free by construction: the Redis position is taken *before* the database
    is read, and a leg persists every event before publishing it, so an event
    is either in the replay or after the anchor (duplicates are dropped by seq).
    The router has checked ownership.
    """
    try:
        anchor = await workflow_event_log.last_entry_id(run_id)
    except Exception:
        anchor = None
        logger.warning("workflow_run_tail_unavailable", "Live tail unavailable; replaying history only",
                       run_id=run_id, exc_info=True)
        redis_ok = False
    else:
        redis_ok = True

    run = await _current_run(run_id)
    if run is None:
        return
    first_status = run.status
    yield _sse(_status_frame(run))
    last_seq = after_seq
    async for seq, frame in _replay(run_id, last_seq):
        last_seq = seq
        yield frame

    run = await _current_run(run_id)
    if run is None:
        return
    tailed = run.status in ACTIVE_STATUSES and redis_ok
    if tailed:
        async for seq, frame in _tail(run_id, anchor, last_seq):
            if seq is not None:
                last_seq = seq
            yield frame
        # Catch up on anything the tail missed (Redis trimmed or unreachable).
        async for seq, frame in _replay(run_id, last_seq):
            last_seq = seq
            yield frame
        run = await _current_run(run_id)
        if run is None:
            return
    if tailed or run.status != first_status:
        yield _sse(_status_frame(run))


async def _tail(run_id: str, anchor: str | None, last_seq: int) -> AsyncIterator[tuple[int | None, bytes]]:
    """The live part: Redis frames after ``anchor``, deduplicated by seq, with
    a keep-alive comment while idle. Ends when a status frame closes the leg,
    or when the database says the run is no longer streaming."""
    async def leg_closed() -> bool:
        run = await _current_run(run_id)
        return run is None or run.status not in ACTIVE_STATUSES

    frames: asyncio.Queue[Any] = asyncio.Queue()

    async def pump() -> None:
        try:
            async for _entry_id, frame in workflow_event_log.read_since(
                run_id, anchor or "0", terminal_statuses=set(TAIL_END_STATUSES), on_idle=leg_closed
            ):
                await frames.put(frame)
        except Exception:
            logger.warning("workflow_run_tail_failed", "Live tail of a workflow run failed",
                           run_id=run_id, exc_info=True)
        finally:
            await frames.put(_EOF)

    task = asyncio.create_task(pump())
    try:
        heartbeat = settings.workflows.stream_heartbeat_seconds
        while True:
            try:
                frame = await asyncio.wait_for(frames.get(), timeout=heartbeat)
            except TimeoutError:
                yield None, b": keep-alive\n\n"
                continue
            if frame is _EOF or not isinstance(frame, dict):
                return
            if frame.get("type") == "events":
                for event in frame.get("events") or []:
                    seq = event.get("seq") if isinstance(event, dict) else None
                    if isinstance(seq, int) and seq > last_seq:
                        last_seq = seq
                        yield seq, _sse({"type": "event", "event": event}, seq)
            elif frame.get("type") == "status":
                run = frame.get("run") or {}
                if run.get("status") in TAIL_END_STATUSES:
                    # The closing status comes from the database after catch-up.
                    return
                yield None, _sse(frame)
    finally:
        if not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

