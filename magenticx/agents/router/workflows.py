"""Workflow endpoints: the node catalogue, validation, CRUD and the run stream.

Internal-caller only (``require_internal_caller``): the bridge proxies these
and owns the session, CSRF and rate-limit checks, exactly like the custom-agent
routes. Handlers are thin over ``utils.workflows``.

Route order matters: the fixed paths (``/workflows/catalog``,
``/workflows/validate``, ``/workflows/runs/stream``) are declared before the
``/workflows/{owner_user_id}`` family so they are never read as an owner id.

Draft vs live (plan 50 §3.4): create stores a draft with nothing live;
``PUT …/draft`` autosaves it (compare-and-set on ``draft_rev``, no version);
``POST …/publish`` strict-validates it and makes it the live version — what
runs use; ``POST …/draft/reset`` discards the draft's unpublished changes
(the live version becomes the draft again, compare-and-set too). History
(``…/{workflow_id}/versions``): the kept versions newest first, one
version's spec, and restore — which copies a version into the draft (not
live until Publish).

Agent drafts (plan 50 R10): a workflow an agent builds in a chat is a row with
``origin='agent'``, ``status='draft'``, hidden from the list. ``POST …/save``
keeps it (``status`` active, listed; nothing published), and so does
publishing it, which is what the user's approval in the chat does; ``POST …/discard``
deletes an unsaved, never-published agent or template draft (409
``not_discardable`` for anything else). Unkept agent drafts are swept after
30 days.

Test runs (plan 50 §3.4, R7): ``POST …/test-snapshots`` copies the current
draft into an immutable snapshot (422 ``draft_invalid`` when it does not
validate); ``…/pins`` (list) and ``…/pins/{node_id}`` (get / put / delete)
hold the pinned outputs; ``POST /workflows/runs/check`` runs every up-front
check of a run without running it, so the bridge can refuse a test run (409
with ``code`` + ``nodeIds``) before it records one.

A refused write is a 422 whose ``detail`` is
``{message, errors: [{nodeId, path, message, severity}]}`` (publish adds
``code: "publish_invalid"``); a lost draft compare-and-set is a 409 with
``{code: "stale_draft", message, draftRev}``; another user's workflow is a
404, indistinguishable from a missing one.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response, status
from fastapi.responses import JSONResponse, StreamingResponse

from core.logging import get_logger, set_context
from core.security.internal_trust import require_internal_caller
from harness.agui.keepalive import with_keepalive
from harness.checkpointer import has_checkpointer_initialized
from harness.models.credentials import bind_request_credentials
from harness.workflows.catalog import node_catalog, owner_tool_catalog, tool_catalog
from harness.workflows.header_secrets import bind_request_header_secrets
from harness.workflows.runner import RunRefused
from harness.workflows.store import NothingLive, StaleDraft
from harness.workflows.validator import ValidationIssue
from schema.workflows import (
    OWNER_ID_PATTERN,
    SNAPSHOT_ID_PATTERN,
    STEP_ID_PATTERN,
    WORKFLOW_ID_PATTERN,
    WorkflowCatalog,
    WorkflowCreate,
    WorkflowDetail,
    WorkflowDraftSaved,
    WorkflowDraftWrite,
    WorkflowIssueOut,
    WorkflowNotify,
    WorkflowPinList,
    WorkflowPinOut,
    WorkflowPinWrite,
    WorkflowPublish,
    WorkflowRunRequest,
    WorkflowSummary,
    WorkflowTestSnapshotCreate,
    WorkflowTestSnapshotOut,
    WorkflowTools,
    WorkflowToolsRequest,
    WorkflowValidation,
    WorkflowVersionDetail,
    WorkflowVersionPage,
    WorkflowWrite,
)
from utils.workflows import (
    DraftNotDiscardable,
    DraftNotRunnable,
    PinRefused,
    WorkflowNotFound,
    check_workflow_run,
    create_test_snapshot,
    create_workflow,
    delete_pin,
    delete_workflow,
    discard_workflow,
    get_pin,
    get_test_snapshot,
    get_workflow,
    get_workflow_version,
    keep_workflow,
    list_pins,
    list_workflow_versions,
    list_workflows,
    open_workflow_run,
    publish_workflow,
    put_pin,
    reset_workflow_draft,
    restore_workflow_version,
    save_workflow_draft,
    set_workflow_notify,
    validate_workflow,
)

logger = get_logger(__name__)

router = APIRouter(dependencies=[Depends(require_internal_caller)])

OwnerId = Path(pattern=OWNER_ID_PATTERN)
WorkflowId = Path(pattern=WORKFLOW_ID_PATTERN)
VersionNo = Path(ge=1, le=1_000_000)
SnapshotId = Path(pattern=SNAPSHOT_ID_PATTERN)
StepId = Path(pattern=STEP_ID_PATTERN)


def _issues(issues: list[ValidationIssue]) -> list[WorkflowIssueOut]:
    return [
        WorkflowIssueOut(node_id=i.node_id, path=i.path, message=i.message, severity=i.severity) for i in issues
    ]


def _invalid(
    issues: list[ValidationIssue], message: str = "The workflow is invalid.", code: str | None = None
) -> JSONResponse:
    """422 with every issue, so the builder can mark each node."""
    detail: dict = {"message": message, "errors": [issue.as_dict() for issue in issues]}
    if code is not None:
        detail["code"] = code
    return JSONResponse(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, content={"detail": detail})


def _stale(exc: StaleDraft) -> JSONResponse:
    """409 when the draft moved on: the editor reloads (its revision is ``draftRev``)."""
    return JSONResponse(
        status_code=status.HTTP_409_CONFLICT,
        content={"detail": {
            "code": "stale_draft",
            "message": "This workflow was changed somewhere else. Reload to see the latest draft.",
            "draftRev": exc.current_rev,
        }},
    )


def _not_found() -> HTTPException:
    return HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Unknown workflow.")


@router.get("/workflows/catalog", response_model=WorkflowCatalog)
async def workflow_catalog() -> WorkflowCatalog:
    """Every node kind with its label, group, branches and config JSON Schema."""
    return WorkflowCatalog(kinds=node_catalog())


@router.get("/workflows/tools", response_model=WorkflowTools)
async def workflow_tools() -> WorkflowTools:
    """The native tools a Tool step may call, each with its input JSON Schema."""
    return WorkflowTools.model_validate(tool_catalog())


@router.post("/workflows/tools", response_model=WorkflowTools)
async def owner_workflow_tools(req: WorkflowToolsRequest) -> WorkflowTools:
    """The tools a Tool step of ``owner_user_id`` may call: the native ones and
    the tools of the owner's MCP servers (``mcp_access``, from the bridge; never
    logged or stored). A server that is down only costs its own tools."""
    set_context(user_id=req.owner_user_id)
    catalog = await owner_tool_catalog(req.owner_user_id, req.mcp_access)
    logger.info("workflow_tools_listed", "Listed a Tool step's tools",
                tool_count=len(catalog["tools"]), mcp_available=catalog["mcpAvailable"],
                servers=len(catalog["servers"]))
    return WorkflowTools.model_validate(catalog)


@router.post("/workflows/validate", response_model=WorkflowValidation)
async def validate_workflow_spec(
    payload: WorkflowWrite, strict: bool = Query(default=False)
) -> WorkflowValidation:
    """Dry run: every problem with a spec, nothing written. ``strict`` adds
    Publish's rules; ``ok`` is false only when an error (not a warning) remains."""
    spec, issues = validate_workflow(payload.spec, strict=strict)
    return WorkflowValidation(ok=spec is not None, errors=_issues(issues))


@router.post(
    "/workflows/runs/stream",
    dependencies=[Depends(bind_request_credentials), Depends(bind_request_header_secrets)],
)
async def stream_workflow_run(req: WorkflowRunRequest):
    """Start (or resume) a run and stream it as AG-UI SSE.

    Refusals happen before the stream opens: 404 unknown workflow/version,
    409 thread already used / nothing to resume, 413/422 bad inputs, 503 when
    the checkpointer is not wired yet. Its LLM steps run on the owner's keys from
    ``X-Provider-Credentials`` (a run with no LLM step needs none); its fetch
    steps' secret header values come in ``X-Workflow-Header-Secrets``, bound
    for this request only (``harness/workflows/header_secrets.py``).
    """
    set_context(user_id=req.owner_user_id, thread_id=req.thread_id)
    if not has_checkpointer_initialized():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Checkpointer is not ready.")
    try:
        prepared = await open_workflow_run(req)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except RunRefused as exc:
        return JSONResponse(status_code=exc.status, content={"detail": exc.detail()})
    # A keepalive while a step is silent, so the bridge never times out a working run.
    return StreamingResponse(with_keepalive(prepared.stream()), media_type="text/event-stream")


@router.post("/workflows/runs/check", status_code=status.HTTP_204_NO_CONTENT)
async def check_workflow_run_request(req: WorkflowRunRequest):
    """Every check :func:`stream_workflow_run` makes before it streams, nothing
    run — 204, or the same refusal (404 / 409 with ``code`` + ``nodeIds`` /
    413 / 422 / 503)."""
    set_context(user_id=req.owner_user_id, thread_id=req.thread_id)
    if not has_checkpointer_initialized():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Checkpointer is not ready.")
    try:
        await check_workflow_run(req)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except RunRefused as exc:
        return JSONResponse(status_code=exc.status, content={"detail": exc.detail()})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/workflows/{owner_user_id}", response_model=list[WorkflowSummary])
async def list_owner_workflows(
    owner_user_id: str = OwnerId,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10_000),
) -> list[WorkflowSummary]:
    """One page of the owner's workflows, most recently changed first: drafts
    included, but for what an agent is still building, each with ``unpublished_changes``."""
    return [WorkflowSummary(**row) for row in await list_workflows(owner_user_id, limit=limit, offset=offset)]


@router.post("/workflows/{owner_user_id}", response_model=WorkflowDetail, status_code=status.HTTP_201_CREATED)
async def create_owner_workflow(payload: WorkflowCreate, owner_user_id: str = OwnerId):
    """Store a new workflow as a draft — no version, nothing live until Publish."""
    detail, issues = await create_workflow(owner_user_id, payload.spec, origin=payload.origin)
    if detail is None:
        return _invalid(issues)
    return WorkflowDetail(**detail)


@router.get("/workflows/{owner_user_id}/{workflow_id}", response_model=WorkflowDetail)
async def get_owner_workflow(owner_user_id: str = OwnerId, workflow_id: str = WorkflowId) -> WorkflowDetail:
    """One workflow: its draft, its live version's spec and the draft/live pointers."""
    try:
        return WorkflowDetail(**await get_workflow(owner_user_id, workflow_id))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.put("/workflows/{owner_user_id}/{workflow_id}/draft", response_model=WorkflowDraftSaved)
async def save_owner_workflow_draft(
    payload: WorkflowDraftWrite, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
):
    """Autosave the draft (409 when ``draft_rev`` is stale). The draft may be
    invalid: its issues come back, nothing is versioned and nothing live changes."""
    try:
        saved, refused = await save_workflow_draft(owner_user_id, workflow_id, payload.spec, draft_rev=payload.draft_rev)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except StaleDraft as exc:
        return _stale(exc)
    if saved is None:
        return _invalid(refused, "The draft can't be stored.")
    return WorkflowDraftSaved(draft_rev=saved["draft_rev"], updated_at=saved["updated_at"], issues=_issues(saved["issues"]))


@router.post("/workflows/{owner_user_id}/{workflow_id}/publish", response_model=WorkflowDetail)
async def publish_owner_workflow(
    payload: WorkflowPublish, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
):
    """Strict-validate the draft and make it the live version (422 with every
    issue; 409 when ``draft_rev`` is stale)."""
    try:
        detail, issues = await publish_workflow(owner_user_id, workflow_id, draft_rev=payload.draft_rev)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except StaleDraft as exc:
        return _stale(exc)
    if detail is None:
        return _invalid(issues, "Fix these issues before publishing.", code="publish_invalid")
    return WorkflowDetail(**detail)


@router.post("/workflows/{owner_user_id}/{workflow_id}/draft/reset", response_model=WorkflowDetail)
async def reset_owner_workflow_draft(
    payload: WorkflowPublish, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
):
    """Discard the draft's unpublished changes: the live version becomes the
    draft again (409 ``stale_draft`` when ``draft_rev`` moved on; 409
    ``nothing_live`` when it was never published). Nothing live changes."""
    try:
        return WorkflowDetail(**await reset_workflow_draft(owner_user_id, workflow_id, draft_rev=payload.draft_rev))
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except StaleDraft as exc:
        return _stale(exc)
    except NothingLive as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={
            "code": "nothing_live",
            "message": "This workflow was never published, so there is no version to go back to.",
        }) from exc


@router.put("/workflows/{owner_user_id}/{workflow_id}/notify", response_model=WorkflowNotify)
async def set_owner_workflow_notify(
    payload: WorkflowNotify, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
) -> WorkflowNotify:
    """Store the "Notify me" preference (not versioned: it is about the owner, not the graph)."""
    try:
        return WorkflowNotify(**await set_workflow_notify(owner_user_id, workflow_id, payload.model_dump()))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.post("/workflows/{owner_user_id}/{workflow_id}/save", response_model=WorkflowDetail)
async def keep_owner_workflow(owner_user_id: str = OwnerId, workflow_id: str = WorkflowId) -> WorkflowDetail:
    """Save a draft workflow (``status`` active): it is listed from now on; nothing is published."""
    try:
        return WorkflowDetail(**await keep_workflow(owner_user_id, workflow_id))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.post("/workflows/{owner_user_id}/{workflow_id}/discard", status_code=status.HTTP_204_NO_CONTENT)
async def discard_owner_workflow(owner_user_id: str = OwnerId, workflow_id: str = WorkflowId) -> Response:
    """Delete an unsaved, never-published agent or template draft (409 ``not_discardable`` otherwise)."""
    try:
        await discard_workflow(owner_user_id, workflow_id)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except DraftNotDiscardable as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail={
            "code": "not_discardable",
            "message": "Only an unsaved draft that was never published can be discarded.",
        }) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/workflows/{owner_user_id}/{workflow_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_owner_workflow(owner_user_id: str = OwnerId, workflow_id: str = WorkflowId) -> Response:
    """Delete a workflow with its versions and persisted state."""
    try:
        await delete_workflow(owner_user_id, workflow_id)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# -- history -----------------------------------------------------------------------


@router.get("/workflows/{owner_user_id}/{workflow_id}/versions", response_model=WorkflowVersionPage)
async def list_owner_workflow_versions(
    owner_user_id: str = OwnerId,
    workflow_id: str = WorkflowId,
    limit: int = Query(default=50, ge=1, le=100),
    before: int | None = Query(default=None, ge=1, le=1_000_000),
) -> WorkflowVersionPage:
    """The workflow's kept versions, newest first, each with a short summary."""
    try:
        page = await list_workflow_versions(owner_user_id, workflow_id, limit=limit, before=before)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    return WorkflowVersionPage(**page)


@router.get("/workflows/{owner_user_id}/{workflow_id}/versions/{version_no}", response_model=WorkflowVersionDetail)
async def get_owner_workflow_version(
    owner_user_id: str = OwnerId,
    workflow_id: str = WorkflowId,
    version_no: int = VersionNo,
) -> WorkflowVersionDetail:
    """One kept version with its whole spec (for a diff or a preview)."""
    try:
        return WorkflowVersionDetail(**await get_workflow_version(owner_user_id, workflow_id, version_no))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.post(
    "/workflows/{owner_user_id}/{workflow_id}/versions/{version_no}/restore",
    response_model=WorkflowDetail,
)
async def restore_owner_workflow_version(
    owner_user_id: str = OwnerId,
    workflow_id: str = WorkflowId,
    version_no: int = VersionNo,
) -> WorkflowDetail:
    """Copy version ``version_no`` into the draft (not live until Publish).

    The answer is the workflow with the restored draft and its new
    ``draft_rev``; nothing is validated here — Publish does that.
    """
    try:
        return WorkflowDetail(**await restore_workflow_version(owner_user_id, workflow_id, version_no))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


# -- test runs: snapshots and pins (plan 50 §3.4, R7) -------------------------------


@router.post(
    "/workflows/{owner_user_id}/{workflow_id}/test-snapshots",
    response_model=WorkflowTestSnapshotOut,
    status_code=status.HTTP_201_CREATED,
)
async def create_owner_test_snapshot(
    payload: WorkflowTestSnapshotCreate, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
):
    """Copy the current draft (or the given ``spec``) into an immutable snapshot a test run executes.

    422 ``{code: "draft_invalid", message, errors}`` when the draft does not
    validate; the workflow's snapshots older than 14 days that ``keep_ids``
    does not name are pruned.
    """
    try:
        return WorkflowTestSnapshotOut(**await create_test_snapshot(owner_user_id, workflow_id, payload.keep_ids, payload.spec))
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except DraftNotRunnable as exc:
        return _invalid(exc.issues, "Fix these issues before a test run.", code="draft_invalid")


@router.get(
    "/workflows/{owner_user_id}/{workflow_id}/test-snapshots/{snapshot_id}",
    response_model=WorkflowTestSnapshotOut,
)
async def get_owner_test_snapshot(
    owner_user_id: str = OwnerId, workflow_id: str = WorkflowId, snapshot_id: str = SnapshotId
) -> WorkflowTestSnapshotOut:
    """One test snapshot with its spec (the graph a test run ran)."""
    try:
        return WorkflowTestSnapshotOut(**await get_test_snapshot(owner_user_id, workflow_id, snapshot_id))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.get("/workflows/{owner_user_id}/{workflow_id}/pins", response_model=WorkflowPinList)
async def list_owner_pins(owner_user_id: str = OwnerId, workflow_id: str = WorkflowId) -> WorkflowPinList:
    """Every pinned output of the workflow."""
    try:
        return WorkflowPinList(items=[WorkflowPinOut(**row) for row in await list_pins(owner_user_id, workflow_id)])
    except WorkflowNotFound as exc:
        raise _not_found() from exc


@router.get("/workflows/{owner_user_id}/{workflow_id}/pins/{node_id}", response_model=WorkflowPinOut)
async def get_owner_pin(
    owner_user_id: str = OwnerId, workflow_id: str = WorkflowId, node_id: str = StepId
) -> WorkflowPinOut:
    """One step's pinned output (404 when the step has none)."""
    try:
        row = await get_pin(owner_user_id, workflow_id, node_id)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="This step has no pinned output.")
    return WorkflowPinOut(**row)


@router.put("/workflows/{owner_user_id}/{workflow_id}/pins/{node_id}", response_model=WorkflowPinOut)
async def put_owner_pin(
    payload: WorkflowPinWrite, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId, node_id: str = StepId
):
    """Pin a step's output (typed, or taken from a run). 422 ``{code, message}``:
    ``pin_too_large`` (> 64 KiB), ``unknown_step``, ``pin_unsupported`` (a branching kind)."""
    try:
        row = await put_pin(owner_user_id, workflow_id, node_id, payload.output, payload.source_run_id)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except PinRefused as exc:
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content={"detail": {"code": exc.code, "message": exc.message}},
        )
    return WorkflowPinOut(**row)


@router.delete("/workflows/{owner_user_id}/{workflow_id}/pins/{node_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_owner_pin(
    owner_user_id: str = OwnerId, workflow_id: str = WorkflowId, node_id: str = StepId
) -> Response:
    """Unpin a step (204 whether or not it had a pin)."""
    try:
        await delete_pin(owner_user_id, workflow_id, node_id)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)
