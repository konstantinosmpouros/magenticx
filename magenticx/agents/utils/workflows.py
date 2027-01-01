"""Endpoint helpers of the workflow routes (``router/workflows.py``).

The router stays thin: it maps these results to HTTP. Here: the store over the
shared ``agent_runtime`` pool, validation, CRUD with ownership, the draft /
publish split (plan 50 §3.4: the draft autosaves and never runs; Publish
strict-validates it into the live version), and opening a run — resolving the
pinned (else the live) version, compiling it (cached) over the durable
checkpointer and running the up-front checks.

Test runs (plan 50 §3.4, R7): a test snapshot is an immutable copy of the
draft; a ``mode="test"`` run executes one, with the workflow's pinned outputs,
optionally entered at a step — from a forked run (Run from here) or from
upstream data (Execute step) — see :mod:`harness.workflows.testrun`.

Ownership is a filter, not a check after the fact: every query is scoped by
``owner_user_id``, so another user's workflow is simply "not found".
"""
from __future__ import annotations

import asyncio
import json
import random
from datetime import UTC, datetime
from typing import Any

import psycopg

from core.logging import get_logger
from harness.checkpointer import get_checkpointer
from harness.memory.pool import get_memory_pool
from harness.workflows.compiler import forget_compiled, get_compiled, snapshot_ref
from harness.workflows.nodes import node_class
from harness.workflows.runner import (
    PreparedRun,
    ResumeDecision,
    RunRefused,
    RunTrigger,
    prepare_run,
)
from harness.workflows.snapshots import MAX_PIN_BYTES, WorkflowTestStore, pin_size_bytes
from harness.workflows.spec import (
    MAX_SPEC_BYTES,
    WorkflowSpec,
    canonical_json,
    normalize_spec,
    spec_size_bytes,
)
from harness.workflows.state import coerce_inputs
from harness.workflows.store import StaleDraft, WorkflowStore
from harness.workflows.strict import validate_strict
from harness.workflows.testrun import (
    TestRunRefused,
    changed_upstream,
    check_steps,
    fork_point_values,
    label_of,
    spec_hash,
    thread_values,
    upstream_state,
)
from harness.workflows.validator import ValidationIssue, build_node_instances, validate_spec
from schema.workflows import MAX_INPUT_BYTES, WorkflowRunRequest

logger = get_logger(__name__)


class WorkflowNotFound(LookupError):
    """No such workflow (or version) for this owner."""


class PinRefused(ValueError):
    """A pin that cannot be stored; ``code`` is the client's key."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class DraftNotDiscardable(ValueError):
    """The workflow is the owner's but cannot be discarded: kept, published, or their own."""


#: An agent draft nobody kept is deleted after this many days (plan 50 R10).
AGENT_DRAFT_TTL_DAYS = 30


class DraftNotRunnable(ValueError):
    """The draft fails validation, so it cannot be snapshotted for a test run."""

    def __init__(self, issues: list[ValidationIssue]) -> None:
        super().__init__("The draft is invalid.")
        self.issues = issues


def workflow_store() -> WorkflowStore:
    """The store over the process-wide ``agent_runtime`` pool."""
    return WorkflowStore(get_memory_pool())


def workflow_test_store() -> WorkflowTestStore:
    """Test snapshots and pins over the same pool."""
    return WorkflowTestStore(get_memory_pool())


def validate_workflow(raw: Any, *, strict: bool = False) -> tuple[dict[str, Any] | None, list[ValidationIssue]]:
    """Validate a raw spec — ``validate_spec``, or Publish's strict rules too.

    Returns the normalized spec JSON (``None`` when an error blocks) and every
    issue; strict warnings come back alongside a valid spec.
    """
    spec, issues = validate_strict(raw) if strict else validate_spec(raw)
    return (spec.model_dump(mode="json") if spec is not None else None), issues


async def list_workflows(owner_user_id: str, *, limit: int, offset: int) -> list[dict[str, Any]]:
    """One page of the owner's workflows (not what an agent is still building), each
    with ``unpublished_changes`` — the Automations page's rows."""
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


async def reset_workflow_draft(owner_user_id: str, workflow_id: str, *, draft_rev: int) -> dict[str, Any]:
    """Discard the draft's unpublished changes: the live version becomes the draft again.

    Only if the draft is still at ``draft_rev`` — the changes the owner saw are
    the ones thrown away. Nothing live changes. Raises ``WorkflowNotFound``,
    ``StaleDraft`` or ``NothingLive`` (never published).
    """
    new_rev = await workflow_store().reset_draft(owner_user_id, workflow_id, expected_rev=draft_rev)
    if new_rev is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_draft_reset", "Workflow draft changes discarded",
                workflow_id=workflow_id, draft_rev=new_rev)
    return await get_workflow(owner_user_id, workflow_id)


async def keep_workflow(owner_user_id: str, workflow_id: str) -> dict[str, Any]:
    """Save a draft workflow (an agent's or a template's): it is listed from now on.

    Nothing is published; keeping a workflow already kept changes nothing.
    Raises ``WorkflowNotFound``.
    """
    if not await workflow_store().keep(owner_user_id, workflow_id):
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_kept", "Draft workflow kept", workflow_id=workflow_id)
    return await get_workflow(owner_user_id, workflow_id)


async def discard_workflow(owner_user_id: str, workflow_id: str) -> None:
    """Delete an unsaved, never-published agent or template draft.

    Raises ``WorkflowNotFound`` (not the owner's) or ``DraftNotDiscardable``.
    """
    outcome = await workflow_store().discard(owner_user_id, workflow_id)
    if outcome == "not_found":
        raise WorkflowNotFound(workflow_id)
    if outcome == "not_discardable":
        raise DraftNotDiscardable(workflow_id)
    forget_compiled(workflow_id)
    logger.info("workflow_discarded", "Draft workflow discarded", workflow_id=workflow_id)


async def sweep_agent_drafts() -> int:
    """Delete agent drafts nobody kept for ``AGENT_DRAFT_TTL_DAYS``; returns how many."""
    swept = await workflow_store().sweep_agent_drafts(older_than_days=AGENT_DRAFT_TTL_DAYS)
    for _owner, workflow_id in swept:
        forget_compiled(workflow_id)
    if swept:
        logger.info("workflow_agent_drafts_swept", "Unsaved agent drafts swept", count=len(swept))
    return len(swept)


#: The sweep runs this long after boot, then about daily (± 10 %).
_SWEEP_FIRST_DELAY_SECONDS = 600
_SWEEP_INTERVAL_SECONDS = 24 * 3600


async def run_agent_draft_sweep_loop() -> None:
    """The lifespan task: sweep unkept agent drafts shortly after boot, then daily.

    A database failure is logged and retried on the next round; nothing else stops it.
    """
    await asyncio.sleep(_SWEEP_FIRST_DELAY_SECONDS)
    while True:
        try:
            await sweep_agent_drafts()
        except asyncio.CancelledError:
            raise
        except (psycopg.Error, OSError, RuntimeError) as exc:
            logger.error("workflow_agent_draft_sweep_failed", "Agent draft sweep failed; will retry",
                         exc_info=True, error_type=type(exc).__name__)
        await asyncio.sleep(_SWEEP_INTERVAL_SECONDS * random.uniform(0.9, 1.1))  # nosec B311


async def delete_workflow(owner_user_id: str, workflow_id: str) -> None:
    if not await workflow_store().delete(owner_user_id, workflow_id):
        raise WorkflowNotFound(workflow_id)
    forget_compiled(workflow_id)
    logger.info("workflow_deleted", "Workflow deleted", workflow_id=workflow_id)


async def open_workflow_run(req: WorkflowRunRequest) -> PreparedRun:
    """Resolve, compile and check a run. Raises ``WorkflowNotFound`` / ``RunRefused``."""
    if len(json.dumps(req.inputs, default=str).encode("utf-8")) > MAX_INPUT_BYTES:
        raise RunRefused(413, "The run inputs are larger than 64 KiB.")
    if req.mode == "test":
        return await _open_test_run(req)
    store = workflow_store()
    pinned = await store.get_version(req.owner_user_id, req.workflow_id, req.version_no)
    if pinned is None:
        if req.version_no is None and await store.get(req.owner_user_id, req.workflow_id) is not None:
            # The owner's workflow, never published: a draft never runs.
            raise RunRefused(409, "This workflow has not been published yet.")
        raise WorkflowNotFound(req.workflow_id)
    version_no, raw_spec = pinned
    spec = _runnable(raw_spec, req.workflow_id, version_no=version_no)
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
        trigger=RunTrigger(kind=req.trigger_kind, fired_at=_iso_utc(req.fired_at), source=_trigger_source(req)),
        agent_steps=_agent_steps(req),
    )


def _agent_steps(req: WorkflowRunRequest) -> dict[str, Any]:
    """The bridge's resolution of the run's agent steps, as the node config carries it."""
    return {agent_id: step.model_dump() for agent_id, step in req.agent_steps.items()}


def _trigger_source(req: WorkflowRunRequest) -> dict[str, Any] | None:
    """A ``trigger.workflow`` fire's source run, camelCase as the trigger node outputs it."""
    if req.trigger_kind != "workflow" or req.trigger_source is None:
        return None
    source = req.trigger_source
    return {"workflowId": source.workflow_id, "runId": source.run_id, "status": source.status,
            "output": source.output}


def _runnable(raw_spec: Any, workflow_id: str, *, version_no: int | None = None,
              snapshot_id: str | None = None) -> WorkflowSpec:
    """A stored spec, validated again (it may predate today's rules)."""
    # A stored version passed validation when it was saved; re-validating here
    # guards against a version written by an older engine with looser rules.
    spec, issues = validate_spec(raw_spec)
    if spec is None:
        logger.warning(
            "workflow_version_invalid",
            "A stored workflow version no longer validates",
            workflow_id=workflow_id,
            version_no=version_no,
            snapshot_id=snapshot_id,
            issue_count=len(issues),
        )
        raise RunRefused(422, "This workflow version is no longer valid; save it again.",
                         [issue.message for issue in issues])
    return spec


def _refused(exc: TestRunRefused) -> RunRefused:
    return RunRefused(409, exc.message, code=exc.code, node_ids=exc.node_ids)


async def _open_test_run(req: WorkflowRunRequest) -> PreparedRun:
    """A test run of a draft snapshot (plan 50 §3.4): pins on, kept variables
    read but never written, entered at ``start_at`` from a fork or from upstream data.

    Refusals a client can act on are 409s with a ``code`` (``unknown_step``,
    ``start_in_parallel_path``, ``step_not_reached``, ``upstream_changed``,
    ``missing_upstream``) and the ``nodeIds`` they concern.
    """
    tests = workflow_test_store()
    snapshot = await tests.get_snapshot(req.owner_user_id, req.workflow_id, str(req.snapshot_id))
    if snapshot is None:
        raise WorkflowNotFound(req.workflow_id)
    spec = _runnable(snapshot["spec"], req.workflow_id, snapshot_id=snapshot["id"])
    instances = build_node_instances(spec)
    try:
        plan = check_steps(spec, instances, req.start_at, req.stop_at)
    except TestRunRefused as exc:
        raise _refused(exc) from exc
    checkpointer = get_checkpointer()
    compiled = get_compiled(
        req.workflow_id, snapshot_ref(snapshot["id"]), spec,
        checkpointer=checkpointer, start_at=plan.start_at, stop_at=plan.stop_at,
    )
    pins = await tests.load_pins(req.owner_user_id, req.workflow_id)
    if req.samples is not None:
        pins = with_samples(pins, req.samples, plan.start_at)
    store = workflow_store()
    seed: dict[str, Any] | None = None
    if req.resume is None and plan.start_at is not None:
        seed = await _seed_state(req, spec, instances, plan.start_at, pins, store, checkpointer)
    return await prepare_run(
        compiled,
        run_id=req.run_id,
        thread_id=req.thread_id,
        owner_user_id=req.owner_user_id,
        workflow_id=req.workflow_id,
        version_no=None,
        inputs=req.inputs,
        resume=ResumeDecision(req.resume.decision, req.resume.comment) if req.resume else None,
        store=store,
        trigger=RunTrigger(kind="manual", fired_at=_iso_utc(req.fired_at)),
        mode="test",
        pins=pins,
        agent_steps=_agent_steps(req),
        snapshot_id=snapshot["id"],
        start_at=plan.start_at,
        stop_at=plan.stop_at,
        seed=seed,
    )


async def _seed_state(
    req: WorkflowRunRequest,
    spec: WorkflowSpec,
    instances: dict[str, Any],
    start_at: str,
    pins: dict[str, Any],
    store: WorkflowStore,
    checkpointer: Any,
) -> dict[str, Any]:
    """The first state of a test run entered at ``start_at``: a forked
    checkpoint (Run from here) or upstream data (Execute step)."""
    if req.fork_from_thread_id is not None:
        source_spec = await _source_spec(req)
        changed = changed_upstream(source_spec, spec, start_at)
        if changed:
            names = ", ".join(f"'{label_of(spec, node)}'" for node in changed[:3])
            raise RunRefused(
                409,
                f"Steps before this one changed since that run ({names}), so it can't continue from there. "
                "Use Execute step, or run the whole test again.",
                code="upstream_changed",
                node_ids=changed,
            )
        source_ref: int | str = (
            req.fork_from_version_no if req.fork_from_version_no is not None
            else snapshot_ref(str(req.fork_from_snapshot_id))
        )
        source = get_compiled(req.workflow_id, source_ref, source_spec, checkpointer=checkpointer)
        try:
            seed = await fork_point_values(source, req.fork_from_thread_id, start_at)
        except TestRunRefused as exc:
            raise _refused(exc) from exc
        logger.info("workflow_test_run_forked", "Test run forked from a finished run",
                    workflow_id=req.workflow_id, start_at=start_at)
        return seed
    return await _upstream_seed(
        req.owner_user_id, req.workflow_id, spec, instances, start_at, pins=pins, thread_ids=req.upstream_thread_ids,
        inputs=req.inputs, store=store, checkpointer=checkpointer,
    )


async def _upstream_seed(
    owner_user_id: str, workflow_id: str, spec: WorkflowSpec, instances: dict[str, Any], start_at: str, *,
    pins: dict[str, Any], thread_ids: list[str], inputs: dict[str, Any], store: WorkflowStore, checkpointer: Any,
) -> dict[str, Any]:
    """The state ``start_at`` is entered with, from the pins and the given finished runs."""
    persisted: dict[str, Any] = {}
    if spec.kept_variables():
        persisted = await store.load_persisted(owner_user_id, workflow_id)
    runs = await thread_values(checkpointer, thread_ids)
    try:
        state, raw_inputs = upstream_state(spec, instances, start_at, pins=pins, runs=runs, persisted=persisted)
    except TestRunRefused as exc:
        raise _refused(exc) from exc
    values, errors = coerce_inputs(spec, {**raw_inputs, **inputs})
    if errors:
        raise RunRefused(422, "The run inputs are invalid.", errors)
    return {**state, "input": values}


def with_samples(pins: dict[str, Any], samples: dict[str, Any], tested: str | None) -> dict[str, Any]:
    """The pins of an agent's step test: its examples before the owner's pins, and none of
    the tested step, which has to run. Raises :class:`RunRefused` for an example that is too large."""
    for node_id, output in samples.items():
        if pin_size_bytes(output) > MAX_PIN_BYTES:
            raise RunRefused(422, f"The example for '{node_id}' is larger than {MAX_PIN_BYTES // 1024} KiB.")
    return {node_id: output for node_id, output in {**pins, **samples}.items() if node_id != tested}


async def step_state(
    owner_user_id: str, workflow_id: str, spec: WorkflowSpec, instances: dict[str, Any], step_id: str, *,
    thread_ids: list[str], inputs: dict[str, Any], samples: dict[str, Any],
) -> dict[str, Any]:
    """The state a test of one step (``start_at`` = ``stop_at`` = ``step_id``, ``samples``
    given) starts with, nothing run: what its templates will be filled in with.
    Raises :class:`RunRefused` as the run would."""
    pins = with_samples(await workflow_test_store().load_pins(owner_user_id, workflow_id), samples, step_id)
    return await _upstream_seed(
        owner_user_id, workflow_id, spec, instances, step_id, pins=pins, thread_ids=thread_ids, inputs=inputs,
        store=workflow_store(), checkpointer=get_checkpointer(),
    )


async def _source_spec(req: WorkflowRunRequest) -> WorkflowSpec:
    """The spec the forked run ran: its version, or its test snapshot (404 when not the owner's)."""
    if req.fork_from_version_no is not None:
        pinned = await workflow_store().get_version(req.owner_user_id, req.workflow_id, req.fork_from_version_no)
        if pinned is None:
            raise WorkflowNotFound(req.workflow_id)
        return _runnable(pinned[1], req.workflow_id, version_no=pinned[0])
    snapshot = await workflow_test_store().get_snapshot(
        req.owner_user_id, req.workflow_id, str(req.fork_from_snapshot_id)
    )
    if snapshot is None:
        raise WorkflowNotFound(req.workflow_id)
    return _runnable(snapshot["spec"], req.workflow_id, snapshot_id=snapshot["id"])


async def check_workflow_run(req: WorkflowRunRequest) -> None:
    """Every up-front check of :func:`open_workflow_run`, nothing run: the
    bridge calls it before it creates a test run, so a refusal (missing
    upstream data, changed upstream steps…) reaches the owner as an answer,
    not as a failed run. The thread it names stays untouched."""
    await open_workflow_run(req)


# -- test snapshots and pins (plan 50 §3.4, R7) -------------------------------------


async def create_test_snapshot(
    owner_user_id: str, workflow_id: str, keep_ids: list[str], given: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Snapshot the current draft, or the ``given`` spec, for a test run (immutable), pruning stale snapshots.

    The draft must validate (a test run compiles it); the strict, Publish-only
    rules do not apply. Raises ``WorkflowNotFound`` / :class:`DraftNotRunnable`.
    """
    row = await workflow_store().get(owner_user_id, workflow_id)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    if given is not None and (problems := _bounded_draft(given)):
        raise DraftNotRunnable(problems)
    spec, issues = validate_spec(row["draft"] if given is None else given)
    if spec is None:
        raise DraftNotRunnable(issues)
    spec_json = spec.model_dump(mode="json")
    created = await workflow_test_store().create_snapshot(
        owner_user_id, workflow_id, spec_json, spec_hash(spec_json), keep_ids=keep_ids
    )
    if created is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_test_snapshot_created", "Workflow draft snapshotted for a test run",
                workflow_id=workflow_id, snapshot_id=created["id"], draft_rev=row["draft_rev"],
                pruned=created["pruned"])
    return {
        "id": created["id"], "workflow_id": workflow_id, "spec": spec_json, "spec_hash": created["spec_hash"],
        "created_at": created["created_at"], "draft_rev": row["draft_rev"],
    }


async def get_test_snapshot(owner_user_id: str, workflow_id: str, snapshot_id: str) -> dict[str, Any]:
    """One test snapshot with its spec (what a test run ran), 404 when not the owner's."""
    row = await workflow_test_store().get_snapshot(owner_user_id, workflow_id, snapshot_id)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    return {**row, "spec": normalize_spec(row["spec"])}


async def list_pins(owner_user_id: str, workflow_id: str) -> list[dict[str, Any]]:
    rows = await workflow_test_store().list_pins(owner_user_id, workflow_id)
    if rows is None:
        raise WorkflowNotFound(workflow_id)
    return rows


async def get_pin(owner_user_id: str, workflow_id: str, node_id: str) -> dict[str, Any] | None:
    """One step's pin; ``None`` when the step has none. Raises ``WorkflowNotFound``."""
    return next((row for row in await list_pins(owner_user_id, workflow_id) if row["node_id"] == node_id), None)


def _draft_kind(draft: Any, node_id: str) -> str | None:
    """The kind of step ``node_id`` in a (possibly invalid) draft, ``None`` when absent."""
    nodes = draft.get("nodes") if isinstance(draft, dict) else None
    for node in nodes if isinstance(nodes, list) else []:
        if isinstance(node, dict) and node.get("id") == node_id:
            kind = node.get("kind")
            return kind if isinstance(kind, str) else ""
    return None


async def put_pin(
    owner_user_id: str, workflow_id: str, node_id: str, output: Any, source_run_id: str | None
) -> dict[str, Any]:
    """Pin a step's output (typed or from a run). The step must be in the draft
    and of a kind that takes a pin; the output is at most 64 KiB of JSON.
    Raises ``WorkflowNotFound`` / :class:`PinRefused`."""
    if pin_size_bytes(output) > MAX_PIN_BYTES:
        raise PinRefused("pin_too_large", f"A pinned output can be at most {MAX_PIN_BYTES // 1024} KiB.")
    row = await workflow_store().get(owner_user_id, workflow_id)
    if row is None:
        raise WorkflowNotFound(workflow_id)
    kind = _draft_kind(row["draft"], node_id)
    if kind is None:
        raise PinRefused("unknown_step", "That step is not in this workflow.")
    cls = node_class(kind)
    if cls is None or not cls.pinnable():
        raise PinRefused("pin_unsupported", "This kind of step can't have a pinned output (it chooses a branch).")
    saved = await workflow_test_store().put_pin(
        owner_user_id, workflow_id, node_id, output, source_run_id=source_run_id
    )
    if saved is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_pin_saved", "Workflow step output pinned", workflow_id=workflow_id, node_id=node_id,
                from_run=source_run_id is not None)
    return saved


async def delete_pin(owner_user_id: str, workflow_id: str, node_id: str) -> None:
    """Unpin a step (idempotent). Raises ``WorkflowNotFound``."""
    deleted = await workflow_test_store().delete_pin(owner_user_id, workflow_id, node_id)
    if deleted is None:
        raise WorkflowNotFound(workflow_id)
    logger.info("workflow_pin_deleted", "Workflow step output unpinned", workflow_id=workflow_id,
                node_id=node_id, existed=deleted)


def _iso_utc(moment: datetime | None) -> str | None:
    """A request timestamp as ISO 8601 UTC with a ``Z`` (naive is read as UTC)."""
    if moment is None:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


__all__ = [
    "DraftNotRunnable",
    "PinRefused",
    "WorkflowNotFound",
    "check_workflow_run",
    "create_test_snapshot",
    "create_workflow",
    "delete_pin",
    "delete_workflow",
    "get_pin",
    "get_test_snapshot",
    "get_workflow",
    "get_workflow_version",
    "list_pins",
    "list_workflow_versions",
    "list_workflows",
    "open_workflow_run",
    "publish_workflow",
    "put_pin",
    "reset_workflow_draft",
    "restore_workflow_version",
    "save_workflow_draft",
    "set_workflow_notify",
    "step_state",
    "validate_workflow",
    "workflow_store",
    "workflow_test_store",
]
