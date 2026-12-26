"""Workflow DTOs (plan 38): definitions proxied to the agents service, and runs.

A workflow *definition* is the agents service's (``agent_runtime``); the bridge
forwards it behind authz, CSRF and rate limits, and validates what comes back.
A workflow *run* is the bridge's own entity (``workflow_runs`` +
``workflow_run_events``) — never an agent row, a conversation or a message.

camelCase on the wire like the rest of the bridge; snake_case in (ORM rows and
agents-service bodies) via ``validation_alias``.
"""
import json
from datetime import datetime
from typing import Any, Literal

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator

from core.settings import settings
from schema.base import UTCDateTime
from schema.automation.scheduled_tasks import ScheduleKind

WorkflowRunStatus = Literal["queued", "running", "waiting", "succeeded", "failed", "cancelled"]
#: How a run was started: "Run now", a ``workflow_schedules`` fire, or another
#: workflow of the same owner finishing (``workflow_triggers``, plan 50 R9).
WorkflowTriggerKind = Literal["manual", "schedule", "workflow"]
#: A live run executes the published version; a test run a draft snapshot (plan 50 §3.4, R7).
WorkflowRunMode = Literal["live", "test"]

#: A step id as the engine names nodes (the agents service's ``STEP_ID_PATTERN``).
STEP_ID_PATTERN = r"^[A-Za-z][A-Za-z0-9_-]{0,63}$"
#: A bridge run id (a UUID) as a body field.
_UUID_PATTERN = r"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"
#: Largest pinned output, serialised (the agents service's cap too).
MAX_PIN_BYTES = 64 * 1024


def _json_size(value: Any) -> int:
    """Serialised size in bytes — what the agents service and the DB will hold."""
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


# ---------------------------------------------------------------------------
# Definitions (proxied)
# ---------------------------------------------------------------------------
class WorkflowWrite(BaseModel):
    """Create/update/validate body: the workflow spec, forwarded verbatim.

    The agents service validates it against the engine's own model, so the wire
    contract cannot drift from the runtime one; the bridge only bounds its size
    so an oversized body never reaches the upstream at all.
    """
    model_config = ConfigDict(populate_by_name=True)

    spec: dict[str, Any] = Field(default_factory=dict)

    @field_validator("spec", mode="after")
    @classmethod
    def _bound_spec(cls, value: dict[str, Any]) -> dict[str, Any]:
        if _json_size(value) > settings.workflows.max_spec_bytes:
            raise ValueError("The workflow is too large.")
        return value


class WorkflowCreate(WorkflowWrite):
    """``POST /v1/workflows/{uid}``: a new workflow's first **draft** (plan 50 §3.4).

    Nothing is live until it is published. ``origin`` says where it came from:
    the Blank start (``user``) or a template.
    """
    origin: Literal["user", "template"] = "user"


class WorkflowDraftWrite(WorkflowWrite):
    """``PUT /v1/workflows/{uid}/{id}/draft``: autosave, compare-and-set on ``draftRev``.

    The draft may be invalid (only its size is bounded); a stale ``draftRev``
    is a 409.
    """
    draftRev: int = Field(ge=0, le=2_147_483_647, validation_alias=AliasChoices("draftRev", "draft_rev"))


class WorkflowPublish(BaseModel):
    """``POST /v1/workflows/{uid}/{id}/publish``: publish the draft at this revision."""
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    draftRev: int = Field(ge=0, le=2_147_483_647, validation_alias=AliasChoices("draftRev", "draft_rev"))


WorkflowNotifyMode = Literal["never", "needs_me", "every_run"]


class WorkflowNotify(BaseModel):
    """The "Notify me" preference, in and out: never, when a run needs the owner,
    or every run (the default). ``email`` is stored only: nothing is mailed yet."""
    model_config = ConfigDict(extra="forbid")

    mode: WorkflowNotifyMode = "every_run"
    email: StrictBool = False


class WorkflowValidationIssue(BaseModel):
    """One problem with a spec; ``nodeId`` is null for a workflow-level issue.

    ``severity`` is ``error`` (blocks Publish) or ``warning`` (shown, never
    blocks — e.g. a side-effecting step with no Approval before it).
    """
    model_config = ConfigDict(populate_by_name=True)

    nodeId: str | None = Field(None, validation_alias=AliasChoices("nodeId", "node_id"))
    path: str = ""
    message: str
    severity: Literal["error", "warning"] = "error"


class WorkflowValidation(BaseModel):
    """The result of ``POST /v1/workflows/validate``: ``ok`` is false only when
    an error remains (strict mode may add warnings to a valid spec)."""
    model_config = ConfigDict(populate_by_name=True)

    ok: bool
    errors: list[WorkflowValidationIssue] = Field(default_factory=list)


class WorkflowDraftSaved(BaseModel):
    """The answer to an autosave: the draft's new revision and its strict
    issues (what Publish would refuse, plus warnings)."""
    model_config = ConfigDict(populate_by_name=True)

    draftRev: int = Field(validation_alias=AliasChoices("draftRev", "draft_rev"))
    updatedAt: UTCDateTime = Field(validation_alias=AliasChoices("updatedAt", "updated_at"))
    issues: list[WorkflowValidationIssue] = Field(default_factory=list)


WorkflowScheduleStatus = Literal["active", "paused", "finished"]

#: The start-node kind that schedules a workflow.
SCHEDULE_TRIGGER_KIND = "trigger.schedule"


class WorkflowScheduleSpec(BaseModel):
    """``schedule_spec`` of a ``trigger.schedule`` node: the kind's one parameter."""
    model_config = ConfigDict(extra="forbid")

    run_at: datetime | None = None
    interval_seconds: int | None = Field(None, ge=1)
    cron_expr: str | None = Field(None, min_length=1, max_length=120)


class WorkflowScheduleTrigger(BaseModel):
    """The config of a saved ``trigger.schedule`` node, as the bridge reads it
    back from the agents service before it schedules anything.

    The engine has already validated it; this is output validation of an
    upstream body, so it is as strict about types and the kind ↔ spec pairing
    and lenient only about keys the bridge does not use (``assign``, and a
    legacy ``inputs`` that older specs may still carry: a scheduled run starts
    with no inputs and the engine fills each one from the spec's ``inputs``
    defaults). Its cadence rules (the minimum interval, a valid cron and zone)
    are applied by :func:`engine.automation.workflow_schedules.desired_schedule` with the
    bridge's own settings.
    """
    model_config = ConfigDict(extra="ignore")

    schedule_kind: ScheduleKind
    schedule_spec: WorkflowScheduleSpec
    timezone: str | None = Field(None, max_length=64)
    enabled: bool = True
    # Slots missed while the scheduler was down: one catch-up fire, or none.
    missed: Literal["skip", "once"] = "once"


#: The start-node kind that runs a workflow after another one (plan 50 R9).
WORKFLOW_TRIGGER_KIND = "trigger.workflow"
#: Which outcome of the source workflow's run fires the dependent.
WorkflowTriggerOn = Literal["succeeded", "failed", "either"]


class WorkflowAfterTrigger(BaseModel):
    """The config of a saved ``trigger.workflow`` node, read back from the
    agents service at Publish (output validation of an upstream body: strict
    types, unknown keys ignored)."""
    model_config = ConfigDict(extra="ignore")

    workflow_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")
    on: WorkflowTriggerOn = "succeeded"
    enabled: bool = True


class WorkflowScheduleOut(BaseModel):
    """A workflow's schedule as the bridge's scheduler holds it.

    Read from the ``workflow_schedules`` row, which mirrors the workflow's
    ``trigger.schedule`` start node. ``kind`` / ``spec`` / ``timezone`` have
    the scheduled-task shapes (``spec``: ``{run_at}`` | ``{interval_seconds}``
    | ``{cron_expr}``). ``lastRunStatus`` is the newest fire's run status
    while that run still exists (``queued`` … ``cancelled``), else what the
    fire recorded (``skipped`` while a run was live, ``failed``).
    """
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    status: WorkflowScheduleStatus
    kind: str = Field(validation_alias=AliasChoices("kind", "schedule_kind"))
    spec: dict[str, Any] = Field(default_factory=dict, validation_alias=AliasChoices("spec", "schedule_spec"))
    timezone: str | None = None
    nextRunAt: UTCDateTime | None = Field(None, validation_alias=AliasChoices("nextRunAt", "next_run_at"))
    lastRunAt: UTCDateTime | None = Field(None, validation_alias=AliasChoices("lastRunAt", "last_run_at"))
    lastRunStatus: str | None = Field(
        None, validation_alias=AliasChoices("lastRunStatus", "last_run_status")
    )
    # ``once`` | ``skip``: what the scheduler does with slots it missed.
    missed: str = "once"

    @field_validator("spec", mode="before")
    @classmethod
    def _coerce_spec(cls, value: Any) -> Any:
        return value if isinstance(value, dict) else {}


class WorkflowLastRunOut(BaseModel):
    """A workflow's newest **live** run of any trigger, as its list row shows it.

    Read from the ``workflow_runs`` row (newest by ``created_at``, as the run
    list orders them); test runs (plan 50 R7) are the builder's and never
    count. ``status`` is the run's raw status (``queued`` …
    ``cancelled``); the UI maps it to its chip. ``trigger`` is the row's
    ``trigger_kind`` (``manual`` | ``schedule``).
    """
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: str
    status: WorkflowRunStatus
    startedAt: UTCDateTime = Field(validation_alias=AliasChoices("startedAt", "started_at"))
    finishedAt: UTCDateTime | None = Field(None, validation_alias=AliasChoices("finishedAt", "finished_at"))
    trigger: str = Field(validation_alias=AliasChoices("trigger", "trigger_kind"))


class WorkflowOut(BaseModel):
    """A workflow definition as the agents service stores it (plan 50: draft vs live).

    ``spec`` is the **live** version's spec — what schedules and runs use —
    and ``null`` until the first Publish (and on list rows). ``draft`` is the
    editable draft (a JSON object that may be invalid; only on the
    single-workflow answers), ``draftRev`` its compare-and-set revision.
    ``liveVersionNo`` is the published version runs use (``null``: never
    published — "not live yet"); ``latestVersionNo`` the newest kept one.
    ``unpublishedChanges`` says whether the draft differs from the live spec
    (on list rows too: the Automations page's marker). ``origin`` (user | template | agent),
    ``status`` (draft | active | archived) and ``notify`` are the row's own.

    ``schedule`` is the bridge's own: the workflow's schedule when its **live**
    start node is an enabled ``trigger.schedule``, else ``null`` (set by
    :mod:`engine.automation.workflow_schedules`, never by the upstream body).
    ``lastRun`` is the bridge's own too: the newest live run of any trigger
    (manual, scheduled; never a test run), ``null`` when it has never run — set on the list and
    the single GET by :func:`engine.automation.workflow_runs.queries.attach_last_runs`.
    """
    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    description: str | None = None
    spec: dict[str, Any] | None = None
    draft: dict[str, Any] | None = None
    draftRev: int = Field(0, validation_alias=AliasChoices("draftRev", "draft_rev"))
    latestVersionNo: int | None = Field(
        None, validation_alias=AliasChoices("latestVersionNo", "latest_version_no")
    )
    liveVersionNo: int | None = Field(None, validation_alias=AliasChoices("liveVersionNo", "live_version_no"))
    unpublishedChanges: bool | None = Field(
        None, validation_alias=AliasChoices("unpublishedChanges", "unpublished_changes")
    )
    origin: Literal["user", "template", "agent"] = "user"
    status: Literal["draft", "active", "archived"] = "active"
    sourceConversationId: str | None = Field(
        None, validation_alias=AliasChoices("sourceConversationId", "source_conversation_id")
    )
    notify: WorkflowNotify = Field(default_factory=WorkflowNotify)
    createdAt: UTCDateTime | None = Field(None, validation_alias=AliasChoices("createdAt", "created_at"))
    updatedAt: UTCDateTime | None = Field(None, validation_alias=AliasChoices("updatedAt", "updated_at"))
    schedule: WorkflowScheduleOut | None = None
    lastRun: WorkflowLastRunOut | None = None


class WorkflowVersionSummaryOut(BaseModel):
    """One kept version of a workflow, as its History list shows it.

    No spec: a short summary the agents service reads off the version (its
    name, description and step / connection counts). ``restoredFrom`` names
    the version a restore copied — a restore appends a version, it never
    rewrites one.
    """
    model_config = ConfigDict(populate_by_name=True)

    versionNo: int = Field(validation_alias=AliasChoices("versionNo", "version_no"))
    createdAt: UTCDateTime = Field(validation_alias=AliasChoices("createdAt", "created_at"))
    createdBy: str = Field(validation_alias=AliasChoices("createdBy", "created_by"))
    restoredFrom: int | None = Field(None, validation_alias=AliasChoices("restoredFrom", "restored_from"))
    name: str = ""
    description: str = ""
    nodeCount: int = Field(0, validation_alias=AliasChoices("nodeCount", "node_count"))
    edgeCount: int = Field(0, validation_alias=AliasChoices("edgeCount", "edge_count"))


class WorkflowVersionPage(BaseModel):
    """A page of a workflow's versions, newest first. Pass ``nextBefore`` back
    as ``?before=`` for the next (older) page; it is null on the last one."""
    model_config = ConfigDict(populate_by_name=True)

    items: list[WorkflowVersionSummaryOut]
    nextBefore: int | None = Field(None, validation_alias=AliasChoices("nextBefore", "next_before"))


class WorkflowVersionDetailOut(BaseModel):
    """One kept version with its whole spec, for a diff or a preview."""
    model_config = ConfigDict(populate_by_name=True)

    versionNo: int = Field(validation_alias=AliasChoices("versionNo", "version_no"))
    createdAt: UTCDateTime = Field(validation_alias=AliasChoices("createdAt", "created_at"))
    createdBy: str = Field(validation_alias=AliasChoices("createdBy", "created_by"))
    restoredFrom: int | None = Field(None, validation_alias=AliasChoices("restoredFrom", "restored_from"))
    spec: dict[str, Any]


# ---------------------------------------------------------------------------
# Runs (the bridge's own)
# ---------------------------------------------------------------------------
class WorkflowRunStart(BaseModel):
    """``POST …/runs``: the run's inputs (the trigger's output), bounded."""
    model_config = ConfigDict(populate_by_name=True)

    inputs: dict[str, Any] = Field(default_factory=dict)

    @field_validator("inputs", mode="after")
    @classmethod
    def _bound_inputs(cls, value: dict[str, Any]) -> dict[str, Any]:
        if _json_size(value) > settings.workflows.max_input_bytes:
            raise ValueError("The run inputs are too large.")
        return value


class WorkflowTestRunStart(WorkflowRunStart):
    """``POST …/test-runs``: run the current draft as a test (plan 50 §3.4, R7).

    * nothing else — the whole draft, from the trigger, with ``inputs``;
    * ``startAt`` = ``stopAt`` — **Execute step**: that step alone, fed from
      its upstream steps' pins or their newest outputs;
    * ``startAt`` (+ ``stopAt``) — enter at a step / end after one;
    * ``forkFromRunId`` + ``startAt`` — **Run from here**: continue a finished
      run of this workflow from that step on the current draft.
    """
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    startAt: str | None = Field(
        None, pattern=STEP_ID_PATTERN, validation_alias=AliasChoices("startAt", "start_at")
    )
    stopAt: str | None = Field(
        None, pattern=STEP_ID_PATTERN, validation_alias=AliasChoices("stopAt", "stop_at")
    )
    forkFromRunId: str | None = Field(
        None, pattern=_UUID_PATTERN, validation_alias=AliasChoices("forkFromRunId", "fork_from_run_id")
    )

    @model_validator(mode="after")
    def _fork_needs_a_step(self) -> "WorkflowTestRunStart":
        if self.forkFromRunId is not None and self.startAt is None:
            raise ValueError("Run from here needs the step to start at (startAt).")
        return self


class WorkflowRunStarted(BaseModel):
    """The id of the run just started; its events follow on the event stream."""
    runId: str


class WorkflowRunResume(BaseModel):
    """An answer to the approval node a ``waiting`` run is paused on."""
    model_config = ConfigDict(populate_by_name=True)

    decision: Literal["approve", "reject"]
    comment: str | None = Field(None, max_length=4000)

    @field_validator("comment", mode="after")
    @classmethod
    def _blank_is_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class WorkflowRunOut(BaseModel):
    """One run's row. ``inputs`` is left out of list pages (see the run detail).

    ``mode`` is ``live`` (the published ``versionNo``) or ``test`` (the draft
    snapshot ``testSnapshotId``; ``versionNo`` null). A test run may carry
    ``startAt`` / ``stopAt`` (the steps it entered at / ended after) and
    ``forkedFromRunId`` (the run "Run from here" continued).
    """
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    id: str
    workflowId: str = Field(validation_alias="workflow_id")
    workflowName: str = Field(validation_alias="workflow_name")
    versionNo: int | None = Field(None, validation_alias="version_no")
    triggerKind: str = Field(validation_alias="trigger_kind")
    mode: WorkflowRunMode = "live"
    testSnapshotId: str | None = Field(None, validation_alias="test_snapshot_id")
    startAt: str | None = Field(None, validation_alias="start_at")
    stopAt: str | None = Field(None, validation_alias="stop_at")
    forkedFromRunId: str | None = Field(None, validation_alias="forked_from_run_id")
    status: WorkflowRunStatus
    error: str | None = None
    eventCount: int = Field(0, validation_alias="event_count")
    startedAt: UTCDateTime = Field(validation_alias="started_at")
    finishedAt: UTCDateTime | None = Field(None, validation_alias="finished_at")
    createdAt: UTCDateTime = Field(validation_alias="created_at")
    updatedAt: UTCDateTime = Field(validation_alias="updated_at")


class WorkflowRunPage(BaseModel):
    """A page of one workflow's runs, newest first. Pass ``nextCursor`` back as
    ``?cursor=`` for the next page; it is null on the last one."""
    items: list[WorkflowRunOut]
    nextCursor: str | None = None


class WorkflowRunEventOut(BaseModel):
    """One persisted AG-UI event of a run. ``payload`` is the event as the
    engine emitted it (its ``workflow`` block included), or a truncation
    marker with a preview when it exceeded the per-event size cap."""
    model_config = ConfigDict(from_attributes=True, populate_by_name=True)

    seq: int
    type: str
    nodeId: str | None = Field(None, validation_alias="node_id")
    executionId: str | None = Field(None, validation_alias="execution_id")
    parentExecutionId: str | None = Field(None, validation_alias="parent_execution_id")
    payload: dict[str, Any]
    createdAt: UTCDateTime = Field(validation_alias="created_at")


class WorkflowRunDetail(BaseModel):
    """A run with its events, oldest first. A very long run comes in pages:
    while ``hasMoreEvents`` is true, ask again with ``?after_seq=`` set to the
    last event's ``seq``."""
    run: WorkflowRunOut
    inputs: dict[str, Any] = Field(default_factory=dict)
    events: list[WorkflowRunEventOut]
    hasMoreEvents: bool = False


# ---------------------------------------------------------------------------
# Test runs: snapshots and pinned outputs (plan 50 §3.4, R7; proxied)
# ---------------------------------------------------------------------------
class WorkflowTestSnapshotOut(BaseModel):
    """The immutable copy of a draft a test run executed (its graph)."""
    model_config = ConfigDict(populate_by_name=True)

    id: str
    workflowId: str = Field(validation_alias=AliasChoices("workflowId", "workflow_id"))
    spec: dict[str, Any]
    specHash: str = Field(validation_alias=AliasChoices("specHash", "spec_hash"))
    createdAt: UTCDateTime = Field(validation_alias=AliasChoices("createdAt", "created_at"))


class WorkflowPinWrite(BaseModel):
    """``PUT …/pins/{nodeId}``: the step's pinned output — any JSON value up to
    64 KiB serialised — and the run it was taken from (``null``: typed by hand)."""
    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    output: Any = Field(...)
    sourceRunId: str | None = Field(
        None, pattern=_UUID_PATTERN, validation_alias=AliasChoices("sourceRunId", "source_run_id")
    )

    @field_validator("output", mode="after")
    @classmethod
    def _bound_output(cls, value: Any) -> Any:
        if _json_size(value) > MAX_PIN_BYTES:
            raise ValueError("The pinned output is too large (64 KiB at most).")
        return value


class WorkflowHeaderSecretWrite(BaseModel):
    """``PUT …/header-secrets``: one ``fetch`` step's secret header value (plan
    50 §9). Write-only: stored in the user's secrets store, never returned; the
    draft holds ``[saved secret]`` in its place."""
    model_config = ConfigDict(extra="forbid")

    nodeId: str = Field(..., pattern=r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
    header: str = Field(..., pattern=r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")
    value: str = Field(..., min_length=1, max_length=4096)

    @field_validator("value", mode="after")
    @classmethod
    def _one_line(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("The value is empty.")
        if "\r" in value or "\n" in value:
            raise ValueError("The value contains a line break.")
        if "{{" in value:
            raise ValueError("A value with a template is not a secret: type it in the header itself.")
        return value


class WorkflowPinOut(BaseModel):
    """One step's pinned output; used only by test runs."""
    model_config = ConfigDict(populate_by_name=True)

    nodeId: str = Field(validation_alias=AliasChoices("nodeId", "node_id"))
    output: Any = None
    sourceRunId: str | None = Field(None, validation_alias=AliasChoices("sourceRunId", "source_run_id"))
    updatedAt: UTCDateTime = Field(validation_alias=AliasChoices("updatedAt", "updated_at"))


class WorkflowPinList(BaseModel):
    """Every pinned output of a workflow."""
    items: list[WorkflowPinOut]
