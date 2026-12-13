"""Endpoint helpers of the workflow routes (``router/workflows.py``).

The router stays thin: it maps these results to HTTP. Here: the store over the
shared ``agent_runtime`` pool, validation, CRUD with ownership, the draft /
publish split (plan 50 §3.4: the draft autosaves and never runs; Publish
strict-validates it into the live version), and opening a run — resolving the
pinned (else the live) version, compiling it (cached) over the durable
checkpointer and running the up-front checks.

Ownership is a filter, not a check after the fact: every query is scoped by
``owner_user_id``, so another user's workflow is simply "not found".
"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from core.logging import get_logger
from harness.checkpointer import get_checkpointer
from harness.memory.pool import get_memory_pool
from harness.workflows.compiler import forget_compiled, get_compiled
from harness.workflows.runner import (
    PreparedRun,
    ResumeDecision,
    RunRefused,
    RunTrigger,
    prepare_run,
)
from harness.workflows.spec import MAX_SPEC_BYTES, canonical_json, normalize_spec, spec_size_bytes
from harness.workflows.store import StaleDraft, WorkflowStore
from harness.workflows.strict import validate_strict
from harness.workflows.validator import ValidationIssue, validate_spec
from schema.workflows import MAX_INPUT_BYTES, WorkflowRunRequest

logger = get_logger(__name__)


class WorkflowNotFound(LookupError):
    """No such workflow (or version) for this owner."""


def workflow_store() -> WorkflowStore:
    """The store over the process-wide ``agent_runtime`` pool."""
    return WorkflowStore(get_memory_pool())


def validate_workflow(raw: Any, *, strict: bool = False) -> tuple[dict[str, Any] | None, list[ValidationIssue]]:
    """Validate a raw spec — ``validate_spec``, or Publish's strict rules too.

    Returns the normalized spec JSON (``None`` when an error blocks) and every
    issue; strict warnings come back alongside a valid spec.
    """
    spec, issues = validate_strict(raw) if strict else validate_spec(raw)
    return (spec.model_dump(mode="json") if spec is not None else None), issues


async def list_workflows(owner_user_id: str, *, limit: int, offset: int) -> list[dict[str, Any]]:
    return await workflow_store().list(owner_user_id, limit=limit, offset=offset)


async def get_workflow(owner_user_id: str, workflow_id: str) -> dict[str, Any]:
    """One workflow with its draft and its live version's spec, both normalized
    (a spec saved by an older engine comes back in today's shape).

    ``unpublished_changes`` says whether the draft differs from the live spec
    (always true before the first Publish), compared in that same shape.
    """
    row = await workflow_store().get(owner_user_id, workflow_id)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    draft, live = normalize_spec(row["draft"]), normalize_spec(row["spec"])
    changed = live is None or canonical_json(draft) != canonical_json(live)
    return {**row, "draft": draft, "spec": live, "unpublished_changes": changed}


def _bounded_draft(raw: Any) -> list[ValidationIssue]:
    """The only checks a draft must pass to be stored: a JSON object within the size cap.

    A draft may be invalid in every other way (plan 50 §3.4); its issues are
    reported, never enforced.
    """
    if not isinstance(raw, dict):
        return [ValidationIssue(None, "$", "The workflow must be a JSON object.")]
    if spec_size_bytes(raw) > MAX_SPEC_BYTES:
        return [ValidationIssue(None, "$", f"The workflow is larger than {MAX_SPEC_BYTES // 1024} KiB.")]
    return []


async def create_workflow(
    owner_user_id: str, raw: Any, *, origin: str
) -> tuple[dict[str, Any] | None, list[ValidationIssue]]:
    """Store a new workflow as a draft with nothing live (Publish makes version 1).

    The draft may be unfinished; only its shape bounds are enforced.
    """
    refused = _bounded_draft(raw)
    if refused:
        return None, refused
    workflow_id = await workflow_store().create(owner_user_id, raw, origin=origin)
    logger.info("workflow_created", "Workflow created as a draft", workflow_id=workflow_id, origin=origin)
    return await get_workflow(owner_user_id, workflow_id), []


async def save_workflow_draft(
    owner_user_id: str, workflow_id: str, raw: Any, *, draft_rev: int
) -> tuple[dict[str, Any] | None, list[ValidationIssue]]:
    """Autosave: store the draft if it is still at ``draft_rev``; report its strict issues.

    Returns ``({draft_rev, updated_at, issues}, [])``, or ``(None, issues)``
    when the draft breaks its shape bounds. Raises ``WorkflowNotFound`` /
    ``StaleDraft``. The issues are what Publish would refuse (plus warnings),
    so the builder's issues pill matches the Publish button.
    """
    refused = _bounded_draft(raw)
    if refused:
        return None, refused
    saved = await workflow_store().save_draft(owner_user_id, workflow_id, raw, expected_rev=draft_rev)
    if saved is None:
        raise WorkflowNotFound(workflow_id)
    _, issues = validate_strict(raw)
    logger.info("workflow_draft_saved", "Workflow draft saved", workflow_id=workflow_id,
                draft_rev=saved["draft_rev"], issue_count=len(issues))
    return {**saved, "issues": issues}, []


async def publish_workflow(
    owner_user_id: str, workflow_id: str, *, draft_rev: int
) -> tuple[dict[str, Any] | None, list[ValidationIssue]]:
    """Strict-validate the draft at ``draft_rev`` and make it the live version.

    ``(workflow, [])`` on success (``live_version_no`` is the published
    version; an unchanged draft adds none), ``(None, issues)`` when strict
    validation refuses it. Raises ``WorkflowNotFound`` / ``StaleDraft`` — the
    draft read here is published only if it is still at ``draft_rev``.
    """
    row = await workflow_store().get(owner_user_id, workflow_id)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    if row["draft_rev"] != draft_rev:
        raise StaleDraft(row["draft_rev"])
    spec, issues = validate_strict(row["draft"])
    if spec is None:
        logger.info("workflow_publish_refused", "A workflow draft failed strict validation",
                    workflow_id=workflow_id, issue_count=len(issues))
        return None, issues
    published = await workflow_store().publish(
        owner_user_id, workflow_id, spec.model_dump(mode="json"), expected_rev=draft_rev
    )
    if published is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_published", "Workflow published", workflow_id=workflow_id,
                live_version_no=published.version_no, new_version=published.created)
    return await get_workflow(owner_user_id, workflow_id), []


async def set_workflow_notify(owner_user_id: str, workflow_id: str, notify: dict[str, Any]) -> dict[str, Any]:
    """Store the workflow's "Notify me" preference (delivery is plan 04's)."""
    if not await workflow_store().set_notify(owner_user_id, workflow_id, notify):
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_notify_set", "Workflow notify preference saved", workflow_id=workflow_id,
                mode=notify.get("mode"))
    return notify


async def list_workflow_versions(
    owner_user_id: str, workflow_id: str, *, limit: int, before: int | None
) -> dict[str, Any]:
    """One page of the workflow's history, newest first, with the next page's key."""
    rows = await workflow_store().list_versions(owner_user_id, workflow_id, limit=limit, before=before)
    if rows is None:
        raise WorkflowNotFound(workflow_id)
    # A full page may have more behind it; the oldest number shown is the key.
    oldest = rows[-1]["version_no"] if rows else None
    next_before = oldest if len(rows) >= limit and oldest is not None and oldest > 1 else None
    return {"items": rows, "next_before": next_before}


async def get_workflow_version(owner_user_id: str, workflow_id: str, version_no: int) -> dict[str, Any]:
    """One kept version with its spec (404 for another owner's or a missing one)."""
    row = await workflow_store().get_version_detail(owner_user_id, workflow_id, version_no)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    return {**row, "spec": normalize_spec(row["spec"])}


async def restore_workflow_version(owner_user_id: str, workflow_id: str, version_no: int) -> dict[str, Any]:
    """Copy an old version into the draft — not live until Publish (plan 50 §3.4).

    No validation here: the draft may be invalid, and Publish holds it to
    today's rules (a step kind or MCP tool may have gone since it was saved).
    """
    draft_rev = await workflow_store().restore_to_draft(owner_user_id, workflow_id, version_no)
    if draft_rev is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_version_restored", "Workflow version copied into the draft",
                workflow_id=workflow_id, restored_from=version_no, draft_rev=draft_rev)
    return await get_workflow(owner_user_id, workflow_id)


async def delete_workflow(owner_user_id: str, workflow_id: str) -> None:
    if not await workflow_store().delete(owner_user_id, workflow_id):
        raise WorkflowNotFound(workflow_id)
    forget_compiled(workflow_id)
    logger.info("workflow_deleted", "Workflow deleted", workflow_id=workflow_id)


async def open_workflow_run(req: WorkflowRunRequest) -> PreparedRun:
    """Resolve, compile and check a run. Raises ``WorkflowNotFound`` / ``RunRefused``."""
    if len(json.dumps(req.inputs, default=str).encode("utf-8")) > MAX_INPUT_BYTES:
        raise RunRefused(413, "The run inputs are larger than 64 KiB.")
    store = workflow_store()
    pinned = await store.get_version(req.owner_user_id, req.workflow_id, req.version_no)
    if pinned is None:
        if req.version_no is None and await store.get(req.owner_user_id, req.workflow_id) is not None:
            # The owner's workflow, never published: a draft never runs.
            raise RunRefused(409, "This workflow has not been published yet.")
        raise WorkflowNotFound(req.workflow_id)
    version_no, raw_spec = pinned
    # A stored version passed validation when it was saved; re-validating here
    # guards against a version written by an older engine with looser rules.
    spec, issues = validate_spec(raw_spec)
    if spec is None:
        logger.warning(
            "workflow_version_invalid",
            "A stored workflow version no longer validates",
            workflow_id=req.workflow_id,
            version_no=version_no,
            issue_count=len(issues),
        )
        raise RunRefused(422, "This workflow version is no longer valid; save it again.",
                         [issue.message for issue in issues])
    compiled = get_compiled(req.workflow_id, version_no, spec, checkpointer=get_checkpointer())
    return await prepare_run(
        compiled,
        run_id=req.run_id,
        thread_id=req.thread_id,
        owner_user_id=req.owner_user_id,
        workflow_id=req.workflow_id,
        version_no=version_no,
        inputs=req.inputs,
        resume=ResumeDecision(req.resume.decision, req.resume.comment) if req.resume else None,
        store=store,
        trigger=RunTrigger(kind=req.trigger_kind, fired_at=_iso_utc(req.fired_at)),
    )


def _iso_utc(moment: datetime | None) -> str | None:
    """A request timestamp as ISO 8601 UTC with a ``Z`` (naive is read as UTC)."""
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


__all__ = [
    "WorkflowNotFound",
    "create_workflow",
    "delete_workflow",
    "get_workflow",
    "get_workflow_version",
    "list_workflow_versions",
    "list_workflows",
    "open_workflow_run",
    "publish_workflow",
    "restore_workflow_version",
    "save_workflow_draft",
    "set_workflow_notify",
    "validate_workflow",
    "workflow_store",
]
