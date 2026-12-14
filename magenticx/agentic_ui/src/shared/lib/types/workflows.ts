// ------------------------------------------------------
// Workflows (plan 38, step 2) — the wire shapes of the bridge's
// `/v1/workflows…` and `/v1/workflow-runs…` routes, plus the view model the
// workflow view renders: a run's AG-UI events folded into node *executions*
// (one per time a node ran, so loops show as `poll#1`, `poll#2`, …).
// ------------------------------------------------------

import type { WorkflowValidationIssue } from "./workflowBuilder";

// ---------- Spec (as stored; the builder edits it in step 3) ----------

/** The value types a run input may have. */
export type WorkflowValueType = "string" | "number" | "boolean" | "object" | "array";

export type WorkflowInputDef = {
  name: string;
  type: WorkflowValueType;
  required?: boolean;
  default?: unknown;
  description?: string;
};

/** What a step does when it still fails (plan 50 §3.5): fail the run, pass `null` on, or take its `error` branch. */
export type WorkflowOnError = "stop" | "continue" | "error_path";

/**
 * A step's run settings ("When it runs", plan 50 §3.5), snake_case as the
 * engine stores them. `retry.max_attempts` counts every try (1–5),
 * `backoff_seconds` is the wait before each new try (1–60);
 * `timeout_seconds` null is the kind's default; `disabled` turns the step
 * off (a run passes straight through it).
 */
export type WorkflowStepSettings = {
  retry: { enabled: boolean; max_attempts: number; backoff_seconds: number };
  on_error: WorkflowOnError;
  timeout_seconds: number | null;
  disabled: boolean;
};

export type WorkflowNodeDef = {
  id: string;
  /** Catalogue kind, e.g. `trigger.manual`, `fetch`, `condition`, `loop`, `approval`. */
  kind: string;
  label?: string | null;
  config: Record<string, unknown>;
  position: { x: number; y: number };
  /** Run settings; absent (a step built before them) reads as the defaults. */
  settings?: WorkflowStepSettings;
};

export type WorkflowEdgeDef = {
  id: string;
  source: string;
  target: string;
  /** Branch name on the source (`true`/`false`, `continue`/`done`, `approved`/`rejected`, router cases). */
  branch?: string | null;
};

/** Which way the builder lays the graph out (plan 50 R3): left → right or top → bottom. */
export type WorkflowLayoutDirection = "LR" | "TB";

/**
 * A sticky note on the canvas (plan 50 R3): markdown for whoever edits the
 * workflow next. Never executed, never an edge end; `width` null is the
 * builder's default width.
 */
export type WorkflowNoteDef = {
  id: string;
  text: string;
  position: { x: number; y: number };
  width: number | null;
};

export type WorkflowSpec = {
  version: 1;
  name: string;
  description?: string;
  inputs: WorkflowInputDef[];
  /**
   * No declared state: the variables are the names `set` steps write
   * (`config.values` keys), read as `{{state.<name>}}`.
   */
  nodes: WorkflowNodeDef[];
  edges: WorkflowEdgeDef[];
  /** Sticky notes (absent on a spec built before them: none). */
  notes?: WorkflowNoteDef[];
  /** The graph's orientation (absent: left → right). */
  layout?: { direction: WorkflowLayoutDirection };
};

// ---------- Catalogue ----------

export type WorkflowNodeKindInfo = {
  kind: string;
  label: string;
  group: string;
  description: string;
  branches: string[];
  dynamicBranches: boolean;
  isTrigger: boolean;
  configSchema: Record<string, unknown>;
  /**
   * False when the server cannot run this kind right now (e.g. `code` without a
   * sandbox runner): the palette shows it disabled and the checks flag it.
   * Defaults to true when an older catalogue omits it.
   */
  available: boolean;
  /** Why the kind is unavailable, for the tooltip, toast and check; null when available. */
  unavailableReason: string | null;
  /** Which run settings the kind takes ("When it runs"); absent = none (an older catalogue). */
  settings?: WorkflowKindSettingsSupport;
  /** The branch an `error_path` step gets (absent: `error`). */
  errorBranch?: string;
  /**
   * Whether a step of this kind can have a pinned output (plan 50 R7): not a
   * kind that picks a path (condition, router, loop, approval). Absent on an
   * older catalogue: read from the kind (`lib/testRun.ts` `isPinnableKind`).
   */
  pinnable?: boolean;
};

/** The run settings a kind supports (catalogue `settings`). */
export type WorkflowKindSettingsSupport = {
  retry: boolean;
  /** The allowed `on_error` modes; `["stop"]` = no choice. */
  onError: WorkflowOnError[];
  /** Its time limit: default and cap (s); null = no timeout setting. */
  timeout: { default: number; max: number } | null;
  disabled: boolean;
};

// ---------- Definitions ----------

/** Where a workflow came from: the Blank start, a template, or the builder agent. */
export type WorkflowOrigin = "user" | "template" | "agent";

/** The row's own status (plan 50 R10): an agent's draft is `draft` until the user Saves it. */
export type WorkflowRowStatus = "draft" | "active" | "archived";

/** "Notify me" (plan 50 D6: stored only; delivery is plan 04's). */
export type WorkflowNotifyMode = "never" | "needs_me" | "every_run";
export type WorkflowNotify = { mode: WorkflowNotifyMode; email: boolean };

export type Workflow = {
  id: string;
  name: string;
  description: string | null;
  /**
   * The LIVE (published) spec — what schedules and Run use. Null before the
   * first Publish, and on list rows.
   */
  spec: WorkflowSpec | null;
  /** The autosaved draft (may be invalid); single-workflow answers only, null on list rows. */
  draft: WorkflowSpec | null;
  /** The draft's compare-and-set revision (`PUT …/draft`, `POST …/publish`). */
  draftRev: number;
  /** The newest kept version (0 before the first Publish). */
  latestVersionNo: number | null;
  /** The published version runs use; null: never published ("not live yet"). */
  liveVersionNo: number | null;
  /** The draft differs from live (list rows too: the Automations page's "Unpublished changes"). */
  unpublishedChanges: boolean | null;
  origin: WorkflowOrigin;
  /** Absent from an older bridge (then `active`). */
  status?: WorkflowRowStatus;
  /** The conversation the Workflow builder made it in (`origin: "agent"`); null otherwise. */
  sourceConversationId?: string | null;
  notify: WorkflowNotify;
  createdAt: string | null;
  updatedAt: string | null;
  /**
   * The schedule set by the workflow's `trigger.schedule` start node; absent or
   * null when it only runs by hand (and from a bridge that does not send it yet).
   */
  schedule?: WorkflowSchedule | null;
  /**
   * The newest run of any trigger (manual, scheduled): null when it never ran,
   * absent from a bridge that does not send it yet.
   */
  lastRun?: WorkflowLastRun | null;
};

/** A workflow's newest run, as its Automations row reads it (`WorkflowOut.lastRun`). */
export type WorkflowLastRun = {
  id: string;
  /** The run's raw status; the row maps it to its chip. */
  status: WorkflowRunStatus;
  startedAt: string;
  finishedAt: string | null;
  /** How it started: `manual` ("Run now", the API) or `schedule`. */
  trigger: string;
};

export type WorkflowScheduleStatus = "active" | "paused" | "finished";

/** A scheduled workflow's timing, as the Automations page's workflow card reads it. */
export type WorkflowSchedule = {
  status: WorkflowScheduleStatus;
  /** The start node's schedule kind (`cron`, `interval`, `one_off`). */
  kind: string;
  spec: Record<string, unknown>;
  timezone: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  /** What it does with a run it missed (`once` | `skip`); `once` from an older bridge. */
  missed?: string;
};

// ---------- History (kept versions) ----------

/**
 * One kept version, as the builder's History panel lists it: no spec, a
 * summary read off it. `restoredFrom` names the version a restore copied — a
 * restore appends a version, it never rewrites one.
 */
export type WorkflowVersionSummary = {
  versionNo: number;
  createdAt: string | null;
  createdBy: string;
  restoredFrom: number | null;
  name: string;
  description: string;
  nodeCount: number;
  edgeCount: number;
};

/** A page of versions, newest first; `nextBefore` asks for the older ones. */
export type WorkflowVersionPage = {
  items: WorkflowVersionSummary[];
  nextBefore: number | null;
};

/** One kept version with its whole spec (the diff, the preview, the restore). */
export type WorkflowVersionDetail = {
  versionNo: number;
  createdAt: string | null;
  createdBy: string;
  restoredFrom: number | null;
  spec: WorkflowSpec;
};

// ---------- Runs ----------

export type WorkflowRunStatus = "queued" | "running" | "waiting" | "succeeded" | "failed" | "cancelled";

/** A live run (the published version) or a test run (a snapshot of the draft, plan 50 R7). */
export type WorkflowRunMode = "live" | "test";

export type WorkflowRun = {
  id: string;
  workflowId: string;
  workflowName: string;
  /** The live version it ran; always null for a test run. */
  versionNo: number | null;
  mode: WorkflowRunMode;
  /** A test run: the draft snapshot it ran (`GET …/test-snapshots/{id}`). */
  testSnapshotId: string | null;
  /** A test run from a step (Execute step, Run from here): where it entered, and where it stopped. */
  startAt: string | null;
  stopAt: string | null;
  /** Run from here: the finished run it continued. */
  forkedFromRunId: string | null;
  triggerKind: string;
  status: WorkflowRunStatus;
  error: string | null;
  eventCount: number;
  startedAt: string;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type WorkflowRunPage = { items: WorkflowRun[]; nextCursor: string | null };

/** One persisted AG-UI event. `payload` is the raw AG-UI event (incl. its `workflow` envelope). */
export type WorkflowRunEvent = {
  seq: number;
  type: string;
  nodeId: string | null;
  executionId: string | null;
  parentExecutionId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
};

export type WorkflowRunDetail = {
  run: WorkflowRun;
  inputs: Record<string, unknown>;
  events: WorkflowRunEvent[];
  hasMoreEvents: boolean;
};

/** Frames of `GET /v1/workflow-runs/{user}/{run}/events/stream`. */
export type WorkflowRunStreamFrame =
  | { type: "status"; run: WorkflowRun }
  | { type: "event"; event: WorkflowRunEvent };

export type WorkflowApprovalDecision = "approve" | "reject";

// ---------- Test runs and pinned outputs (plan 50 R7) ----------

/**
 * `POST …/test-runs`: run the current draft. Test the workflow `{inputs}`;
 * Execute step `startAt = stopAt = step`; Run from here `startAt` +
 * `forkFromRunId` (a finished run to continue).
 */
export type WorkflowTestRunRequest = {
  inputs: Record<string, unknown>;
  startAt?: string | null;
  stopAt?: string | null;
  forkFromRunId?: string | null;
};

/** The draft a test run ran (`GET …/test-snapshots/{id}`). */
export type WorkflowTestSnapshot = {
  id: string;
  workflowId: string;
  spec: WorkflowSpec;
  specHash: string;
  createdAt: string | null;
};

/** A step's pinned output: test runs use it instead of running the step; live runs never do. */
export type WorkflowPin = {
  nodeId: string;
  output: unknown;
  /** The run it was taken from; null for a typed pin. */
  sourceRunId: string | null;
  updatedAt: string | null;
};

/**
 * Why a test run did not start, read from the refusal (`lib/testRun.ts`).
 * `code` is the bridge's (`draft_invalid`, `missing_upstream`,
 * `upstream_changed`, `test_run_in_progress`, …), `no_finished_run` when Run
 * from here has nothing to continue, `unsaved` when the draft could not be
 * saved first, `error` for anything else. `nodeIds` are the steps it names;
 * `issues` a `draft_invalid`'s.
 */
export type WorkflowTestRunError = {
  code: string;
  message: string;
  nodeIds: string[];
  issues: WorkflowValidationIssue[];
};

export type WorkflowTestRunOutcome =
  | { ok: true; runId: string }
  | { ok: false; error: WorkflowTestRunError };

/** One step's Execute in the builder: the test run it started, why it didn't, and whether it is starting. */
export type WorkflowStepExecuteState = {
  runId: string | null;
  error: WorkflowTestRunError | null;
  starting: boolean;
};

/**
 * What the step editor's Test and Output & input steps need from the builder
 * (plan 50 R7): the step's pin and Execute state, and the actions.
 */
export type StepWizardTest = {
  /** The saved workflow (null until its first autosave): its runs hold the step's last output. */
  workflowId: string | null;
  pin: WorkflowPin | null;
  /** Its kind can have a pinned output (not one that picks a path). */
  pinnable: boolean;
  /** A pin or unpin of this step is on its way. */
  pinBusy: boolean;
  execute: WorkflowStepExecuteState;
  onExecute: () => void;
  /** Pin `output` (from run `sourceRunId`, none for a typed pin): null when done, else why not. */
  onPin: (output: unknown, sourceRunId: string | null) => Promise<string | null>;
  onUnpin: () => Promise<string | null>;
  /** Open another step's editor at its Test step (the step to run first). */
  onOpenStep: (nodeId: string) => void;
  /** A step's name, for the messages that name one. */
  stepName: (nodeId: string) => string;
};

/** One step's run as the step editor shows it (its Test / Output & input steps). */
export type WorkflowStepSample = {
  run: WorkflowRun;
  execution: WorkflowExecution;
};

// ---------- View model (derived from events by the run reducer) ----------

export type WorkflowExecutionStatus =
  | "running"
  | "waiting"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "skipped"
  /** A test run used the step's pinned output instead of running it (plan 50 R7). */
  | "pinned";

/** A tool call made inside one execution (from TOOL_CALL_* events). */
export type WorkflowToolCall = {
  toolCallId: string;
  name: string;
  args: unknown;
  result: unknown;
  error: boolean;
};

/** The approval an execution is paused on (from the HITL_INTERRUPT event). */
export type WorkflowPendingApproval = {
  /** `workflow.approval` (an Approval step) or `workflow.agent_approval` (an agent step's tool calls); null when absent. */
  type?: string | null;
  message: string;
  payload: unknown;
  allowedDecisions: WorkflowApprovalDecision[];
  /** An agent step's: the agent asking (its name), and the tool calls it wants to make. */
  agent?: string | null;
  actions?: WorkflowAgentAction[];
};

/** One tool call an agent step asks to make (`workflow.agent_approval` → `payload.actions`). */
export type WorkflowAgentAction = { name: string; args: unknown; description: string | null };

/**
 * What the agent of an agent step did inside the step (plan 50 R9): its own
 * events, forwarded with `executionId` `<step>#<n>/agent` and folded here
 * under the step's execution — its text and its tool calls.
 */
export type WorkflowAgentActivity = {
  agentId: string | null;
  /** The agent's display name. */
  name: string | null;
  text: string;
  toolCalls: WorkflowToolCall[];
};

/** One run of one node. Ordered by `startSeq` it is the timeline. */
export type WorkflowExecution = {
  /** `<nodeId>#<n>`. */
  executionId: string;
  nodeId: string;
  /** 1-based count of this node's executions in the run. */
  iteration: number;
  parentExecutionId: string | null;
  status: WorkflowExecutionStatus;
  startSeq: number;
  endSeq: number | null;
  startedAt: string;
  durationMs: number | null;
  /** Resolved config the node ran with (`workflow.node_input`). */
  input: unknown;
  /** `workflow.node_output.output`. */
  output: unknown;
  /** Branch it took, if the node branches. */
  branch: string | null;
  error: { code: string; message: string } | null;
  /** The try that produced the result (1-based; >1 after a retry); null before one ended or when skipped. */
  attempt?: number | null;
  /** A turned-off step: passed its input straight through. */
  skipped?: boolean;
  /** An error its "On error" handled: the run went on (`continue`) or took its error path. */
  handled?: "continue" | "error_path" | null;
  /** A test run used its pinned output (it did not run). */
  pinned?: boolean;
  /** JSON Patch ops from STATE_DELTA. */
  stateDelta: unknown[];
  toolCalls: WorkflowToolCall[];
  /** Streamed text from the node (TEXT_MESSAGE_*), joined. */
  text: string;
  approval: WorkflowPendingApproval | null;
  /** An agent step: its agent's own text and tool calls; null for every other kind. */
  agent?: WorkflowAgentActivity | null;
  /** Every raw event of this execution, for the "raw events" tab. */
  events: WorkflowRunEvent[];
};

/** A run's events folded for rendering. */
export type WorkflowRunView = {
  executions: WorkflowExecution[];
  /** nodeId → its executions, in order (graph overlay: counts + last status). */
  byNode: Record<string, WorkflowExecution[]>;
  /** Last applied seq (for resuming the live stream with `after_seq`). */
  lastSeq: number;
  /** Final output from RUN_FINISHED.result.output, if any. */
  output: unknown;
  runError: { message: string; code: string | null } | null;
};

// ---------- Workflow view (UI-only shapes) ----------

/**
 * The run view's read-only canvas menu (right-click; a long press on a
 * phone): what the graph's menu can do beyond its own fit / zoom.
 */
export type WorkflowGraphMenu = {
  /** A phone: a long press opens the menu as a sheet; the orientation is fixed. */
  mobile: boolean;
  hasRun: boolean;
  canEdit: boolean;
  canRun: boolean;
  /** Never published: Run ▸ is a test of the draft. */
  notLive: boolean;
  stepStateOf: (nodeId: string) => { ran: boolean; hasOutput: boolean };
  onDirection: (direction: WorkflowLayoutDirection) => void;
  onOpenEditor: () => void;
  onCopyRunId: () => void;
  onRunAgain: () => void;
  onOpenStep: (nodeId: string) => void;
  onCopyOutput: (nodeId: string) => void;
};

/** Props of the workflow view that fills the chat body (`features/workflows`). */
export type WorkflowViewPageProps = {
  workflowId: string;
  /** The run shown; `null` shows the latest run. */
  runId: string | null;
  /** Open another run (the route's `/runs/:runId`). */
  onSelectRun: (runId: string) => void;
  /** Open the builder on this workflow (`/workflows/:id/edit`); no Edit button without it. */
  onEdit?: () => void;
  /** Open the builder with its History panel showing; no History button without it. */
  onHistory?: () => void;
  /** After the workflow was deleted (from the ⋯ menu); no Delete without it. */
  onDeleted?: () => void;
};

/** The details panel's tabs. */
export type WorkflowDetailTab = "input" | "output" | "state" | "tools";

/**
 * One row of the execution timeline: an execution plus where it sits in the
 * git-graph-like lanes. `depth` is how many `parentExecutionId` hops lie above
 * it (a loop's body is one deeper than the loop); `rails` are the lane levels
 * that carry a vertical line through this row.
 */
/** The run panel's tabs: the outcome, or the steps that led to it. */
export type WorkflowRunPanelTab = "result" | "steps";

export type WorkflowTimelineRow = {
  execution: WorkflowExecution;
  depth: number;
  rails: number[];
  label: string;
  /** The step's kind (its icon and accent); empty when the node is no longer in the spec. */
  kind: string;
  kindLabel: string;
  /** How many times this execution's node ran in the run; "pass N" shows only above 1. */
  passes: number;
};

/** The Run dialog's form values: text for every field but a boolean's switch. */
export type WorkflowInputDraft = Record<string, string | boolean>;

/** The Run dialog's field errors, by input name. */
export type WorkflowInputErrors = Record<string, string>;

/** One JSON Patch op of an execution's STATE_DELTA, as the State tab lists it. */
export type WorkflowStatePatchOp = { op: string; path: string; value: unknown; hasValue: boolean };

/** One thing an execution saved to the run's state, as the State tab lists it. */
export type WorkflowStateWrite = {
  /** Its result, an llm conversation turn, or a variable. */
  kind: "output" | "conversation" | "field";
  /** Short verb: Saved, Added, Set. */
  action: string;
  /** Where it landed, as a template path (`nodes.fetch.output`, `state.count`). */
  path: string;
  /** One line on what it means; may be empty. */
  note: string;
  value: unknown;
  hasValue: boolean;
};

/** The execution the user picked in the workflow view, tied to the run it belongs to. */
export type WorkflowExecutionPick = { runId: string; executionId: string };

// ---------- Shared canvas node (view graph + builder use the same card) ----------

/** `data` of a React Flow node rendered by `WorkflowNodeCard`, in both the run view and the builder. */
/** A sticky note on the builder's canvas (plan 50 R3): what its card shows and does. */
export type WorkflowNoteCardData = {
  noteId: string;
  text: string;
  /** Its width (px); the default when the spec has none. */
  width: number;
  /** Folded to its first line (Collapse notes; not saved). */
  collapsed: boolean;
  /** A phone: read only (a phone does not save hand edits to the canvas). */
  readOnly: boolean;
  /** Open in its editor (a new note, or Edit from the menu). */
  editing: boolean;
  onText: (noteId: string, text: string) => void;
  onWidth: (noteId: string, width: number) => void;
  onDelete: (noteId: string) => void;
  onEditingChange: (noteId: string | null) => void;
};

export type WorkflowNodeCardData = {
  nodeId: string;
  kind: string;
  label: string;
  /** Catalogue entry (label, group, branches); null while the catalogue loads. */
  kindInfo: WorkflowNodeKindInfo | null;
  mode: "view" | "edit";
  /** Branch names this node can take → one source handle each (empty = one plain source handle). */
  branches: string[];
  /** Triggers have no target handle. */
  isTrigger: boolean;
  /** View mode: overlay from the run. */
  status?: WorkflowExecutionStatus | null;
  executionCount?: number;
  /** Edit mode: validation problems on this node. */
  issueCount?: number;
  /** The picked node (details panel / inspector): outlined. */
  selected?: boolean;
  /** View mode: the run touched other nodes but not this one yet — drawn a little faded. */
  dimmed?: boolean;
  /** View mode: the branch its last finished execution took — lit on its source handle. */
  takenBranch?: string | null;
  /** Edit mode: at least one issue is an error (red badge), not only warnings. */
  hasErrors?: boolean;
  /**
   * A compact line under the label — the schedule trigger's cadence and next
   * run ("Every day · next 08:00") or "Paused"; from the node's config in
   * edit mode, from the workflow's live schedule in the run view.
   */
  subtitle?: string | null;
  /** The subtitle reads as paused (muted, with a pause glyph). */
  subtitlePaused?: boolean;
  /** Edit mode, an LLM step: its model spec, whose availability the card shows (plan 47). */
  modelSpec?: string | null;
  /** Edit mode: when set, a delete action comes up on hover, focus or selection. */
  onDelete?: (nodeId: string) => void;
  /** Which way the canvas reads (default left → right): handles left/right or top/bottom. */
  direction?: "LR" | "TB";
  /** Edit mode: the source handles that already lead somewhere ("" = the plain one); the rest get a "+". */
  wired?: string[];
  /** Edit mode: "+" past a dangling handle (`branch` null = the plain output), at that button. */
  onAdd?: (nodeId: string, branch: string | null, rect: DOMRect) => void;
  /** A touch long-press lifted this step: it rides above the rest. */
  carried?: boolean;
  /**
   * The step also has its plain output beside `branches` (a kind that does not
   * branch, with an `error` path): the plain handle stays.
   */
  plainOut?: boolean;
  /** Edit mode: the step is turned off (drawn dimmed and dashed, "Off"). */
  off?: boolean;
  /** Edit mode: test runs use its pinned output ("Pinned"). */
  pinned?: boolean;
  /** View mode: the try its last execution ended on, when it was retried (>1). */
  attempt?: number | null;
};

/**
 * How an edge reads on the canvas. `taken` — its source last went this way;
 * `running` — taken, into a node that is running now (a flowing dash);
 * `failed` — taken, into a node that failed; `untaken` — its source finished
 * and went another way (muted). None set: plain, not reached yet.
 */
export type WorkflowEdgeTone = "idle" | "taken" | "running" | "failed" | "untaken";

/** `data` of a React Flow edge rendered by `WorkflowEdge`, in both the run view and the builder. */
export type WorkflowEdgeData = {
  mode: "view" | "edit";
  /** Branch name on the source (its label pill); null for a plain edge. */
  branch: string | null;
  /** View mode: overlay from the run (see `WorkflowEdgeTone`). */
  taken?: boolean;
  running?: boolean;
  failed?: boolean;
  untaken?: boolean;
  /**
   * The edge closes a loop (its target sits left of its source): drawn as an
   * arc under the cards instead of a curve through them. `floorY` is the
   * arc's lowest y in flow coordinates (`backEdgeFloor` in features/workflows/lib/layout).
   */
  back?: boolean;
  floorY?: number;
  /** Edit mode: delete this edge (else the edge is removed through React Flow's `deleteElements`). */
  onDelete?: (edgeId: string) => void;
  /** Which way the canvas reads (default left → right). */
  direction?: "LR" | "TB";
  /** Edit mode: "+" on the edge inserts a step there (the picker opens at the button). */
  onInsert?: (edgeId: string, rect: DOMRect) => void;
  /** Part of a fan-out or fan-in: on touch, its insert "+" shows only once the edge is picked. */
  dense?: boolean;
  /** A step dragged from the picker is over this edge: dropping inserts it here (highlighted). */
  drop?: boolean;
  /** Top → bottom: the x of a back-edge's side run (flow coordinates), left of the cards. */
  sideX?: number;
};
