"""Request/response schemas of the workflow endpoints (``router/workflows.py``).

The spec itself travels as a plain JSON object and is validated by
``harness.workflows.validator`` rather than as a typed body: that is what turns
a bad spec into node-addressed issues the builder can pin to each node, instead
of FastAPI's generic 422.
"""
from __future__ import annotations

import json
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, model_validator

from schema.mcp_access import McpAccessBundle

#: Owner ids come from the bridge (the user's id); refused if they could ever
#: be anything but one opaque segment.
OWNER_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$"
#: The bridge's contract for workflow ids (ours are UUID strings, which fit).
WORKFLOW_ID_PATTERN = r"^[A-Za-z0-9_-]{1,128}$"
RUN_ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$"
#: A test snapshot id (a UUID, lower or upper case).
SNAPSHOT_ID_PATTERN = r"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"
#: A step id, as the spec allows it (``harness.workflows.spec.NODE_ID_PATTERN``).
STEP_ID_PATTERN = r"^[A-Za-z][A-Za-z0-9_-]{0,63}$"
MAX_INPUT_BYTES = 64 * 1024
#: Most finished runs a test run may draw upstream data from.
MAX_UPSTREAM_THREADS = 20
#: Most snapshot ids one snapshot request may protect from pruning.
MAX_KEEP_IDS = 2000
#: Steps a test run may be given example outputs for (a workflow's most steps).
MAX_SAMPLES = 50


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class WorkflowWrite(_Strict):
    """Body of validate: the spec as JSON."""

    spec: dict[str, Any]


class WorkflowCreate(WorkflowWrite):
    """``POST /workflows/{owner}``: a new workflow's first draft.

    ``origin`` says where it came from — the Blank start or a template. The
    drafts agents build (``agent``) are created in process, never here.
    """

    origin: Literal["user", "template"] = "user"


class WorkflowDraftWrite(WorkflowWrite):
    """``PUT /workflows/{owner}/{id}/draft``: autosave, compare-and-set on ``draft_rev``."""

    draft_rev: int = Field(ge=0)


class WorkflowPublish(_Strict):
    """``POST /workflows/{owner}/{id}/publish``: publish the draft at this revision."""

    draft_rev: int = Field(ge=0)


class WorkflowNotify(_Strict):
    """The "Notify me" preference: never, when a run needs the owner, or every run; + email.

    The bridge reads it when a run starts and tells the owner's phone. ``email``
    is stored only: nothing is mailed yet.
    """

    mode: Literal["never", "needs_me", "every_run"] = "every_run"
    email: StrictBool = False


class WorkflowIssue(BaseModel):
    """One validation problem, pinned to a node (or ``None``) and a spec path."""

    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    node_id: str | None = Field(default=None, alias="nodeId")
    path: str
    message: str


class WorkflowIssueOut(WorkflowIssue):
    """An issue with its severity: ``warning`` never blocks a publish."""

    severity: Literal["error", "warning"] = "error"


class WorkflowValidation(BaseModel):
    """``POST /workflows/validate``."""

    ok: bool
    errors: list[WorkflowIssueOut]


class WorkflowSummary(BaseModel):
    """One row of the owner's list.

    ``live_version_no`` is what schedules and runs use (``None`` before the
    first Publish); ``latest_version_no`` the newest kept version;
    ``draft_rev`` the draft's compare-and-set revision;
    ``unpublished_changes`` whether the draft differs from the live spec
    (the Automations page's "Unpublished changes" marker).
    """

    id: str
    owner_user_id: str
    name: str
    description: str
    latest_version_no: int
    live_version_no: int | None
    draft_rev: int
    origin: Literal["user", "template", "agent"]
    status: Literal["draft", "active", "archived"]
    source_conversation_id: str | None = None
    notify: WorkflowNotify
    created_at: datetime
    updated_at: datetime
    unpublished_changes: bool | None = None


class WorkflowDetail(WorkflowSummary):
    """One workflow: its draft and its **live** version's spec (``None`` before the first Publish).

    ``draft`` is a JSON object that may be invalid (a draft may be unfinished);
    ``unpublished_changes`` is whether it differs from the live spec.
    """

    draft: dict[str, Any]
    spec: dict[str, Any] | None
    unpublished_changes: bool


class WorkflowDraftSaved(BaseModel):
    """The answer to an autosave: the new revision and the draft's strict issues."""

    draft_rev: int
    updated_at: datetime
    issues: list[WorkflowIssueOut]


class WorkflowVersionSummary(BaseModel):
    """One kept version as the History list shows it: no spec, a short summary.

    ``restored_from`` names the version a restore copied (a restore appends a
    new version; history is never rewritten). ``name`` / ``description`` /
    ``node_count`` / ``edge_count`` are read off the version's own spec.
    """

    version_no: int
    created_at: datetime
    created_by: str
    restored_from: int | None = None
    name: str
    description: str
    node_count: int
    edge_count: int


class WorkflowVersionPage(BaseModel):
    """``GET /workflows/{owner}/{id}/versions``: newest first.

    ``next_before`` is the ``before`` to pass for the next (older) page; null
    on the last one.
    """

    items: list[WorkflowVersionSummary]
    next_before: int | None = None


class WorkflowVersionDetail(BaseModel):
    """One kept version with its whole spec, for a diff, a preview or a restore."""

    version_no: int
    created_at: datetime
    created_by: str
    restored_from: int | None = None
    spec: dict[str, Any]


class WorkflowCatalog(BaseModel):
    """``GET /workflows/catalog``: every node kind with its config schema."""

    kinds: list[dict[str, Any]]


class WorkflowTool(BaseModel):
    """One tool a ``tool`` step may call, with its input JSON Schema.

    An MCP tool's ``description`` and ``inputSchema`` are its server's (untrusted
    data, size-bounded); ``category`` is ``read`` / ``change`` / ``destructive``
    (an MCP tool's from its server's hints, none = destructive).
    """

    source: Literal["native", "mcp"]
    name: str
    #: What a chat calls it, when that is shorter: a step saved before full names were kept may hold it.
    shortName: str | None = None
    server: str | None = None
    description: str = ""
    inputSchema: dict[str, Any]
    category: str | None = None


class WorkflowToolServer(BaseModel):
    """How one of the owner's MCP servers answered: ``ok``, ``failed``, ``timeout`` …"""

    id: str
    status: str


class WorkflowTools(BaseModel):
    """The Tool step's picker: the native allowlist and the owner's MCP tools
    (``POST /workflows/tools``; ``GET`` lists the native ones only).
    ``mcpAvailable`` is true when at least one of the owner's servers answered."""

    mcpAvailable: bool
    tools: list[WorkflowTool]
    servers: list[WorkflowToolServer] = Field(default_factory=list)


class WorkflowToolsRequest(BaseModel):
    """``POST /workflows/tools``: whose tools, with the owner's MCP access bundle
    (built by the bridge from the owner's registry; held for this request only)."""

    model_config = ConfigDict(extra="forbid")

    owner_user_id: str = Field(pattern=OWNER_ID_PATTERN)
    mcp_access: McpAccessBundle | None = Field(default=None, repr=False)


class WorkflowResume(_Strict):
    """The answer to an ``approval`` pause."""

    decision: Literal["approve", "reject"]
    comment: str | None = Field(default=None, max_length=2000)


#: Most agent steps (distinct agents) one run request may resolve.
MAX_AGENT_STEPS = 50
#: Largest source-run output a ``trigger.workflow`` fire passes on.
MAX_SOURCE_OUTPUT_BYTES = 64 * 1024


class AgentStepTarget(_Strict):
    """What the bridge resolved for one ``agent`` step's ``agent_id``, for this
    run's owner: which agent (slug + platform/custom), its display name, and
    the owner's per-agent tool choices and model overrides — never a key."""

    slug: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")
    kind: Literal["platform", "custom"]
    name: str = Field(default="", max_length=200)
    tool_config: dict[str, Any] = Field(default_factory=dict)
    model_overrides: dict[str, str] = Field(default_factory=dict)


class WorkflowTriggerSource(_Strict):
    """The run whose end fired a ``trigger.workflow`` (``trigger_kind = "workflow"``)."""

    workflow_id: str = Field(pattern=WORKFLOW_ID_PATTERN)
    run_id: str = Field(pattern=RUN_ID_PATTERN)
    status: Literal["succeeded", "failed"]
    output: Any = None

    @model_validator(mode="after")
    def _bound_output(self) -> WorkflowTriggerSource:
        if len(json.dumps(self.output, default=str).encode("utf-8")) > MAX_SOURCE_OUTPUT_BYTES:
            self.output = None
        return self


class WorkflowRunRequest(_Strict):
    """``POST /workflows/runs/stream`` — start a run, or resume a paused one.

    ``version_no`` ``None`` runs the **live** version (409 when the workflow
    was never published: a draft never runs). A resume names the same
    ``thread_id`` as the paused run; its ``inputs`` are ignored.
    ``trigger_kind`` / ``fired_at`` say how and when the run was started (a
    bridge scheduler fire is ``schedule``; another workflow's finished run is
    ``workflow``, with that run as ``trigger_source``); the trigger node
    reports them. ``agent_steps`` is the bridge's resolution of the spec's
    ``agent`` steps for this owner (sent on every leg, a resume included).

    A **test run** (``mode="test"``, plan 50 §3.4) runs the draft snapshot
    ``snapshot_id`` instead of a version, with the workflow's pinned outputs,
    and never saves kept variables. Test runs only:

    * ``start_at`` / ``stop_at`` — enter the graph at a step / end after one
      (Execute step: both the same step);
    * ``fork_from_thread_id`` + exactly one of ``fork_from_version_no`` /
      ``fork_from_snapshot_id`` (the spec that run ran) — Run from here: fork
      that finished run at the checkpoint before ``start_at`` (required);
    * ``upstream_thread_ids`` — finished runs of the workflow, newest first,
      whose outputs feed a run entered at ``start_at`` without a fork;
    * ``samples`` — example outputs for steps before ``start_at``, which count
      before any pin or run. Given at all (empty too), the run is the test of an
      agent's step: a pin of ``start_at`` itself is left out, so that it runs.

    A resume of a test run sends ``mode``, ``snapshot_id``, ``start_at`` and
    ``stop_at`` again (the same graph must be compiled); the rest is ignored.
    """

    run_id: str = Field(pattern=RUN_ID_PATTERN)
    thread_id: str = Field(pattern=RUN_ID_PATTERN)
    owner_user_id: str = Field(pattern=OWNER_ID_PATTERN)
    workflow_id: str = Field(pattern=WORKFLOW_ID_PATTERN)
    version_no: int | None = Field(default=None, ge=1)
    inputs: dict[str, Any] = Field(default_factory=dict)
    resume: WorkflowResume | None = None
    trigger_kind: Literal["manual", "schedule", "workflow"] = "manual"
    trigger_source: WorkflowTriggerSource | None = None
    agent_steps: dict[Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")], AgentStepTarget] = Field(
        default_factory=dict, max_length=MAX_AGENT_STEPS
    )
    fired_at: datetime | None = None
    mode: Literal["live", "test"] = "live"
    snapshot_id: str | None = Field(default=None, pattern=SNAPSHOT_ID_PATTERN)
    start_at: str | None = Field(default=None, pattern=STEP_ID_PATTERN)
    stop_at: str | None = Field(default=None, pattern=STEP_ID_PATTERN)
    fork_from_thread_id: str | None = Field(default=None, pattern=RUN_ID_PATTERN)
    fork_from_version_no: int | None = Field(default=None, ge=1)
    fork_from_snapshot_id: str | None = Field(default=None, pattern=SNAPSHOT_ID_PATTERN)
    upstream_thread_ids: list[Annotated[str, Field(pattern=RUN_ID_PATTERN)]] = Field(
        default_factory=list, max_length=MAX_UPSTREAM_THREADS
    )
    samples: dict[Annotated[str, Field(pattern=STEP_ID_PATTERN)], Any] | None = Field(
        default=None, max_length=MAX_SAMPLES
    )

    @model_validator(mode="after")
    def _test_fields_fit_the_mode(self) -> WorkflowRunRequest:
        test_only = (
            self.snapshot_id, self.start_at, self.stop_at, self.fork_from_thread_id,
            self.fork_from_version_no, self.fork_from_snapshot_id, self.samples,
        )
        if self.trigger_source is not None and self.trigger_kind != "workflow":
            raise ValueError("trigger_source is only for a run started by another workflow.")
        if self.mode == "live":
            if any(value is not None for value in test_only) or self.upstream_thread_ids:
                raise ValueError("Snapshots, start/stop steps, forks and upstream runs are for test runs only.")
            return self
        if self.snapshot_id is None or self.version_no is not None:
            raise ValueError("A test run runs a snapshot (snapshot_id), never a version.")
        if self.trigger_kind != "manual":
            raise ValueError("A test run is always started by hand.")
        if self.samples is not None and (self.start_at is None or self.fork_from_thread_id is not None):
            raise ValueError("samples are for a run entered at a step (start_at), without a fork.")
        forked_spec = (self.fork_from_version_no is not None) + (self.fork_from_snapshot_id is not None)
        if self.fork_from_thread_id is not None:
            if self.start_at is None:
                raise ValueError("Run from here needs the step to start at (start_at).")
            if forked_spec != 1:
                raise ValueError("Name the spec the forked run ran: fork_from_version_no or fork_from_snapshot_id.")
        elif forked_spec:
            raise ValueError("fork_from_version_no / fork_from_snapshot_id need fork_from_thread_id.")
        return self


# ---------------------------------------------------------------------------
# Test snapshots and pins (plan 50 §3.4, R7)
# ---------------------------------------------------------------------------
class WorkflowTestSnapshotCreate(_Strict):
    """``POST /workflows/{owner}/{id}/test-snapshots``: snapshot the current draft.

    ``keep_ids`` are the snapshots the bridge's remaining runs of this workflow
    reference; the workflow's other snapshots older than 14 days are pruned.
    ``spec`` is snapshotted instead of the draft when given (checked the same):
    what an agent changed in a saved workflow is not its draft until the user approves.
    """

    spec: dict[str, Any] | None = None

    keep_ids: list[Annotated[str, Field(pattern=SNAPSHOT_ID_PATTERN)]] = Field(
        default_factory=list, max_length=MAX_KEEP_IDS
    )


class WorkflowTestSnapshotOut(BaseModel):
    """An immutable copy of a draft that test runs execute.

    ``draft_rev`` is the draft revision it was taken from (only on create).
    """

    id: str
    workflow_id: str
    spec: dict[str, Any]
    spec_hash: str
    created_at: datetime
    draft_rev: int | None = None


class WorkflowPinWrite(_Strict):
    """``PUT /workflows/{owner}/{id}/pins/{node_id}``: any JSON value (≤ 64 KiB).

    ``source_run_id`` names the run it was taken from (``None``: typed by hand).
    """

    output: Any
    source_run_id: str | None = Field(default=None, pattern=RUN_ID_PATTERN)


class WorkflowPinOut(BaseModel):
    """One pinned output."""

    node_id: str
    output: Any
    source_run_id: str | None = None
    updated_at: datetime


class WorkflowPinList(BaseModel):
    """Every pin of a workflow, by step id."""

    items: list[WorkflowPinOut]


__all__ = [
    "MAX_INPUT_BYTES",
    "OWNER_ID_PATTERN",
    "SNAPSHOT_ID_PATTERN",
    "STEP_ID_PATTERN",
    "WORKFLOW_ID_PATTERN",
    "WorkflowCatalog",
    "WorkflowCreate",
    "WorkflowDetail",
    "WorkflowDraftSaved",
    "WorkflowDraftWrite",
    "WorkflowIssue",
    "WorkflowIssueOut",
    "WorkflowNotify",
    "WorkflowPinList",
    "WorkflowPinOut",
    "WorkflowPinWrite",
    "WorkflowPublish",
    "WorkflowResume",
    "WorkflowRunRequest",
    "WorkflowSummary",
    "WorkflowTestSnapshotCreate",
    "WorkflowTestSnapshotOut",
    "WorkflowValidation",
    "WorkflowVersionDetail",
    "WorkflowVersionPage",
    "WorkflowVersionSummary",
    "WorkflowWrite",
]
