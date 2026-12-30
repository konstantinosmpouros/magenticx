"""Workflow endpoints (plan 38): definitions (proxied) and runs (the bridge's own).

Two routers, mounted in ``main.py``:

* ``router`` at ``/v1/workflows`` — the node catalog, validation, a user's
  workflows (proxied to the agents service, each with the bridge's
  ``schedule`` and ``lastRun``), the draft / publish split (plan 50 §3.4),
  "Notify me", pausing / resuming a workflow's schedule and, per workflow,
  starting a run, listing its runs and its version history (list, one
  version, restore into the draft);
* ``runs_router`` at ``/v1/workflow-runs`` — one run: its detail, its live
  event stream (SSE), resume and cancel.

Every ``{user_id}`` route runs ``validate_userId`` (the path user must be the
session's) and then acts as the **session's** user: upstream calls carry that id
as ``owner_user_id``, and every run lookup is scoped to it, so someone else's
workflow or run is a 404 — indistinguishable from one that does not exist.
Mutations require a CSRF token. Each route has a per-user rate limit, declared
after auth (+ CSRF) so a bucket only ever counts requests its user made.

Draft vs live: create stores a draft; ``PUT …/draft`` autosaves it (builder
bucket — it fires every edit pause) and never touches the schedule;
``POST …/publish`` makes the draft the live version and only then re-syncs
the schedule from the **live** spec; ``POST …/draft/reset`` discards the
draft's unpublished changes (compare-and-set on ``draftRev``, mutate bucket).
Runs use the live version only (409 ``not_live`` before the first Publish),
so a draft never runs live.

Test runs (plan 50 §3.4, R7): ``POST …/test-runs`` runs a snapshot of the
draft (whole, one step, from a step, or continuing a finished run) in the run
bucket, never touching kept variables; ``…/pins`` and ``…/pins/{node_id}``
read (read bucket) and set / clear (mutate bucket, CSRF) the pinned outputs a
test run uses instead of running a step; ``…/test-snapshots/{snapshot_id}``
is the graph a test run ran. Schedules never start test runs.

Secret header values (plan 50 §9, D5): a ``fetch`` step's secret-looking
header value lives in the user's secrets store, never in the spec
(``engine/automation/workflow_header_secrets.py``). ``PUT …/header-secrets``
stores one (write-only, mutate bucket, CSRF) and ``DELETE`` removes it; the
draft holds ``[saved secret]``. A legacy literal value is moved on the next
autosave, GET or Publish (a warning issue says so); versions and test
snapshots are answered with any legacy literal masked; Publish refuses a
reference with no stored value and deletes the values nothing refers to any
more; delete / discard delete them all.

The literal ``catalog`` and ``validate`` segments are declared before the
``{user_id}`` routes so they are never read as a user id. Path ids are
restricted to a safe alphabet before they reach an upstream URL.
"""
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from core.auth.session import AuthUser, require_csrf_protection, require_current_user
from core.database import get_db
from core.logging import get_logger, set_context
from core.security.rate_limit import (
    workflow_builder_rate_limit,
    workflow_mutate_rate_limit,
    workflow_read_rate_limit,
    workflow_run_rate_limit,
)
from schema import (
    WorkflowCreate,
    WorkflowHeaderSecretWrite,
    WorkflowDraftSaved,
    WorkflowDraftWrite,
    WorkflowNotify,
    WorkflowOut,
    WorkflowPinList,
    WorkflowPinOut,
    WorkflowPinWrite,
    WorkflowPublish,
    WorkflowRunDetail,
    WorkflowRunMode,
    WorkflowRunOut,
    WorkflowRunPage,
    WorkflowRunResume,
    WorkflowRunStart,
    WorkflowRunStarted,
    WorkflowScheduleOut,
    WorkflowTestRunStart,
    WorkflowTestSnapshotOut,
    WorkflowValidation,
    WorkflowValidationIssue,
    WorkflowVersionDetailOut,
    WorkflowVersionPage,
    WorkflowWrite,
)
from utils.validators import validate_userId
from engine.account.user_secrets import UserSecretsError
from engine.automation import workflow_header_secrets as header_secrets
from engine.agents import model_availability
from engine.agents.mcp_access import build_bundle
from engine.conversations.groups import forget_workflow
from engine.automation.workflow_agents import agent_issues, resolve_agent_steps
from engine.automation.workflow_triggers import (
    delete_workflow_trigger,
    publish_invalid,
    publish_issues,
    sync_workflow_trigger,
)
from engine.automation.workflow_runs.queries import (
    attach_last_runs,
    get_run_detail,
    get_run_for_user,
    list_runs,
)
from engine.automation.workflow_runs.starts import (
    cancel_workflow_run,
    delete_runs_for_workflow,
    resume_workflow_run,
    start_workflow_run,
    start_workflow_test_run,
)
from engine.automation.workflow_runs.manager import launch_or_fail
from engine.automation.workflow_runs.state import run_out
from engine.automation.workflow_runs.live_stream import stream_run_events
from engine.automation.workflow_schedules import (
    attach_schedules,
    delete_workflow_schedule,
    set_schedule_paused,
    sync_workflow_schedule,
)
from engine.automation.workflows import (
    create_workflow,
    delete_pin,
    delete_workflow,
    discard_workflow,
    get_pin,
    get_test_snapshot,
    get_workflow,
    get_workflow_catalog,
    get_workflow_tools,
    get_workflow_version,
    keep_workflow,
    list_workflow_versions,
    list_pins,
    list_workflows,
    publish_workflow,
    put_pin,
    reset_workflow_draft,
    restore_workflow_version,
    save_workflow_draft,
    set_workflow_notify,
    stale_draft_detail,
    validate_workflow_spec,
)

router = APIRouter()
runs_router = APIRouter()
logger = get_logger(__name__)

#: Ids that reach an upstream URL or a query: a conservative alphabet.
_ID_PATTERN = r"^[A-Za-z0-9_-]{1,128}$"
WorkflowId = Path(..., pattern=_ID_PATTERN)
RunId = Path(..., pattern=_ID_PATTERN)
VersionNo = Path(..., ge=1, le=1_000_000)
#: A step id, as the engine names nodes.
NodeId = Path(..., pattern=r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
SnapshotId = Path(
    ..., pattern=r"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"
)

_RUN_NOT_FOUND = "Workflow run not found."


async def _store_literals(db: AsyncSession, user_id: str, workflow_id: str, spec: Any) -> tuple[Any, list[Any]]:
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


def _masked(workflow: WorkflowOut) -> WorkflowOut:
    """The workflow as answered: a legacy literal left in the live spec masked."""
    if workflow.spec is None:
        return workflow
    return workflow.model_copy(update={"spec": header_secrets.mask_spec(workflow.spec)})


async def _migrated(db: AsyncSession, user_id: str, workflow: WorkflowOut) -> WorkflowOut:
    """``workflow`` with any legacy literal secret header value of its draft
    moved to the store (the draft re-saved at its revision), so the UI never
    receives a value. A draft changed meanwhile (409) is answered masked and
    migrated on its next save."""
    if not header_secrets.literal_secrets(workflow.draft):
        return _masked(workflow)
    clean, _ = await _store_literals(db, user_id, workflow.id, workflow.draft)
    try:
        saved = await save_workflow_draft(user_id, workflow.id, clean, workflow.draftRev)
    except HTTPException as exc:
        if exc.status_code != status.HTTP_409_CONFLICT:
            raise
        return _masked(workflow.model_copy(update={"draft": header_secrets.mask_spec(workflow.draft)}))
    return _masked(workflow.model_copy(update={"draft": clean, "draftRev": saved.draftRev, "updatedAt": saved.updatedAt}))


# ---------------------------------------------------------------------------
# Definitions
# ---------------------------------------------------------------------------
@router.get("/catalog", response_model=dict[str, Any] | list[Any], status_code=status.HTTP_200_OK)
async def workflow_catalog(
    _: AuthUser = Depends(require_current_user),
    __: None = Depends(workflow_builder_rate_limit),
) -> dict[str, Any] | list[Any]:
    """The node kinds the builder offers, with their JSON Schemas."""
    return await get_workflow_catalog()


@router.get("/tools", response_model=dict[str, Any], status_code=status.HTTP_200_OK)
async def workflow_tools(
    current_user: AuthUser = Depends(require_current_user),
    __: None = Depends(workflow_builder_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    """The tools a Tool step may call, each with its input JSON Schema: the
    native allowlist and the caller's own MCP servers' tools (plan 50 R9)."""
    bundle = await build_bundle(db, current_user.id)
    await db.commit()  # a refreshed OAuth token is saved; no connection held upstream
    tools = await get_workflow_tools(current_user.id, bundle.wire() if bundle is not None else None)
    logger.info("workflow_tools_listed", "Workflow tool list served",
                tools=len(tools.get("tools") or []), servers=len(tools.get("servers") or []))
    return tools


@router.post(
    "/validate",
    response_model=WorkflowValidation,
    status_code=status.HTTP_200_OK,
)
async def validate_workflow(
    payload: WorkflowWrite,
    strict: bool = Query(False),
    _: AuthUser = Depends(require_current_user),
    __: None = Depends(require_csrf_protection),
    ___: None = Depends(workflow_builder_rate_limit),
) -> WorkflowValidation:
    """Dry run so the builder can show every problem before saving; ``?strict=1``
    adds Publish's rules (and their warnings)."""
    return await validate_workflow_spec(payload.spec, strict=strict)


@router.get("/{user_id}", response_model=list[WorkflowOut], status_code=status.HTTP_200_OK)
async def list_my_workflows(
    user_id: str,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> list[WorkflowOut]:
    """The caller's workflows, each with its ``schedule`` and its ``lastRun``
    (the newest run of any trigger) — one batched query each, whatever the count.

    Drafts are listed too: an unsaved one the Workflow builder made
    (``origin: agent``, ``status: draft``, ``sourceConversationId``) for the
    Automations page's draft rows, and every row says ``unpublishedChanges``.
    The upstream list is always the session user's own."""
    set_context(user_id=user_id)
    workflows = await attach_schedules(db, current_user.id, await list_workflows(current_user.id))
    return await attach_last_runs(db, current_user.id, workflows)


@router.post("/{user_id}", response_model=WorkflowOut, status_code=status.HTTP_201_CREATED)
async def create_my_workflow(
    user_id: str,
    payload: WorkflowCreate,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """Create a workflow as a draft. Nothing is live, so nothing is scheduled
    and it has no runs: the answer carries ``schedule`` / ``lastRun`` null."""
    set_context(user_id=user_id)
    # A literal secret header value never reaches the agents service: the
    # workflow is created with it emptied, then the value is stored under the
    # new id and the draft re-saved with its reference.
    literals = header_secrets.literal_secrets(payload.spec)
    spec = header_secrets.blank_literals(payload.spec) if literals else payload.spec
    workflow = await create_workflow(current_user.id, spec, payload.origin)
    logger.info("workflow_created", "Workflow created", workflow_id=workflow.id, origin=payload.origin)
    if literals:
        clean, _ = await _store_literals(db, current_user.id, workflow.id, payload.spec)
        saved = await save_workflow_draft(current_user.id, workflow.id, clean, workflow.draftRev)
        workflow = workflow.model_copy(update={"draft": clean, "draftRev": saved.draftRev, "updatedAt": saved.updatedAt})
    return workflow


@router.get("/{user_id}/{workflow_id}", response_model=WorkflowOut, status_code=status.HTTP_200_OK)
async def get_my_workflow(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """The workflow with its draft, its live spec and the bridge's ``schedule`` / ``lastRun``.

    A legacy literal secret header value in the draft is moved to the secrets
    store first (the draft is re-saved, so ``draftRev`` moves): no value is
    ever answered."""
    set_context(user_id=user_id)
    workflow = await _migrated(db, current_user.id, await get_workflow(current_user.id, workflow_id))
    workflows = await attach_schedules(db, current_user.id, [workflow])
    return (await attach_last_runs(db, current_user.id, workflows))[0]


@router.put("/{user_id}/{workflow_id}/draft", response_model=WorkflowDraftSaved, status_code=status.HTTP_200_OK)
async def save_my_workflow_draft(
    user_id: str,
    payload: WorkflowDraftWrite,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_builder_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowDraftSaved:
    """Autosave the draft (compare-and-set on ``draftRev``; 409 ``stale_draft``).

    The draft never runs, so neither its models nor the schedule are touched
    here: both are settled at Publish. A literal secret header value is moved
    to the secrets store first (a warning issue says so), and a reference with
    no stored value is an error issue (plan 50 §9).
    """
    set_context(user_id=user_id)
    spec, moved = await _store_literals(db, current_user.id, workflow_id, payload.spec)
    saved = await save_workflow_draft(current_user.id, workflow_id, spec, payload.draftRev)
    extra = header_secrets.migration_issues(moved) + await header_secrets.missing_issues(
        db, user_id=current_user.id, workflow_id=workflow_id, spec=spec)
    if extra:
        saved = saved.model_copy(update={"issues": [*saved.issues, *(WorkflowValidationIssue(**i) for i in extra)]})
    logger.info("workflow_draft_saved", "Workflow draft saved", workflow_id=workflow_id,
                draft_rev=saved.draftRev, issue_count=len(saved.issues))
    return saved


@router.post("/{user_id}/{workflow_id}/publish", response_model=WorkflowOut, status_code=status.HTTP_200_OK)
async def publish_my_workflow(
    user_id: str,
    payload: WorkflowPublish,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """Publish the draft at ``draftRev`` as the live version, then re-sync the
    schedule from the live spec — the only place a schedule changes.

    The draft is read first so its models can be checked against the user's
    active providers (plan 47), its agent steps against the agents the user
    may use, and its ``trigger.workflow`` against the user's other workflows
    (no loop, at most ``WORKFLOW_TRIGGER_MAX_DEPENDENTS`` per source; plan 50
    R9) and its secret header references against the secrets store (plan 50
    §9; a legacy literal is moved there first) — 422 ``publish_invalid`` with
    the nodes' paths. The agents service
    then publishes it only if it is still at ``draftRev`` — exactly the draft
    that was checked. 409 ``stale_draft`` / 422 ``publish_invalid`` (with
    every issue) otherwise. The schedule and the workflow trigger are then
    re-synced from the live spec.
    """
    set_context(user_id=user_id)
    current = await get_workflow(current_user.id, workflow_id)
    if current.draftRev != payload.draftRev:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=stale_draft_detail(current.draftRev))
    draft_rev = payload.draftRev
    if header_secrets.literal_secrets(current.draft):
        # A legacy literal secret header value: moved before anything is published.
        current = await _migrated(db, current_user.id, current)
        if header_secrets.literal_secrets(current.draft):
            raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=stale_draft_detail(current.draftRev))
        draft_rev = current.draftRev
    await model_availability.check_workflow_models(db, current_user.id, current.draft)
    agents = await resolve_agent_steps(db, current_user.id, current.draft)
    errors = agent_issues(current.draft, agents.missing)
    errors += await publish_issues(db, current_user.id, workflow_id, current.draft)
    errors += await header_secrets.missing_issues(db, user_id=current_user.id, workflow_id=workflow_id,
                                                  spec=current.draft)
    if errors:
        raise publish_invalid(errors)
    workflow = await publish_workflow(current_user.id, workflow_id, draft_rev)
    logger.info("workflow_published", "Workflow published", workflow_id=workflow_id,
                live_version_no=workflow.liveVersionNo)
    await sync_workflow_trigger(db, current_user.id, workflow)
    workflow = await sync_workflow_schedule(db, current_user.id, workflow)
    try:
        await header_secrets.prune(db, user_id=current_user.id, workflow_id=workflow_id,
                                   keep=[workflow.draft, workflow.spec])
        await db.commit()
    except UserSecretsError:
        await db.rollback()  # left for the next Publish; nothing refers to them
        logger.warning("workflow_header_secrets_prune_failed", "Unused secret header values not deleted",
                       workflow_id=workflow_id)
    return _masked((await attach_last_runs(db, current_user.id, [workflow]))[0])


@router.post("/{user_id}/{workflow_id}/draft/reset", response_model=WorkflowOut, status_code=status.HTTP_200_OK)
async def reset_my_workflow_draft(
    user_id: str,
    payload: WorkflowPublish,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """Discard the draft's unpublished changes: the live version becomes the
    draft again (new ``draftRev``). Only if the draft is still at ``draftRev``
    — exactly the changes the user saw — else 409 ``stale_draft``; 409
    ``nothing_live`` for a workflow never published. Nothing live changes, so
    the schedule and trigger are left alone."""
    set_context(user_id=user_id)
    workflow = await _migrated(
        db, current_user.id, await reset_workflow_draft(current_user.id, workflow_id, payload.draftRev))
    logger.info("workflow_draft_reset", "Workflow draft changes discarded",
                workflow_id=workflow_id, draft_rev=workflow.draftRev)
    workflows = await attach_schedules(db, current_user.id, [workflow])
    return (await attach_last_runs(db, current_user.id, workflows))[0]


@router.put("/{user_id}/{workflow_id}/notify", response_model=WorkflowNotify, status_code=status.HTTP_200_OK)
async def set_my_workflow_notify(
    user_id: str,
    payload: WorkflowNotify,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
) -> WorkflowNotify:
    """Store "Notify me" (never / needs_me / every_run, + email). Not part of the
    spec, so not versioned and not behind Publish; delivery is plan 04's."""
    set_context(user_id=user_id)
    return await set_workflow_notify(current_user.id, workflow_id, payload)


@router.post("/{user_id}/{workflow_id}/save", response_model=WorkflowOut, status_code=status.HTTP_200_OK)
async def keep_my_workflow(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """Keep a workflow the Workflow builder agent drafted (plan 50 R10): its
    status becomes active, so the list and sidebar show it. Nothing is
    published; the draft keeps its revision. Idempotent for a kept workflow;
    404 for a workflow that is not the caller's."""
    set_context(user_id=user_id)
    workflow = await keep_workflow(current_user.id, workflow_id)
    logger.info("workflow_kept", "Agent draft kept", workflow_id=workflow_id)
    return (await attach_last_runs(db, current_user.id, [workflow]))[0]


@router.post("/{user_id}/{workflow_id}/discard", status_code=status.HTTP_204_NO_CONTENT)
async def discard_my_workflow(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Discard an unsaved draft the agent or a template made (plan 50 R10).

    Only ``origin`` agent/template, ``status`` draft and never published — the
    agents service checks that atomically and answers 409
    ``not_discardable`` otherwise (use DELETE for a real workflow); 404 for a
    workflow that is not the caller's. Its test runs, schedule and trigger
    are then removed here, as for a delete.
    """
    set_context(user_id=user_id)
    await discard_workflow(current_user.id, workflow_id)
    await forget_workflow(db, current_user.id, workflow_id)
    await delete_workflow_schedule(db, current_user.id, workflow_id)
    await delete_workflow_trigger(db, current_user.id, workflow_id)
    await _remove_header_secrets(db, current_user.id, workflow_id)
    removed = await delete_runs_for_workflow(db, current_user.id, workflow_id)
    logger.info("workflow_discarded", "Agent draft discarded", workflow_id=workflow_id, runs_deleted=removed)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{user_id}/{workflow_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_workflow(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Delete the workflow upstream first, then its place in a group, its schedule and run history
    here: a failed upstream delete leaves both intact rather than orphan a
    workflow (a schedule left behind by a failure here is dropped by its next
    fire, which finds the workflow gone)."""
    set_context(user_id=user_id)
    await delete_workflow(current_user.id, workflow_id)
    await forget_workflow(db, current_user.id, workflow_id)
    await delete_workflow_schedule(db, current_user.id, workflow_id)
    await delete_workflow_trigger(db, current_user.id, workflow_id)
    await _remove_header_secrets(db, current_user.id, workflow_id)
    removed = await delete_runs_for_workflow(db, current_user.id, workflow_id)
    logger.info("workflow_deleted", "Workflow deleted", workflow_id=workflow_id, runs_deleted=removed)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _remove_header_secrets(db: AsyncSession, user_id: str, workflow_id: str) -> None:
    """Delete every secret header value of a deleted / discarded workflow."""
    await header_secrets.remove_workflow_secrets(db, user_id=user_id, workflow_id=workflow_id)
    await db.commit()


# ---------------------------------------------------------------------------
# A workflow's secret header values (write-only)
# ---------------------------------------------------------------------------
@router.put("/{user_id}/{workflow_id}/header-secrets", status_code=status.HTTP_204_NO_CONTENT)
async def put_my_workflow_header_secret(
    user_id: str,
    payload: WorkflowHeaderSecretWrite,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Store one ``fetch`` step's secret header value (write-only: never
    answered). The step must be a ``fetch`` step of the caller's draft and the
    header name secret-looking; the UI then sets the header to
    ``[saved secret]`` in the draft. 404 not the caller's workflow; 422
    ``not_secret_header`` / ``unknown_step``."""
    set_context(user_id=user_id)
    if not header_secrets.is_secret_name(payload.header):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail={
            "code": "not_secret_header", "message": "Only a secret-looking header's value is saved write-only."})
    workflow = await get_workflow(current_user.id, workflow_id)
    nodes = (workflow.draft or {}).get("nodes") or []
    if not any(isinstance(n, dict) and n.get("id") == payload.nodeId and n.get("kind") == "fetch" for n in nodes):
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, detail={
            "code": "unknown_step", "message": "That HTTP request step is not in this workflow."})
    try:
        await header_secrets.store_value(db, user_id=current_user.id, workflow_id=workflow_id,
                                         node_id=payload.nodeId, header=payload.header, value=payload.value)
        await db.commit()
    except UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    logger.info("workflow_header_secret_saved", "Workflow header value saved", workflow_id=workflow_id,
                node_id=payload.nodeId)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/{user_id}/{workflow_id}/header-secrets", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_workflow_header_secret(
    user_id: str,
    workflow_id: str = WorkflowId,
    node_id: str = Query(..., alias="nodeId", pattern=r"^[A-Za-z][A-Za-z0-9_-]{0,63}$"),
    header: str = Query(..., pattern=r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$"),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> Response:
    """Remove one step's stored header value (204 whether or not it had one).
    The live version may still refer to it: its step then fails until the
    value is entered again and published."""
    set_context(user_id=user_id)
    await get_workflow(current_user.id, workflow_id)  # 404 when not the caller's
    try:
        await header_secrets.remove_value(db, user_id=current_user.id, workflow_id=workflow_id,
                                          node_id=node_id, header=header)
        await db.commit()
    except UserSecretsError as exc:
        await db.rollback()
        raise exc.to_http() from exc
    logger.info("workflow_header_secret_removed", "Workflow header value removed", workflow_id=workflow_id,
                node_id=node_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# A workflow's version history (proxied)
# ---------------------------------------------------------------------------
@router.get(
    "/{user_id}/{workflow_id}/versions",
    response_model=WorkflowVersionPage,
    status_code=status.HTTP_200_OK,
)
async def list_my_workflow_versions(
    user_id: str,
    workflow_id: str = WorkflowId,
    limit: int = Query(50, ge=1, le=100),
    before: int | None = Query(None, ge=1, le=1_000_000),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
) -> WorkflowVersionPage:
    """The workflow's kept versions, newest first; pass ``nextBefore`` back as
    ``?before=`` for older ones."""
    set_context(user_id=user_id)
    return await list_workflow_versions(current_user.id, workflow_id, limit=limit, before=before)


@router.get(
    "/{user_id}/{workflow_id}/versions/{version_no}",
    response_model=WorkflowVersionDetailOut,
    status_code=status.HTTP_200_OK,
)
async def get_my_workflow_version(
    user_id: str,
    workflow_id: str = WorkflowId,
    version_no: int = VersionNo,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
) -> WorkflowVersionDetailOut:
    """One kept version with its whole spec (the History panel's diff and preview)."""
    set_context(user_id=user_id)
    version = await get_workflow_version(current_user.id, workflow_id, version_no)
    return version.model_copy(update={"spec": header_secrets.mask_spec(version.spec)})


@router.post(
    "/{user_id}/{workflow_id}/versions/{version_no}/restore",
    response_model=WorkflowOut,
    status_code=status.HTTP_200_OK,
)
async def restore_my_workflow_version(
    user_id: str,
    workflow_id: str = WorkflowId,
    version_no: int = VersionNo,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowOut:
    """Copy an old version into the draft (new ``draftRev``) — not live until
    Publish, so the schedule is left alone. The answer is the workflow as the
    GET returns it."""
    set_context(user_id=user_id)
    workflow = await _migrated(db, current_user.id, await restore_workflow_version(current_user.id, workflow_id, version_no))
    logger.info(
        "workflow_version_restored", "Workflow version copied into the draft",
        workflow_id=workflow_id, restored_from=version_no, draft_rev=workflow.draftRev,
    )
    workflows = await attach_schedules(db, current_user.id, [workflow])
    return (await attach_last_runs(db, current_user.id, workflows))[0]


# ---------------------------------------------------------------------------
# A workflow's schedule (edited in the builder; only paused/resumed here)
# ---------------------------------------------------------------------------
@router.post(
    "/{user_id}/{workflow_id}/schedule/pause",
    response_model=WorkflowScheduleOut,
    status_code=status.HTTP_200_OK,
)
async def pause_my_workflow_schedule(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowScheduleOut:
    """Stop the schedule firing until resumed; 404 when the workflow has none.
    A re-save of the workflow keeps it paused."""
    set_context(user_id=user_id)
    return await set_schedule_paused(db, current_user.id, workflow_id, paused=True)


@router.post(
    "/{user_id}/{workflow_id}/schedule/resume",
    response_model=WorkflowScheduleOut,
    status_code=status.HTTP_200_OK,
)
async def resume_my_workflow_schedule(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowScheduleOut:
    """Fire on schedule again from the next future slot (missed ones are
    skipped); a one-off whose moment has passed comes back ``finished``."""
    set_context(user_id=user_id)
    return await set_schedule_paused(db, current_user.id, workflow_id, paused=False)


# ---------------------------------------------------------------------------
# Runs of one workflow
# ---------------------------------------------------------------------------
@router.post(
    "/{user_id}/{workflow_id}/runs",
    response_model=WorkflowRunStarted,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_my_workflow_run(
    user_id: str,
    payload: WorkflowRunStart,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_run_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunStarted:
    """Start a run of the **live** version in the background; follow it on its event stream.

    409 ``{code: "not_live"}`` before the first Publish (a draft never runs);
    409 while the workflow already has a live (queued, running or waiting) run;
    429 past the per-user cap on runs in progress.
    """
    set_context(user_id=user_id)
    run = await start_workflow_run(db, current_user.id, workflow_id, payload.inputs)
    await launch_or_fail(run.id)
    return WorkflowRunStarted(runId=run.id)


@router.get("/{user_id}/{workflow_id}/runs", response_model=WorkflowRunPage, status_code=status.HTTP_200_OK)
async def list_my_workflow_runs(
    user_id: str,
    workflow_id: str = WorkflowId,
    cursor: str | None = Query(None, max_length=512),
    mode: WorkflowRunMode | None = Query(None),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunPage:
    """The workflow's runs, newest first; pass ``nextCursor`` back for more.
    ``?mode=live`` / ``?mode=test`` keeps one kind (default: both)."""
    set_context(user_id=user_id)
    return await list_runs(db, current_user.id, workflow_id, cursor, mode)


# ---------------------------------------------------------------------------
# Test runs and pinned outputs (plan 50 §3.4, R7)
# ---------------------------------------------------------------------------
@router.post(
    "/{user_id}/{workflow_id}/test-runs",
    response_model=WorkflowRunStarted,
    status_code=status.HTTP_202_ACCEPTED,
)
async def start_my_workflow_test_run(
    user_id: str,
    payload: WorkflowTestRunStart,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_run_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunStarted:
    """Test the current **draft** in the background; follow it on its event stream.

    Pinned outputs stand in for their steps; kept variables are read, never
    written. 422 ``draft_invalid`` (with ``errors``); 409 ``missing_upstream``
    / ``upstream_changed`` / ``step_not_reached`` / ``unknown_step`` /
    ``start_in_parallel_path`` (with ``nodeIds``), ``run_not_finished`` /
    ``run_not_forkable``, ``test_run_in_progress``; 404 an unknown workflow or
    fork run; 429 past the per-user cap on runs in progress.
    """
    set_context(user_id=user_id)
    run = await start_workflow_test_run(
        db, current_user.id, workflow_id, payload.inputs,
        start_at=payload.startAt, stop_at=payload.stopAt, fork_from_run_id=payload.forkFromRunId,
    )
    await launch_or_fail(run.id)
    return WorkflowRunStarted(runId=run.id)


@router.get(
    "/{user_id}/{workflow_id}/test-snapshots/{snapshot_id}",
    response_model=WorkflowTestSnapshotOut,
    status_code=status.HTTP_200_OK,
)
async def get_my_workflow_test_snapshot(
    user_id: str,
    workflow_id: str = WorkflowId,
    snapshot_id: str = SnapshotId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
) -> WorkflowTestSnapshotOut:
    """The draft snapshot a test run ran (its ``testSnapshotId``): the graph to draw it on."""
    set_context(user_id=user_id)
    snapshot = await get_test_snapshot(current_user.id, workflow_id, snapshot_id)
    return snapshot.model_copy(update={"spec": header_secrets.mask_spec(snapshot.spec)})


@router.get("/{user_id}/{workflow_id}/pins", response_model=WorkflowPinList, status_code=status.HTTP_200_OK)
async def list_my_workflow_pins(
    user_id: str,
    workflow_id: str = WorkflowId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
) -> WorkflowPinList:
    """Every pinned output of the workflow."""
    set_context(user_id=user_id)
    return await list_pins(current_user.id, workflow_id)


@router.get(
    "/{user_id}/{workflow_id}/pins/{node_id}", response_model=WorkflowPinOut, status_code=status.HTTP_200_OK
)
async def get_my_workflow_pin(
    user_id: str,
    workflow_id: str = WorkflowId,
    node_id: str = NodeId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
) -> WorkflowPinOut:
    """One step's pinned output (404 when it has none)."""
    set_context(user_id=user_id)
    return await get_pin(current_user.id, workflow_id, node_id)


@router.put(
    "/{user_id}/{workflow_id}/pins/{node_id}", response_model=WorkflowPinOut, status_code=status.HTTP_200_OK
)
async def put_my_workflow_pin(
    user_id: str,
    payload: WorkflowPinWrite,
    workflow_id: str = WorkflowId,
    node_id: str = NodeId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
) -> WorkflowPinOut:
    """Pin a step's output (any JSON, ≤ 64 KiB) for test runs. 422 for a body
    too large, or ``{code}`` ``unknown_step`` / ``pin_unsupported`` (a step
    that picks a path)."""
    set_context(user_id=user_id)
    pin = await put_pin(current_user.id, workflow_id, node_id, payload.output, payload.sourceRunId)
    logger.info("workflow_pin_set", "Workflow step output pinned", workflow_id=workflow_id, node_id=node_id,
                from_run=payload.sourceRunId is not None)
    return pin


@router.delete("/{user_id}/{workflow_id}/pins/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_workflow_pin(
    user_id: str,
    workflow_id: str = WorkflowId,
    node_id: str = NodeId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
) -> Response:
    """Unpin a step (204 whether or not it had a pin)."""
    set_context(user_id=user_id)
    await delete_pin(current_user.id, workflow_id, node_id)
    logger.info("workflow_pin_cleared", "Workflow step output unpinned", workflow_id=workflow_id, node_id=node_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# One run
# ---------------------------------------------------------------------------
async def _owned_run(db: AsyncSession, user: AuthUser, run_id: str):
    run = await get_run_for_user(db, user.id, run_id)
    if run is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=_RUN_NOT_FOUND)
    return run


@runs_router.get("/{user_id}/{run_id}", response_model=WorkflowRunDetail, status_code=status.HTTP_200_OK)
async def get_my_workflow_run(
    user_id: str,
    run_id: str = RunId,
    after_seq: int = Query(0, ge=0),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunDetail:
    """The run, its inputs and its events (oldest first, paged past 5000)."""
    set_context(user_id=user_id)
    run = await _owned_run(db, current_user, run_id)
    return await get_run_detail(db, run, after_seq)


@runs_router.get("/{user_id}/{run_id}/events/stream", status_code=status.HTTP_200_OK)
async def stream_my_workflow_run(
    user_id: str,
    run_id: str = RunId,
    after_seq: int | None = Query(None, ge=0),
    last_event_id: str | None = Header(None, alias="Last-Event-ID", max_length=20),
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(workflow_read_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    """Server-sent events: the run's status, its events after ``after_seq``
    (or the ``Last-Event-ID`` a reconnecting ``EventSource`` sends), then the
    live tail until the run ends or pauses for an approval.

    Frames: ``{"type":"status","run":{…}}`` and
    ``{"type":"event","event":{seq,type,nodeId,executionId,parentExecutionId,payload,createdAt}}``
    (with ``id: <seq>``); ``: keep-alive`` comments while idle.
    """
    set_context(user_id=user_id)
    await _owned_run(db, current_user, run_id)
    # Nothing else is read on this session: give its connection back before a
    # stream that may stay open for minutes.
    await db.close()
    start = after_seq
    if start is None:
        start = int(last_event_id) if last_event_id and last_event_id.isdigit() else 0
    return StreamingResponse(
        stream_run_events(run_id, start),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@runs_router.post("/{user_id}/{run_id}/resume", response_model=WorkflowRunOut, status_code=status.HTTP_202_ACCEPTED)
async def resume_my_workflow_run(
    user_id: str,
    payload: WorkflowRunResume,
    run_id: str = RunId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_run_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunOut:
    """Approve or reject the approval a ``waiting`` run is paused on (409 when
    it is not waiting); the run streams again on its event stream."""
    set_context(user_id=user_id)
    run = await _owned_run(db, current_user, run_id)
    run = await resume_workflow_run(db, run, payload.decision, payload.comment)
    resume = {"decision": payload.decision, **({"comment": payload.comment} if payload.comment else {})}
    await launch_or_fail(run.id, resume)
    return run_out(run)


@runs_router.post("/{user_id}/{run_id}/cancel", response_model=WorkflowRunOut, status_code=status.HTTP_200_OK)
async def cancel_my_workflow_run(
    user_id: str,
    run_id: str = RunId,
    current_user: AuthUser = Depends(validate_userId),
    _: None = Depends(require_csrf_protection),
    __: None = Depends(workflow_mutate_rate_limit),
    db: AsyncSession = Depends(get_db),
) -> WorkflowRunOut:
    """Cancel a queued, running or waiting run; a finished run is returned as is."""
    set_context(user_id=user_id)
    run = await _owned_run(db, current_user, run_id)
    run = await cancel_workflow_run(run)
    logger.info("workflow_run_cancel_requested", "Workflow run cancel requested", run_id=run_id, status=run.status)
    return run_out(run)
