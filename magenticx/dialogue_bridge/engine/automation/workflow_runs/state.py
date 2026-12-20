"""A workflow run's statuses, the markers the bridge writes, and the run's live event log.

The shared vocabulary of the workflow-run modules: which statuses hold the
live slot, which a leg streams in, which end a live tail, and the Redis log
(``workflow:run``) live viewers read.
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from core.database import WorkflowRunTable
from engine.inference.event_log import RedisEventLog
from schema import (
    WorkflowRunOut,
)

#: Statuses that hold the workflow's one live slot.
LIVE_STATUSES = ("queued", "running", "waiting")
#: Statuses with a leg streaming (or about to): what the per-user cap counts.
ACTIVE_STATUSES = ("queued", "running")
TERMINAL_STATUSES = ("succeeded", "failed", "cancelled")
#: A live event stream closes on these: the run ended, or paused for approval.
TAIL_END_STATUSES = frozenset({"waiting", *TERMINAL_STATUSES})

#: The engine's approval pause — the same custom event chat runs use.
HITL_INTERRUPT = "HITL_INTERRUPT"
#: Bridge-written events (never from the engine), so the timeline shows them.
TRUNCATION_MARKER = "bridge.events_truncated"
DECISION_MARKER = "bridge.approval_decision"
#: Still persisted after the per-run event cap: what decides the run's outcome.
_KEPT_PAST_CAP = frozenset({"RUN_STARTED", "RUN_FINISHED", "RUN_ERROR"})

#: Longest id lifted from an event's ``workflow`` block into an indexed column.
_MAX_ID_CHARS = 200
#: Upper bound on the reader → writer queue: a fast stream waits for the DB.
_QUEUE_SIZE = 1000
#: Events read per DB page when replaying a run's history.
_REPLAY_PAGE = 500
#: Most events one run-detail response carries; the rest come by ``after_seq``.
DETAIL_EVENT_PAGE = 5000

workflow_event_log = RedisEventLog(key_prefix="workflow:run")


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


def run_out(run: WorkflowRunTable) -> WorkflowRunOut:
    return WorkflowRunOut.model_validate(run)


def _status_frame(run: WorkflowRunTable) -> dict[str, Any]:
    """The live frame for a status change; ``run.status`` is what the Redis
    tail (``RedisEventLog.read_since``) checks to know a leg has closed."""
    return {"type": "status", "run": run_out(run).model_dump(mode="json")}

