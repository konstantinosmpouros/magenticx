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
runs use. History (``…/{workflow_id}/versions``): the kept versions newest
first, one version's spec, and restore — which copies a version into the
draft (not live until Publish).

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
from harness.workflows.catalog import node_catalog, tool_catalog
from harness.workflows.runner import RunRefused
from harness.workflows.store import StaleDraft
from harness.workflows.validator import ValidationIssue
from schema.workflows import (
    OWNER_ID_PATTERN,
    WORKFLOW_ID_PATTERN,
    WorkflowCatalog,
    WorkflowCreate,
    WorkflowDetail,
    WorkflowDraftSaved,
    WorkflowDraftWrite,
    WorkflowIssueOut,
    WorkflowNotify,
    WorkflowPublish,
    WorkflowRunRequest,
    WorkflowSummary,
    WorkflowTools,
    WorkflowValidation,
    WorkflowVersionDetail,
    WorkflowVersionPage,
    WorkflowWrite,
)
from utils.workflows import (
    WorkflowNotFound,
    create_workflow,
    delete_workflow,
    get_workflow,
    get_workflow_version,
    list_workflow_versions,
    list_workflows,
    open_workflow_run,
    publish_workflow,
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
    """The tools a Tool step may call, each with its input JSON Schema."""
    return WorkflowTools.model_validate(tool_catalog())


@router.post("/workflows/validate", response_model=WorkflowValidation)
async def validate_workflow_spec(
    payload: WorkflowWrite, strict: bool = Query(default=False)
) -> WorkflowValidation:
    """Dry run: every problem with a spec, nothing written. ``strict`` adds
    Publish's rules; ``ok`` is false only when an error (not a warning) remains."""
    spec, issues = validate_workflow(payload.spec, strict=strict)
    return WorkflowValidation(ok=spec is not None, errors=_issues(issues))


@router.post("/workflows/runs/stream", dependencies=[Depends(bind_request_credentials)])
async def stream_workflow_run(req: WorkflowRunRequest):
    """Start (or resume) a run and stream it as AG-UI SSE.

    Refusals happen before the stream opens: 404 unknown workflow/version,
    409 thread already used / nothing to resume, 413/422 bad inputs, 503 when
    the checkpointer is not wired yet. Its LLM steps run on the owner's keys from
    ``X-Provider-Credentials`` (a run with no LLM step needs none).
    """
    set_context(user_id=req.owner_user_id, thread_id=req.thread_id)
    if not has_checkpointer_initialized():
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Checkpointer is not ready.")
    try:
        prepared = await open_workflow_run(req)
    except WorkflowNotFound as exc:
        raise _not_found() from exc
    except RunRefused as exc:
        return JSONResponse(status_code=exc.status, content={"detail": {"message": exc.message, "errors": exc.errors}})
    # A keepalive while a step is silent, so the bridge never times out a working run.
    return StreamingResponse(with_keepalive(prepared.stream()), media_type="text/event-stream")


@router.get("/workflows/{owner_user_id}", response_model=list[WorkflowSummary])
async def list_owner_workflows(
    owner_user_id: str = OwnerId,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0, le=10_000),
) -> list[WorkflowSummary]:
    """One page of the owner's workflows, most recently changed first."""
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


@router.put("/workflows/{owner_user_id}/{workflow_id}/notify", response_model=WorkflowNotify)
async def set_owner_workflow_notify(
    payload: WorkflowNotify, owner_user_id: str = OwnerId, workflow_id: str = WorkflowId
) -> WorkflowNotify:
    """Store the "Notify me" preference (not versioned: it is about the owner, not the graph)."""
    try:
        return WorkflowNotify(**await set_workflow_notify(owner_user_id, workflow_id, payload.model_dump()))
    except WorkflowNotFound as exc:
        raise _not_found() from exc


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
