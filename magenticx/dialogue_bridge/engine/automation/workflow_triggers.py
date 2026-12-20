"""Workflow triggers (plan 50 R9): a workflow started when another one finishes.

A workflow whose start node is ``trigger.workflow`` waits for another workflow
**of the same owner** (``workflow_id`` in the node's config) and runs when one
of that workflow's live runs ends ``succeeded``, ``failed`` or ``either``
(``on``). Like a schedule, the node in the **live** spec is the source of
truth and the bridge keeps the materialisation it acts on — one
``workflow_triggers`` row per dependent workflow:

* **Publish** first checks the draft's trigger (:func:`publish_issues`): the
  source must be another workflow of the owner, the new edge must not close a
  cycle (A → B → A, any length, over the owner's enabled triggers), and a
  source may have at most ``WORKFLOW_TRIGGER_MAX_DEPENDENTS`` enabled
  dependents. Any of these is a 422 ``publish_invalid`` with the node's path,
  before anything is published. After the publish
  :func:`sync_workflow_trigger` upserts the row from the live spec (or deletes
  it); a failed sync is logged and healed at the next Publish or fire.
* **Fire**: a live run's terminal transition to ``succeeded`` / ``failed``
  calls :func:`schedule_dependents` (test runs and cancelled runs never fire).
  In the background, :func:`fire_dependents` reads the source's enabled
  dependents matching the outcome, re-reads each dependent's live spec (a
  deleted workflow drops its row; a changed trigger re-syncs it instead of
  firing) and starts an ordinary run, ``trigger_kind = 'workflow'`` with
  ``triggered_by_run_id`` = the source run. The unique index on
  ``(workflow_id, triggered_by_run_id)`` makes it once per source run: a
  repeated or racing fire gets a 409 and is skipped, as is one that finds the
  dependent already running or the owner at their cap.
* **Chain guard** (defense in depth behind Publish's cycle check — two
  racing publishes could still close one): a fire walks its source's
  ``triggered_by_run_id`` ancestry and refuses when the dependent is already
  in it, or the chain reaches ``WORKFLOW_TRIGGER_MAX_CHAIN``.

The dependent's first leg gets the source run as ``trigger_source``
(:func:`trigger_source`: ids, status, and its output when at most 64 KiB);
the trigger node outputs it. Fires are best-effort and at most once: a bridge
that stops between a source finishing and the fire loses that fire.
"""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException, status
from pydantic import ValidationError
from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

# Module object, not names: workflow_runs calls into this module when a run
# ends, so a ``from`` import in either direction would be circular.
from engine.automation.workflow_runs import manager as workflow_run_mgr
from engine.automation.workflow_runs import starts as workflow_run_starts
from core.database import SessionLocal, WorkflowRunEventTable, WorkflowRunTable, WorkflowTriggerTable
from core.logging import get_logger
from core.settings import settings
from engine.automation.workflows import get_workflow
from schema import WORKFLOW_TRIGGER_KIND, WorkflowAfterTrigger, WorkflowOut

logger = get_logger(__name__)

#: The terminal statuses of a live run that fire its dependents.
FIRING_STATUSES = ("succeeded", "failed")
#: The largest source output handed to a dependent (the engine's own bound).
MAX_SOURCE_OUTPUT_BYTES = 64 * 1024

#: Fire tasks in flight, held so the event loop does not drop them.
_PENDING: set[asyncio.Task[None]] = set()


# ---------------------------------------------------------------------------
# Reading the trigger out of a spec
# ---------------------------------------------------------------------------
@dataclass(frozen=True)
class DesiredTrigger:
    """What a spec's ``trigger.workflow`` node asks for."""

    index: int
    node_id: str
    source_workflow_id: str
    on: str
    enabled: bool

    def same_as(self, row: WorkflowTriggerTable) -> bool:
        """Whether the row already says this."""
        return (row.node_id, row.source_workflow_id, row.on, row.enabled) == (
            self.node_id, self.source_workflow_id, self.on, self.enabled
        )


def desired_trigger(spec: dict[str, Any] | None) -> DesiredTrigger | None:
    """The spec's ``trigger.workflow`` node, or ``None``.

    Fail-closed: a config that does not parse triggers nothing and is logged.
    """
    nodes = spec.get("nodes") if isinstance(spec, dict) else None
    for index, node in enumerate(nodes if isinstance(nodes, list) else []):
        if not isinstance(node, dict) or node.get("kind") != WORKFLOW_TRIGGER_KIND:
            continue
        node_id = node.get("id")
        try:
            config = WorkflowAfterTrigger.model_validate(node.get("config") or {})
        except ValidationError:
            logger.warning("workflow_trigger_unreadable", "A trigger.workflow config could not be read",
                           node_id=str(node_id)[:64])
            return None
        if not isinstance(node_id, str) or not node_id:
            return None
        return DesiredTrigger(index=index, node_id=node_id, source_workflow_id=config.workflow_id,
                              on=config.on, enabled=config.enabled)
    return None


# ---------------------------------------------------------------------------
# Publish: the checks, then the sync
# ---------------------------------------------------------------------------
async def _edges(db: AsyncSession, user_id: str) -> dict[str, str]:
    """The owner's enabled triggers: dependent workflow → its source."""
    rows = await db.execute(
        select(WorkflowTriggerTable.workflow_id, WorkflowTriggerTable.source_workflow_id).where(
            WorkflowTriggerTable.user_id == user_id, WorkflowTriggerTable.enabled.is_(True)
        )
    )
    return {dependent: source for dependent, source in rows.all()}


def closes_cycle(edges: dict[str, str], workflow_id: str, source_workflow_id: str) -> bool:
    """Whether adding ``workflow_id`` → after ``source_workflow_id`` makes a loop.

    Each workflow has at most one source, so the sources form chains: follow
    the source's chain upwards and see whether it reaches ``workflow_id``.
    """
    seen: set[str] = set()
    current: str | None = source_workflow_id
    while current is not None and current not in seen:
        if current == workflow_id:
            return True
        seen.add(current)
        current = edges.get(current)
    return False


def _issue(desired: DesiredTrigger, message: str) -> dict[str, Any]:
    return {"nodeId": desired.node_id, "path": f"nodes[{desired.index}].config.workflow_id",
            "message": message, "severity": "error"}


async def publish_issues(db: AsyncSession, user_id: str, workflow_id: str,
                         draft: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Publish's checks of the draft's ``trigger.workflow`` (see the module doc).

    A disabled trigger is not checked: it never fires and is no edge.
    """
    desired = desired_trigger(draft)
    if desired is None or not desired.enabled:
        return []
    source = desired.source_workflow_id
    if source == workflow_id:
        return [_issue(desired, "A workflow can't start after itself.")]
    try:
        await get_workflow(user_id, source)
    except HTTPException as exc:
        if exc.status_code != status.HTTP_404_NOT_FOUND:
            raise
        return [_issue(desired, "That workflow doesn't exist. Pick one of your workflows.")]
    edges = await _edges(db, user_id)
    edges.pop(workflow_id, None)  # this workflow's old edge is being replaced
    if closes_cycle(edges, workflow_id, source):
        logger.info("workflow_trigger_cycle_refused", "Publish refused a workflow trigger loop",
                    workflow_id=workflow_id)
        return [_issue(desired, "This would start a loop: that workflow already runs after this one.")]
    dependents = sum(1 for src in edges.values() if src == source)
    cap = settings.workflows.trigger_max_dependents
    if dependents >= cap:
        logger.info("workflow_trigger_fanout_refused", "Publish refused a workflow trigger past the fan-out cap",
                    workflow_id=workflow_id, dependents=dependents)
        return [_issue(desired, f"That workflow already starts {cap} others, the most it can.")]
    return []


def publish_invalid(errors: list[dict[str, Any]]) -> HTTPException:
    """The 422 ``publish_invalid`` refusal, shaped like the agents service's."""
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail={"code": "publish_invalid", "message": "Fix these problems before publishing.", "errors": errors},
    )


async def _apply(db: AsyncSession, user_id: str, workflow_id: str, desired: DesiredTrigger | None) -> None:
    """Make the row match ``desired`` (no commit). ``None`` deletes it."""
    row = await db.get(WorkflowTriggerTable, workflow_id)
    if row is not None and row.user_id != user_id:
        logger.error("workflow_trigger_owner_mismatch", "A workflow trigger belongs to another user",
                     workflow_id=workflow_id)
        return
    if desired is None:
        if row is not None:
            await db.delete(row)
        return
    if row is None:
        db.add(WorkflowTriggerTable(
            workflow_id=workflow_id, user_id=user_id, node_id=desired.node_id,
            source_workflow_id=desired.source_workflow_id, on=desired.on, enabled=desired.enabled,
        ))
        return
    row.node_id = desired.node_id
    row.source_workflow_id = desired.source_workflow_id
    row.on = desired.on
    row.enabled = desired.enabled


async def sync_workflow_trigger(db: AsyncSession, user_id: str, workflow: WorkflowOut) -> None:
    """Materialise a just-published workflow's trigger from its live spec.

    The publish upstream is the commit point: a database failure here is
    logged, never a failed publish, and healed at the next Publish or fire.
    """
    try:
        await _apply(db, user_id, workflow.id, desired_trigger(workflow.spec))
        await db.commit()
    except SQLAlchemyError:
        await db.rollback()
        logger.error("workflow_trigger_sync_failed", "Could not sync a workflow trigger",
                     workflow_id=workflow.id, exc_info=True)


async def delete_workflow_trigger(db: AsyncSession, user_id: str, workflow_id: str) -> None:
    """Drop a deleted workflow's trigger row (its dependents' rows stay: they
    simply never fire again, and Publish refuses the gone source)."""
    await db.execute(
        delete(WorkflowTriggerTable).where(
            WorkflowTriggerTable.workflow_id == workflow_id, WorkflowTriggerTable.user_id == user_id
        )
    )
    await db.commit()


# ---------------------------------------------------------------------------
# Fire
# ---------------------------------------------------------------------------
def schedule_dependents(run_id: str) -> None:
    """Fire the dependents of a just-finished live run in the background."""
    try:
        task = asyncio.get_running_loop().create_task(fire_dependents(run_id))
    except RuntimeError:
        logger.warning("workflow_trigger_not_scheduled", "No event loop to fire workflow triggers", run_id=run_id)
        return
    _PENDING.add(task)
    task.add_done_callback(_PENDING.discard)


async def _chain(db: AsyncSession, source: WorkflowRunTable) -> list[str] | None:
    """The workflows of the source run's trigger ancestry (itself first), or
    ``None`` when it reaches ``WORKFLOW_TRIGGER_MAX_CHAIN``."""
    limit = settings.workflows.trigger_max_chain
    chain = [source.workflow_id]
    parent = source.triggered_by_run_id
    while parent is not None:
        if len(chain) >= limit:
            return None
        row = (await db.execute(
            select(WorkflowRunTable.workflow_id, WorkflowRunTable.triggered_by_run_id).where(
                WorkflowRunTable.id == parent, WorkflowRunTable.user_id == source.user_id
            )
        )).first()
        if row is None:
            break  # pruned: the chain is as long as can be known
        chain.append(row.workflow_id)
        parent = row.triggered_by_run_id
    return chain


async def fire_dependents(run_id: str) -> int:
    """Start the workflows waiting on run ``run_id``; returns how many started.

    Never raises: a dependent that cannot start is logged and the others still
    fire.
    """
    try:
        async with SessionLocal() as db:
            source = await db.get(WorkflowRunTable, run_id)
            if source is None or source.mode != "live" or source.status not in FIRING_STATUSES:
                return 0
            rows = list((await db.execute(
                select(WorkflowTriggerTable.workflow_id)
                .where(
                    WorkflowTriggerTable.user_id == source.user_id,
                    WorkflowTriggerTable.source_workflow_id == source.workflow_id,
                    WorkflowTriggerTable.enabled.is_(True),
                    WorkflowTriggerTable.on.in_((source.status, "either")),
                )
                .order_by(WorkflowTriggerTable.workflow_id)
                .limit(settings.workflows.trigger_max_dependents)
            )).scalars())
            if not rows:
                return 0
            chain = await _chain(db, source)
            user_id, source_workflow_id, outcome = source.user_id, source.workflow_id, source.status
    except SQLAlchemyError:
        logger.error("workflow_trigger_lookup_failed", "Could not read a finished run's dependents",
                     run_id=run_id, exc_info=True)
        return 0
    if chain is None:
        logger.warning("workflow_trigger_chain_too_long", "Refused workflow triggers: the chain is too long",
                       run_id=run_id)
        return 0
    started = 0
    for dependent in rows:
        if dependent in chain:
            logger.warning("workflow_trigger_loop_refused", "Refused a workflow trigger that would loop",
                           run_id=run_id, workflow_id=dependent)
            continue
        try:
            started += await _fire_one(user_id, dependent, source_workflow_id, run_id, outcome)
        except Exception:
            logger.error("workflow_trigger_fire_failed", "A workflow trigger fire failed",
                         run_id=run_id, workflow_id=dependent, exc_info=True)
    return started


async def _fire_one(
    user_id: str, workflow_id: str, source_workflow_id: str, source_run_id: str, outcome: str
) -> int:
    """Re-read one dependent upstream, then start its run (1) or not (0)."""
    try:
        workflow = await get_workflow(user_id, workflow_id)
    except HTTPException as exc:
        if exc.status_code == status.HTTP_404_NOT_FOUND:
            async with SessionLocal() as db:
                await delete_workflow_trigger(db, user_id, workflow_id)
            logger.info("workflow_trigger_orphaned", "Dropped the trigger of a workflow that is gone",
                        workflow_id=workflow_id)
            return 0
        raise
    desired = desired_trigger(workflow.spec)
    async with SessionLocal() as db:
        row = await db.get(WorkflowTriggerTable, workflow_id)
        if row is None or row.user_id != user_id:
            return 0
        if desired is None or not desired.same_as(row):
            await _apply(db, user_id, workflow_id, desired)
            await db.commit()
            logger.info("workflow_trigger_resynced", "A workflow trigger was re-synced from its spec at fire time",
                        workflow_id=workflow_id)
            if (desired is None or not desired.enabled or desired.source_workflow_id != source_workflow_id
                    or desired.on not in (outcome, "either")):
                return 0
        try:
            run = await workflow_run_starts.start_workflow_run(
                db, user_id, workflow_id, {}, trigger_kind="workflow", workflow=workflow,
                triggered_by_run_id=source_run_id,
            )
        except HTTPException as exc:
            await db.rollback()
            logger.info("workflow_trigger_not_started", "A workflow trigger fire did not start a run",
                        workflow_id=workflow_id, run_id=source_run_id, status_code=exc.status_code)
            return 0
    logger.info("workflow_trigger_fired", "Workflow started by another workflow", workflow_id=workflow_id,
                run_id=run.id, source_run_id=source_run_id)
    await workflow_run_mgr.launch_or_fail(run.id)
    return 1


async def trigger_source(db: AsyncSession, source_run_id: str) -> dict[str, Any] | None:
    """The engine's ``trigger_source`` for a run started by ``source_run_id``.

    ``None`` when the source run is gone (pruned) or did not end in a firing
    status. The output is its ``RUN_FINISHED`` result's, dropped past 64 KiB.
    """
    source = await db.get(WorkflowRunTable, source_run_id)
    if source is None or source.status not in FIRING_STATUSES:
        return None
    output: Any = None
    if source.status == "succeeded":
        payload = (await db.execute(
            select(WorkflowRunEventTable.payload)
            .where(WorkflowRunEventTable.run_id == source_run_id, WorkflowRunEventTable.type == "RUN_FINISHED")
            .order_by(WorkflowRunEventTable.seq.desc())
            .limit(1)
        )).scalar_one_or_none()
        result = payload.get("result") if isinstance(payload, dict) else None
        output = result.get("output") if isinstance(result, dict) else None
        if len(json.dumps(output, default=str).encode("utf-8")) > MAX_SOURCE_OUTPUT_BYTES:
            output = None
    return {"workflow_id": source.workflow_id, "run_id": source.id, "status": source.status, "output": output}


__all__ = [
    "FIRING_STATUSES",
    "DesiredTrigger",
    "closes_cycle",
    "delete_workflow_trigger",
    "desired_trigger",
    "fire_dependents",
    "publish_invalid",
    "publish_issues",
    "schedule_dependents",
    "sync_workflow_trigger",
    "trigger_source",
]
