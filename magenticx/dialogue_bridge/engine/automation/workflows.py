"""Workflow definitions (plan 38): a thin, validated proxy to the agents service.

The agents service owns workflow specs (``agent_runtime``) and the engine that
runs them; the bridge stores none of a definition. Every call here goes out
with the internal-trust headers, scoped to the **session's** user id as
``owner_user_id`` — the router has already tied the path user to the session,
so a caller can only ever reach their own workflows (someone else's id is a 404
from upstream, indistinguishable from a missing one).

Upstream 4xx answers that carry a meaningful reason (an invalid spec, a missing
workflow, a cap) are forwarded with their ``detail``; anything else becomes a
502/503 with a generic message. Every JSON body coming back is validated
against the bridge's own schemas before it is returned.

Draft vs live (plan 50 §3.4) is the agents service's too: create stores a
draft, ``PUT …/draft`` autosaves it (compare-and-set on ``draftRev``; a 409
``stale_draft`` is forwarded as is), ``POST …/publish`` strict-validates it
into the live version (a 422 ``publish_invalid`` is forwarded with its
issues). Only a publish changes what runs, so only a publish re-syncs the
schedule (the router does that). Version history (list, one version, restore)
is proxied the same way; a restore copies a version into the draft.

Test runs (plan 50 §3.4, R7) are proxied the same way: a **test snapshot**
(``POST …/test-snapshots``, an immutable copy of the draft a test run executes;
422 ``draft_invalid`` with the issues), the **pinned outputs** (``…/pins``) and
the engine's dry-run of a run request (``POST /workflows/runs/check``), which
the bridge asks before it creates a test-run row so a refusal (a missing
upstream output, a changed upstream) is the request's own answer, not a failed
run.

Run history is not here: see :mod:`engine.automation.workflow_runs`.
"""
from typing import Any, NoReturn
from urllib.parse import quote

import httpx
from pydantic import TypeAdapter, ValidationError

from core.error_handling import upstream_error_handler
from core.logging import get_context, get_logger
from core.security.internal_trust import internal_service_headers
from core.http.peers import peer_client
from core.settings import settings
from schema import (
    WorkflowDraftSaved,
    WorkflowNotify,
    WorkflowOut,
    WorkflowPinList,
    WorkflowPinOut,
    WorkflowTestSnapshotOut,
    WorkflowValidation,
    WorkflowVersionDetailOut,
    WorkflowVersionPage,
)

logger = get_logger(__name__)

# Re-raised as themselves with the upstream ``detail``; anything else is a 502.
_FORWARDED_STATUSES = frozenset({400, 404, 409, 413, 422, 429})

_WORKFLOW = TypeAdapter(WorkflowOut)
_WORKFLOW_LIST = TypeAdapter(list[WorkflowOut])
_VALIDATION = TypeAdapter(WorkflowValidation)
_VERSION_PAGE = TypeAdapter(WorkflowVersionPage)
_VERSION = TypeAdapter(WorkflowVersionDetailOut)
_DRAFT_SAVED = TypeAdapter(WorkflowDraftSaved)
_NOTIFY = TypeAdapter(WorkflowNotify)
_SNAPSHOT = TypeAdapter(WorkflowTestSnapshotOut)
_PIN = TypeAdapter(WorkflowPinOut)
_PIN_LIST = TypeAdapter(WorkflowPinList)


def stale_draft_detail(current_rev: int) -> dict[str, Any]:
    """The 409 body of a lost draft compare-and-set — the agents service's own
    shape, so the UI reads one contract whichever side noticed first."""
    return {
        "code": "stale_draft",
        "message": "This workflow was changed somewhere else. Reload to see the latest draft.",
        "draftRev": current_rev,
    }


def workflows_base_url() -> str:
    """The agents service's ``/workflows`` root."""
    return f"{settings.upstream.agents_service_url.rstrip('/')}/workflows"


def _owner_url(user_id: str, workflow_id: str | None = None) -> str:
    # Path segments are percent-encoded so an id can never step into another
    # upstream route; the router also restricts their alphabet.
    url = f"{workflows_base_url()}/{quote(user_id, safe='')}"
    return url if workflow_id is None else f"{url}/{quote(workflow_id, safe='')}"


async def _call(
    method: str,
    url: str,
    *,
    operation: str,
    public_detail: str,
    json_body: dict[str, Any] | None = None,
    expect_json: bool = True,
) -> Any:
    """One upstream call with the house retry and error mapping; returns the
    parsed JSON body (or ``None`` when ``expect_json`` is false)."""
    headers = internal_service_headers(get_context().get("request_id"))
    try:
        async with peer_client(settings.http.agents_timeout) as client:
            resp = await upstream_error_handler.run_with_retries(
                logger,
                lambda: client.request(method, url, headers=headers, json=json_body),
                upstream_service="agents",
                operation=operation,
            )
            resp.raise_for_status()
    except httpx.HTTPStatusError as exc:
        upstream_error_handler.raise_http_error(
            logger, exc,
            event=f"{operation}_failed",
            message="Agents service returned an HTTP error for a workflow call",
            public_detail=public_detail,
            upstream_service="agents", operation=operation,
            forward_statuses=_FORWARDED_STATUSES,
        )
    except httpx.RequestError as exc:
        upstream_error_handler.raise_request_error(
            logger, exc,
            event=f"{operation}_unreachable",
            message="Failed to reach the agents service for a workflow call",
            public_detail="Workflows are temporarily unavailable. Please try again shortly.",
            upstream_service="agents", operation=operation,
        )
    if not expect_json:
        return None
    try:
        return resp.json()
    except ValueError as exc:
        _invalid(exc, operation, public_detail)


def _invalid(exc: Exception | None, operation: str, public_detail: str) -> NoReturn:
    upstream_error_handler.raise_invalid_response(
        logger, exc,
        event=f"{operation}_invalid_response",
        message="Agents service returned an unexpected body for a workflow call",
        public_detail=public_detail,
        upstream_service="agents", operation=operation,
    )


def _validated(adapter: TypeAdapter, body: Any, operation: str, public_detail: str) -> Any:
    """Output validation: an upstream body that does not match is a 502."""
    try:
        return adapter.validate_python(body)
    except ValidationError as exc:
        _invalid(exc, operation, public_detail)


async def get_workflow_catalog() -> dict[str, Any] | list[Any]:
    """The node kinds the builder offers, with their JSON Schemas.

    Passed through as JSON (its shape belongs to the engine); only its type is
    checked here.
    """
    detail = "The workflow catalog is unavailable."
    body = await _call("GET", f"{workflows_base_url()}/catalog", operation="workflow_catalog", public_detail=detail)
    if not isinstance(body, (dict, list)):
        _invalid(None, "workflow_catalog", detail)
    return body


async def get_workflow_tools(user_id: str | None = None, mcp_access: dict[str, Any] | None = None) -> dict[str, Any]:
    """The tools a Tool step may call, each with its input JSON Schema.

    With ``user_id`` (plan 50 R9) the list adds that owner's MCP servers'
    tools: the access bundle (``mcp_access``, plaintext headers — request body
    only, never logged) goes to ``POST /workflows/tools``, which opens the
    servers and lists their tools (``source: "mcp"``, descriptions untrusted)
    and each server's outcome (``servers``). Without it, only the native
    allowlist. Passed through as JSON (the schemas belong to the tools); only
    the envelope's shape is checked here.
    """
    detail = "The tool list is unavailable."
    if user_id is None:
        body = await _call("GET", f"{workflows_base_url()}/tools", operation="workflow_tools", public_detail=detail)
    else:
        body = await _call(
            "POST", f"{workflows_base_url()}/tools", operation="workflow_tools", public_detail=detail,
            json_body={"owner_user_id": user_id, "mcp_access": mcp_access},
        )
    if not (
        isinstance(body, dict) and isinstance(body.get("tools"), list) and isinstance(body.get("mcpAvailable"), bool)
        and isinstance(body.get("servers", []), list)
    ):
        _invalid(None, "workflow_tools", detail)
    return body


async def validate_workflow_spec(spec: dict[str, Any], *, strict: bool = False) -> WorkflowValidation:
    """Dry-run a spec so the builder can show every problem before saving;
    ``strict`` adds Publish's rules (and its warnings)."""
    detail = "The workflow could not be validated."
    body = await _call(
        "POST", f"{workflows_base_url()}/validate" + ("?strict=true" if strict else ""),
        operation="workflow_validate", public_detail=detail, json_body={"spec": spec},
    )
    return _validated(_VALIDATION, body, "workflow_validate", detail)


async def list_workflows(user_id: str) -> list[WorkflowOut]:
    """The caller's workflows, each with ``unpublishedChanges``.

    Without what an agent is building in a chat, or its user denied there: that
    becomes a workflow of theirs when they approve it. Every list (the pages,
    the pickers, what an agent is told) is read here.
    """
    detail = "Your workflows could not be loaded."
    body = await _call("GET", _owner_url(user_id), operation="workflow_list", public_detail=detail)
    # Accept a bare list or an ``{"items": [...]}`` envelope.
    if isinstance(body, dict) and "items" in body:
        body = body["items"]
    found = _validated(_WORKFLOW_LIST, body, "workflow_list", detail)
    return [item for item in found if not (item.origin == "agent" and item.status == "draft")]


async def create_workflow(user_id: str, spec: dict[str, Any], origin: str) -> WorkflowOut:
    """Create a workflow as a draft — nothing live until it is published."""
    detail = "The workflow could not be created."
    body = await _call(
        "POST", _owner_url(user_id), operation="workflow_create", public_detail=detail,
        json_body={"spec": spec, "origin": origin},
    )
    return _validated(_WORKFLOW, body, "workflow_create", detail)


async def get_workflow(user_id: str, workflow_id: str) -> WorkflowOut:
    """One of the caller's workflows (404 when it is not theirs or not there)."""
    detail = "The workflow could not be loaded."
    body = await _call("GET", _owner_url(user_id, workflow_id), operation="workflow_get", public_detail=detail)
    return _validated(_WORKFLOW, body, "workflow_get", detail)


async def save_workflow_draft(
    user_id: str, workflow_id: str, spec: dict[str, Any], draft_rev: int
) -> WorkflowDraftSaved:
    """Autosave the draft at ``draft_rev``: the new revision and the draft's issues.

    A stale revision is the agents service's 409 (``stale_draft`` with the
    current ``draftRev``), forwarded as is.
    """
    detail = "The draft could not be saved."
    body = await _call(
        "PUT", f"{_owner_url(user_id, workflow_id)}/draft",
        operation="workflow_draft_save", public_detail=detail,
        json_body={"spec": spec, "draft_rev": draft_rev},
    )
    return _validated(_DRAFT_SAVED, body, "workflow_draft_save", detail)


async def publish_workflow(user_id: str, workflow_id: str, draft_rev: int) -> WorkflowOut:
    """Publish the draft at ``draft_rev``: the answer is the workflow with its new
    live version (422 ``publish_invalid`` with every issue; 409 ``stale_draft``)."""
    detail = "The workflow could not be published."
    body = await _call(
        "POST", f"{_owner_url(user_id, workflow_id)}/publish",
        operation="workflow_publish", public_detail=detail, json_body={"draft_rev": draft_rev},
    )
    return _validated(_WORKFLOW, body, "workflow_publish", detail)


async def reset_workflow_draft(user_id: str, workflow_id: str, draft_rev: int) -> WorkflowOut:
    """Discard the draft's unpublished changes at ``draft_rev``: the live version
    becomes the draft again (409 ``stale_draft`` / ``nothing_live``, forwarded)."""
    detail = "The changes could not be discarded."
    body = await _call(
        "POST", f"{_owner_url(user_id, workflow_id)}/draft/reset",
        operation="workflow_draft_reset", public_detail=detail, json_body={"draft_rev": draft_rev},
    )
    return _validated(_WORKFLOW, body, "workflow_draft_reset", detail)


async def keep_workflow(user_id: str, workflow_id: str) -> WorkflowOut:
    """Keep an agent-built draft: the agents service sets its status to active,
    so the list shows it. Nothing is published (plan 50 R10)."""
    detail = "The workflow could not be saved."
    body = await _call(
        "POST", f"{_owner_url(user_id, workflow_id)}/save",
        operation="workflow_keep", public_detail=detail,
    )
    return _validated(_WORKFLOW, body, "workflow_keep", detail)


async def discard_workflow(user_id: str, workflow_id: str) -> None:
    """Discard an unsaved, never-published agent or template draft upstream
    (404 when missing; 409 ``not_discardable`` for anything else). Its run
    history and schedule are the caller's to delete, as for a delete."""
    await _call(
        "POST", f"{_owner_url(user_id, workflow_id)}/discard",
        operation="workflow_discard", public_detail="The draft could not be discarded.", expect_json=False,
    )


async def set_workflow_notify(user_id: str, workflow_id: str, notify: WorkflowNotify) -> WorkflowNotify:
    """Store the workflow's "Notify me" preference."""
    detail = "The notification setting could not be saved."
    body = await _call(
        "PUT", f"{_owner_url(user_id, workflow_id)}/notify",
        operation="workflow_notify", public_detail=detail, json_body=notify.model_dump(),
    )
    return _validated(_NOTIFY, body, "workflow_notify", detail)


async def delete_workflow(user_id: str, workflow_id: str) -> None:
    """Delete a workflow upstream. Its run history is the caller's to delete
    (:func:`engine.automation.workflow_runs.starts.delete_runs_for_workflow`)."""
    await _call(
        "DELETE", _owner_url(user_id, workflow_id),
        operation="workflow_delete", public_detail="The workflow could not be deleted.", expect_json=False,
    )


def _version_url(user_id: str, workflow_id: str, version_no: int | None = None) -> str:
    url = f"{_owner_url(user_id, workflow_id)}/versions"
    return url if version_no is None else f"{url}/{int(version_no)}"


async def list_workflow_versions(
    user_id: str, workflow_id: str, *, limit: int, before: int | None
) -> WorkflowVersionPage:
    """One page of a workflow's kept versions, newest first."""
    detail = "The workflow's history could not be loaded."
    query = f"?limit={int(limit)}" + (f"&before={int(before)}" if before is not None else "")
    body = await _call(
        "GET", f"{_version_url(user_id, workflow_id)}{query}",
        operation="workflow_versions_list", public_detail=detail,
    )
    return _validated(_VERSION_PAGE, body, "workflow_versions_list", detail)


async def get_workflow_version(user_id: str, workflow_id: str, version_no: int) -> WorkflowVersionDetailOut:
    """One kept version with its spec (404 when it is not the caller's or not there)."""
    detail = "That version could not be loaded."
    body = await _call(
        "GET", _version_url(user_id, workflow_id, version_no),
        operation="workflow_version_get", public_detail=detail,
    )
    return _validated(_VERSION, body, "workflow_version_get", detail)


async def restore_workflow_version(user_id: str, workflow_id: str, version_no: int) -> WorkflowOut:
    """Copy an old version into the draft (not live until Publish); the answer
    is the workflow with that draft and its new ``draftRev``."""
    detail = "That version could not be restored."
    body = await _call(
        "POST", f"{_version_url(user_id, workflow_id, version_no)}/restore",
        operation="workflow_version_restore", public_detail=detail,
    )
    return _validated(_WORKFLOW, body, "workflow_version_restore", detail)


# ---------------------------------------------------------------------------
# Test runs: snapshots, pins and the run dry-run (plan 50 §3.4, R7)
# ---------------------------------------------------------------------------
async def create_test_snapshot(
    user_id: str, workflow_id: str, keep_ids: list[str], *, spec: dict[str, Any] | None = None
) -> WorkflowTestSnapshotOut:
    """Copy the current draft, or the ``spec`` given instead of it, into an immutable snapshot for one test run.

    ``keep_ids`` are the snapshots the bridge's remaining runs of the workflow
    still reference; the agents service prunes the workflow's others older than
    14 days in the same call. 422 ``draft_invalid`` (with ``errors``) when the
    draft does not validate.
    """
    detail = "The draft could not be prepared for a test run."
    body = await _call(
        "POST", f"{_owner_url(user_id, workflow_id)}/test-snapshots",
        operation="workflow_test_snapshot", public_detail=detail,
        json_body={"keep_ids": keep_ids, **({"spec": spec} if spec is not None else {})},
    )
    return _validated(_SNAPSHOT, body, "workflow_test_snapshot", detail)


async def get_test_snapshot(user_id: str, workflow_id: str, snapshot_id: str) -> WorkflowTestSnapshotOut:
    """One test snapshot with its spec (404 when it is not the caller's, or pruned)."""
    detail = "The test run's workflow could not be loaded."
    body = await _call(
        "GET", f"{_owner_url(user_id, workflow_id)}/test-snapshots/{quote(snapshot_id, safe='')}",
        operation="workflow_test_snapshot_get", public_detail=detail,
    )
    return _validated(_SNAPSHOT, body, "workflow_test_snapshot_get", detail)


async def get_run_spec(user_id: str, workflow_id: str, version_no: int | None, snapshot_id: str | None) -> dict[str, Any]:
    """The workflow a run runs: its pinned version, or a test run's snapshot, which has no version."""
    if snapshot_id is not None:
        return (await get_test_snapshot(user_id, workflow_id, snapshot_id)).spec
    return (await get_workflow_version(user_id, workflow_id, version_no)).spec


def _pin_url(user_id: str, workflow_id: str, node_id: str | None = None) -> str:
    url = f"{_owner_url(user_id, workflow_id)}/pins"
    return url if node_id is None else f"{url}/{quote(node_id, safe='')}"


async def list_pins(user_id: str, workflow_id: str) -> WorkflowPinList:
    """Every pinned output of the workflow."""
    detail = "The pinned outputs could not be loaded."
    body = await _call("GET", _pin_url(user_id, workflow_id), operation="workflow_pins_list", public_detail=detail)
    return _validated(_PIN_LIST, body, "workflow_pins_list", detail)


async def get_pin(user_id: str, workflow_id: str, node_id: str) -> WorkflowPinOut:
    """One step's pinned output (404 when the step has none)."""
    detail = "The pinned output could not be loaded."
    body = await _call("GET", _pin_url(user_id, workflow_id, node_id), operation="workflow_pin_get", public_detail=detail)
    return _validated(_PIN, body, "workflow_pin_get", detail)


async def put_pin(
    user_id: str, workflow_id: str, node_id: str, output: Any, source_run_id: str | None
) -> WorkflowPinOut:
    """Pin a step's output. 422 ``pin_too_large`` / ``unknown_step`` /
    ``pin_unsupported`` from the agents service are forwarded as they are."""
    detail = "The output could not be pinned."
    body = await _call(
        "PUT", _pin_url(user_id, workflow_id, node_id), operation="workflow_pin_put", public_detail=detail,
        json_body={"output": output, "source_run_id": source_run_id},
    )
    return _validated(_PIN, body, "workflow_pin_put", detail)


async def delete_pin(user_id: str, workflow_id: str, node_id: str) -> None:
    """Unpin a step (idempotent upstream)."""
    await _call(
        "DELETE", _pin_url(user_id, workflow_id, node_id),
        operation="workflow_pin_delete", public_detail="The output could not be unpinned.", expect_json=False,
    )


async def check_run_request(body: dict[str, Any]) -> None:
    """Ask the engine whether this run request would start — every up-front
    check of the run stream, nothing run. A refusal (404 / 409 with ``code``
    and ``nodeIds`` / 413 / 422) is raised with the engine's ``detail``."""
    await _call(
        "POST", f"{workflows_base_url()}/runs/check",
        operation="workflow_run_check", public_detail="The test run could not be checked.",
        json_body=body, expect_json=False,
    )
