"""Publishing a workflow's draft, for the page's Publish and for an agent in a chat alike.

Both make the same checks and the same changes (:func:`publish_draft`): the
draft is read at the revision the person saw, its models are checked against
their active providers (plan 47), its agent steps against the agents they may
use, its ``trigger.workflow`` against their other workflows (no loop, at most
``WORKFLOW_TRIGGER_MAX_DEPENDENTS`` per source; plan 50 R9) and its secret
header references against the secrets store (plan 50 §9). The agents service
then publishes it only if it is still at that revision, and the schedule and
the workflow trigger are re-synced from the live spec: the only place either
changes.

A legacy literal secret header value is moved to the store wherever a draft
passes here, so no value is ever answered or published.
"""
from __future__ import annotations

from typing import Any

from fastapi import HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from core.logging import get_logger
from engine.account.user_secrets import UserSecretsError
from engine.agents import model_availability
from engine.automation import workflow_header_secrets as header_secrets
from engine.automation.workflow_agents import agent_issues, resolve_agent_steps
from engine.automation.workflow_schedules import sync_workflow_schedule
from engine.automation.workflow_triggers import publish_invalid, publish_issues, sync_workflow_trigger
from engine.automation.workflows import get_workflow, publish_workflow, save_workflow_draft, stale_draft_detail
from schema import WorkflowOut

logger = get_logger(__name__)


async def store_literals(db: AsyncSession, user_id: str, workflow_id: str, spec: Any) -> tuple[Any, list[Any]]:
    """Move a spec's literal secret header values into the store and commit, so
    the spec written upstream next never refers to a value that is not stored."""
    try:
        clean, moved = await header_secrets.migrate_draft(db, user_id=user_id, workflow_id=workflow_id, spec=spec)
        if moved:
            await db.commit()
    except UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    return clean, moved


def masked(workflow: WorkflowOut) -> WorkflowOut:
    """The workflow as answered: a legacy literal left in the live spec masked."""
    if workflow.spec is None:
        return workflow
    return workflow.model_copy(update={"spec": header_secrets.mask_spec(workflow.spec)})


async def migrated(db: AsyncSession, user_id: str, workflow: WorkflowOut) -> WorkflowOut:
    """``workflow`` with any legacy literal secret header value of its draft
    moved to the store (the draft re-saved at its revision), so the UI never
    receives a value. A draft changed meanwhile (409) is answered masked and
    migrated on its next save."""
    if not header_secrets.literal_secrets(workflow.draft):
        return masked(workflow)
    clean, _ = await store_literals(db, user_id, workflow.id, workflow.draft)
    try:
        saved = await save_workflow_draft(user_id, workflow.id, clean, workflow.draftRev)
    except HTTPException as exc:
        if exc.status_code != status.HTTP_409_CONFLICT:
            raise
        return masked(workflow.model_copy(update={"draft": header_secrets.mask_spec(workflow.draft)}))
    return masked(workflow.model_copy(update={"draft": clean, "draftRev": saved.draftRev, "updatedAt": saved.updatedAt}))


async def draft_at(db: AsyncSession, user_id: str, workflow_id: str, draft_rev: int) -> WorkflowOut:
    """The workflow with its draft at ``draft_rev``, free of literal secrets; 409 ``stale_draft`` otherwise."""
    current = await get_workflow(user_id, workflow_id)
    if current.draftRev != draft_rev:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=stale_draft_detail(current.draftRev))
    if header_secrets.literal_secrets(current.draft):
        # A legacy literal secret header value: moved before anything is published.
        current = await migrated(db, user_id, current)
        if header_secrets.literal_secrets(current.draft):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=stale_draft_detail(current.draftRev))
    return current


async def reference_issues(
    db: AsyncSession, user_id: str, workflow_id: str, spec: dict[str, Any] | None
) -> list[dict[str, Any]]:
    """What the spec names that its owner can't use: an agent, a workflow it can't start after."""
    agents = await resolve_agent_steps(db, user_id, spec)
    return agent_issues(spec, agents.missing) + await publish_issues(db, user_id, workflow_id, spec)


async def publish_draft(db: AsyncSession, user_id: str, current: WorkflowOut) -> WorkflowOut:
    """Make the draft :func:`draft_at` read the live version; the workflow with its ``schedule``.

    422 ``publish_invalid`` with the nodes' paths, 409 ``stale_draft`` when the
    draft moved since it was read.
    """
    workflow_id = current.id
    await model_availability.check_workflow_models(db, user_id, current.draft)
    errors = await reference_issues(db, user_id, workflow_id, current.draft)
    errors += await header_secrets.missing_issues(db, user_id=user_id, workflow_id=workflow_id, spec=current.draft)
    if errors:
        raise publish_invalid(errors)
    workflow = await publish_workflow(user_id, workflow_id, current.draftRev)
    logger.info("workflow_published", "Workflow published", workflow_id=workflow_id,
                live_version_no=workflow.liveVersionNo)
    await sync_workflow_trigger(db, user_id, workflow)
    workflow = await sync_workflow_schedule(db, user_id, workflow)
    try:
        await header_secrets.prune(db, user_id=user_id, workflow_id=workflow_id,
                                   keep=[workflow.draft, workflow.spec])
        await db.commit()
    except UserSecretsError:
        await db.rollback()  # left for the next Publish; nothing refers to them
        logger.warning("workflow_header_secrets_prune_failed", "Unused secret header values not deleted",
                       workflow_id=workflow_id)
    return masked(workflow)


__all__ = ["draft_at", "masked", "migrated", "publish_draft", "reference_issues", "store_literals"]
