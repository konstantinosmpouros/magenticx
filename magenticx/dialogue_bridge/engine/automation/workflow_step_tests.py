"""An agent tries one step of the workflow it is building, before it asks its user to approve it.

An ordinary test run (``engine.automation.workflow_runs.starts``) entered at
the step and ended after it, so the step has what it will have when it is live:
the user's providers, connectors, agents and secret header values. What it
reads from earlier steps is the agent's own example, else what this build's
earlier tests gave: the agent names both, so its user was asked about exactly
what the step is then given. The agents service asks them first when the step
would change something outside; here the run is started, waited for and read.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from core.database import WorkflowRunEventTable, WorkflowRunTable
from core.logging import get_logger
from engine.automation.workflow_builds import require_builder
from engine.automation.workflow_runs.manager import launch_or_fail, workflow_run_manager
from engine.automation.workflow_runs.starts import cancel_workflow_run, start_workflow_test_run
from engine.automation.workflow_runs.state import TERMINAL_STATUSES
from schema import WorkflowStepTestIn, WorkflowStepTestOut

logger = get_logger(__name__)

#: The longest one step is waited for.
MAX_SECONDS = 60
_NODE_OUTPUT = "workflow.node_output"
_TOO_LONG = f"The step did not finish within {MAX_SECONDS} seconds and was stopped."
_ASKS = "The step stopped to ask for an approval, which a test can't answer."


async def _first_leg(db: AsyncSession, body: WorkflowStepTestIn) -> dict[str, Any]:
    """What feeds the step: the examples, and the threads of the tests the agent names, in its order."""
    rows = await db.execute(
        select(WorkflowRunTable.id, WorkflowRunTable.thread_id).where(
            WorkflowRunTable.id.in_(body.upstream_run_ids),
            WorkflowRunTable.user_id == body.user_id,
            WorkflowRunTable.workflow_id == body.workflow_id,
            WorkflowRunTable.mode == "test",
            WorkflowRunTable.status.in_(TERMINAL_STATUSES),
        )
    )
    threads = dict(rows.tuples().all())
    named = [threads[run_id] for run_id in dict.fromkeys(body.upstream_run_ids) if run_id in threads]
    return {"samples": body.samples, "upstream_thread_ids": named}


async def _step_output(db: AsyncSession, run_id: str, step_id: str) -> dict[str, Any]:
    """What the step gave, as its last ``workflow.node_output`` says; ``{}`` when it gave nothing."""
    payloads = await db.scalars(
        select(WorkflowRunEventTable.payload)
        .where(WorkflowRunEventTable.run_id == run_id, WorkflowRunEventTable.node_id == step_id,
               WorkflowRunEventTable.type == "CUSTOM")
        .order_by(WorkflowRunEventTable.seq.desc())
    )
    for payload in payloads:
        if payload.get("name") == _NODE_OUTPUT:
            # Past the event limit only the start of it was kept, as text.
            value = payload.get("value")
            return value if isinstance(value, dict) else {"output": payload.get("preview")}
    return {}


async def _result(db: AsyncSession, run: WorkflowRunTable, step_id: str, stopped: str | None) -> WorkflowStepTestOut:
    """The ended run as the agent is told it. A step whose error the workflow goes on after still failed."""
    given = await _step_output(db, run.id, step_id)
    failure = given.get("error")
    error = stopped or (failure.get("message") if isinstance(failure, dict) else None) or run.error
    passed = error is None and run.status == "succeeded"
    return WorkflowStepTestOut(
        status="passed" if passed else "failed",
        output=given.get("output"),
        error=None if passed else error or "The test was stopped.",
        durationMs=given.get("durationMs"),
        runId=run.id,
        threadId=run.thread_id,
    )


async def run_step_test(db: AsyncSession, conversation_id: str, body: WorkflowStepTestIn) -> WorkflowStepTestOut:
    """Run one step and answer when it ends, at most :data:`MAX_SECONDS` later.

    What keeps it from running is refused as for the page's own test runs (409
    ``missing_upstream`` with the steps to give examples for, 422 ``draft_invalid``, …).
    """
    await require_builder(db, conversation_id, body)
    nodes = body.spec.get("nodes")
    if any(isinstance(node, dict) and node.get("id") == body.step_id and node.get("kind") == "approval"
           for node in (nodes if isinstance(nodes, list) else [])):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "An approval step can't be tested: it asks the user.")
    first_leg = await _first_leg(db, body)
    run = await start_workflow_test_run(
        db, body.user_id, body.workflow_id, body.inputs,
        start_at=body.step_id, stop_at=body.step_id, spec=body.spec, first_leg=first_leg,
    )
    await db.commit()  # no connection held while the step runs
    await launch_or_fail(run.id, first_leg=first_leg)
    stopped = None if await workflow_run_manager.wait(run.id, MAX_SECONDS) else _TOO_LONG
    await db.refresh(run)
    if stopped is None and run.status == "waiting":
        stopped = _ASKS
    if stopped is not None:
        await cancel_workflow_run(run)
    out = await _result(db, run, body.step_id, stopped)
    logger.info("workflow_step_tested", "An agent tested a step of the workflow it builds", run_id=run.id,
                workflow_id=body.workflow_id, status=out.status, duration_ms=out.durationMs)
    return out


__all__ = ["MAX_SECONDS", "run_step_test"]
