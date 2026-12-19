/**
 * Workflows API (plan 38) — the user's workflow definitions, the node
 * catalogue, and runs: their pages, detail (events included), start, resume,
 * cancel, and the live event stream.
 *
 * Definitions are the agents service's, proxied by the bridge; runs are the
 * bridge's own. Every response is mapped through the schemas in `../schemas`,
 * whose output matches the types in `types/workflows.ts` (the return types
 * below are what keeps the two in step).
 */
import type {
  Workflow,
  WorkflowApprovalDecision,
  WorkflowDraftSaved,
  WorkflowNotify,
  WorkflowOrigin,
  WorkflowSpec,
  WorkflowValidation,
  WorkflowNodeKindInfo,
  WorkflowToolCatalog,
  WorkflowPin,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowRunMode,
  WorkflowRunEvent,
  WorkflowRunPage,
  WorkflowRunStreamFrame,
  WorkflowSchedule,
  WorkflowTestRunRequest,
  WorkflowTestSnapshot,
  WorkflowVersionDetail,
  WorkflowVersionPage,
} from "../types";
import { requestJson, requestRaw, requestVoid } from "../http";
import { readSseStream } from "./sse";
import {
  WorkflowCatalogSchema,
  WorkflowDraftSavedSchema,
  WorkflowListSchema,
  WorkflowNotifySchema,
  WorkflowPinListSchema,
  WorkflowPinSchema,
  WorkflowRunDetailSchema,
  WorkflowRunPageSchema,
  WorkflowRunSchema,
  WorkflowRunStartedSchema,
  WorkflowSchema,
  WorkflowScheduleSchema,
  WorkflowTestSnapshotSchema,
  WorkflowToolCatalogSchema,
  WorkflowValidationSchema,
  WorkflowVersionDetailSchema,
  WorkflowVersionPageSchema,
  toWorkflowRunStreamFrame,
} from "../schemas";
import { WORKFLOW_RUNS_BASE_PATH, WORKFLOWS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

/** Safety valve for `getWorkflowRunDetail`'s paging: 200 pages of 5000 events. */
const MAX_DETAIL_PAGES = 200;

const enc = encodeURIComponent;
const workflowUrl = (userId: string, workflowId: string) =>
  `${WORKFLOWS_BASE_PATH}/${enc(userId)}/${enc(workflowId)}`;
const runUrl = (userId: string, runId: string) =>
  `${WORKFLOW_RUNS_BASE_PATH}/${enc(userId)}/${enc(runId)}`;

export async function listWorkflows(userId: string): Promise<Workflow[]> {
  return requestJson(`${WORKFLOWS_BASE_PATH}/${enc(userId)}`, {
    schema: WorkflowListSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowsCouldNotLoaded"),
  });
}

export async function getWorkflow(userId: string, workflowId: string): Promise<Workflow> {
  return requestJson(workflowUrl(userId, workflowId), {
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowCouldNotLoaded"),
  });
}

/** The node kinds (labels, groups, branches, config JSON Schemas). */
export async function getWorkflowCatalog(): Promise<WorkflowNodeKindInfo[]> {
  return requestJson(`${WORKFLOWS_BASE_PATH}/catalog`, {
    schema: WorkflowCatalogSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowCatalogCouldNotLoaded"),
  });
}

/** The tools a tool step may call, each with its input schema (`mcpAvailable` false: the gateway could not be read). */
export async function getWorkflowTools(): Promise<WorkflowToolCatalog> {
  return requestJson(`${WORKFLOWS_BASE_PATH}/tools`, {
    schema: WorkflowToolCatalogSchema,
    fallbackMessage: i18n.t("common:errors.api.toolsCouldNotLoaded"),
  });
}

/**
 * Create a workflow (201) with `spec` as its first **draft** (plan 50 R5):
 * nothing is live, `liveVersionNo` is null and it has no schedule until it
 * is published. The draft may be incomplete; `origin` says where it came from.
 */
export async function createWorkflow(
  userId: string,
  spec: WorkflowSpec,
  origin: Exclude<WorkflowOrigin, "agent"> = "user",
): Promise<Workflow> {
  return requestJson(`${WORKFLOWS_BASE_PATH}/${enc(userId)}`, {
    method: "POST",
    csrf: true,
    body: { spec, origin },
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowCouldNotCreated"),
  });
}

/**
 * Autosave the draft, compare-and-set on `draftRev`. Resolves to the new
 * revision and the saved draft's strict issues. Another tab's newer save is a
 * 409 whose `detailObject` is `{code: "stale_draft", draftRev}`.
 */
export async function saveWorkflowDraft(
  userId: string,
  workflowId: string,
  spec: WorkflowSpec,
  draftRev: number,
): Promise<WorkflowDraftSaved> {
  return requestJson(`${workflowUrl(userId, workflowId)}/draft`, {
    method: "PUT",
    csrf: true,
    body: { spec, draftRev },
    schema: WorkflowDraftSavedSchema,
    fallbackMessage: i18n.t("common:errors.api.draftCouldNotSaved"),
  });
}

/**
 * Publish the draft at `draftRev`: strict-checked, kept as a version when it
 * differs from live, and made live (the schedule re-synced). 409
 * `stale_draft`; 422 `publish_invalid` with `detailObject.errors`.
 */
export async function publishWorkflow(userId: string, workflowId: string, draftRev: number): Promise<Workflow> {
  return requestJson(`${workflowUrl(userId, workflowId)}/publish`, {
    method: "POST",
    csrf: true,
    body: { draftRev },
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowCouldNotPublished"),
  });
}

/**
 * Discard the draft's unpublished changes: the live version becomes the
 * draft again (a new `draftRev`); nothing live changes. Only at `draftRev` —
 * the changes the user saw — else 409 `stale_draft`; 409 `nothing_live` for a
 * workflow never published.
 */
export async function discardWorkflowChanges(userId: string, workflowId: string, draftRev: number): Promise<Workflow> {
  return requestJson(`${workflowUrl(userId, workflowId)}/draft/reset`, {
    method: "POST",
    csrf: true,
    body: { draftRev },
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.changesCouldNotDiscarded"),
  });
}

/**
 * Save a draft the Workflow builder made in a chat (plan 50 R10): it becomes
 * a normal draft (`status: "active"`), listed in the Workflows area and the
 * sidebar. Nothing is published. Idempotent.
 */
export async function saveAgentWorkflow(userId: string, workflowId: string): Promise<Workflow> {
  return requestJson(`${workflowUrl(userId, workflowId)}/save`, {
    method: "POST",
    csrf: true,
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.draftCouldNotSaved"),
  });
}

/**
 * Discard an unsaved draft the Workflow builder made (plan 50 R10): it, its
 * test runs, schedule and trigger are gone (204). 409 `not_discardable` for a
 * saved or published workflow (those are deleted instead); 404 when gone.
 */
export async function discardAgentWorkflow(userId: string, workflowId: string): Promise<void> {
  await requestVoid(`${workflowUrl(userId, workflowId)}/discard`, {
    method: "POST",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.draftCouldNotDiscarded"),
  });
}

/** "Notify me": stored only (plan 50 D6). */
export async function setWorkflowNotify(
  userId: string,
  workflowId: string,
  notify: WorkflowNotify,
): Promise<WorkflowNotify> {
  return requestJson(`${workflowUrl(userId, workflowId)}/notify`, {
    method: "PUT",
    csrf: true,
    body: { mode: notify.mode, email: notify.email },
    schema: WorkflowNotifySchema,
    fallbackMessage: i18n.t("common:errors.api.notificationSettingCouldNotSaved"),
  });
}

/** Delete a workflow and its run history (live runs are cancelled first, server-side). */
export async function deleteWorkflow(userId: string, workflowId: string): Promise<void> {
  await requestVoid(workflowUrl(userId, workflowId), {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.workflowCouldNotDeleted"),
  });
}

/**
 * Pause a workflow's schedule (its `trigger.schedule` start node keeps it;
 * it just stops firing). Idempotent; a finished schedule stays finished. 404
 * when the workflow has no schedule.
 */
export async function pauseWorkflowSchedule(
  userId: string,
  workflowId: string,
): Promise<WorkflowSchedule> {
  return requestJson(`${workflowUrl(userId, workflowId)}/schedule/pause`, {
    method: "POST",
    csrf: true,
    schema: WorkflowScheduleSchema,
    fallbackMessage: i18n.t("common:errors.api.scheduleCouldNotPaused"),
  });
}

/** Resume a paused schedule from its next future slot (missed slots are not backfilled). */
export async function resumeWorkflowSchedule(
  userId: string,
  workflowId: string,
): Promise<WorkflowSchedule> {
  return requestJson(`${workflowUrl(userId, workflowId)}/schedule/resume`, {
    method: "POST",
    csrf: true,
    schema: WorkflowScheduleSchema,
    fallbackMessage: i18n.t("common:errors.api.scheduleCouldNotResumed"),
  });
}

/** One page of a workflow's kept versions, newest first; pass `nextBefore` back for older ones. */
export async function listWorkflowVersions(
  userId: string,
  workflowId: string,
  before?: number | null,
): Promise<WorkflowVersionPage> {
  const query = before ? `?before=${Math.trunc(before)}` : "";
  return requestJson(`${workflowUrl(userId, workflowId)}/versions${query}`, {
    schema: WorkflowVersionPageSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowSHistoryCouldNot"),
  });
}

/** One kept version with its whole spec. */
export async function getWorkflowVersion(
  userId: string,
  workflowId: string,
  versionNo: number,
): Promise<WorkflowVersionDetail> {
  return requestJson(`${workflowUrl(userId, workflowId)}/versions/${Math.trunc(versionNo)}`, {
    schema: WorkflowVersionDetailSchema,
    fallbackMessage: i18n.t("common:errors.api.versionCouldNotLoaded"),
  });
}

/**
 * Restore a kept version: its spec is copied **into the draft** (a new
 * `draftRev`); live and the schedule are unchanged until Publish.
 */
export async function restoreWorkflowVersion(
  userId: string,
  workflowId: string,
  versionNo: number,
): Promise<Workflow> {
  return requestJson(`${workflowUrl(userId, workflowId)}/versions/${Math.trunc(versionNo)}/restore`, {
    method: "POST",
    csrf: true,
    schema: WorkflowSchema,
    fallbackMessage: i18n.t("common:errors.api.versionCouldNotRestored"),
  });
}

/**
 * Dry-run the validator over a spec: every issue at once, nothing saved.
 * `strict` adds Publish's checks (and its warnings).
 */
export async function validateWorkflow(
  spec: WorkflowSpec,
  { strict = false }: { strict?: boolean } = {},
): Promise<WorkflowValidation> {
  return requestJson(`${WORKFLOWS_BASE_PATH}/validate${strict ? "?strict=true" : ""}`, {
    method: "POST",
    csrf: true,
    body: { spec },
    schema: WorkflowValidationSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowCouldNotChecked"),
  });
}

/**
 * One page of a workflow's runs, newest first; pass `nextCursor` back for the
 * next. `mode` keeps live or test runs only (default: both).
 */
export async function listWorkflowRuns(
  userId: string,
  workflowId: string,
  cursor?: string | null,
  mode?: WorkflowRunMode,
): Promise<WorkflowRunPage> {
  const params = new URLSearchParams();
  if (cursor) params.set("cursor", cursor);
  if (mode) params.set("mode", mode);
  const search = params.toString();
  const query = search ? `?${search}` : "";
  return requestJson(`${workflowUrl(userId, workflowId)}/runs${query}`, {
    schema: WorkflowRunPageSchema,
    fallbackMessage: i18n.t("common:errors.api.workflowSRunsCouldNot"),
  });
}

/**
 * A run with ALL its events: the bridge pages a long run's events
 * (`hasMoreEvents`), so this follows the pages, each from the last `seq` seen,
 * until the log is complete. The returned `hasMoreEvents` is therefore false
 * unless the safety cap was hit.
 */
export async function getWorkflowRunDetail(
  userId: string,
  runId: string,
): Promise<WorkflowRunDetail> {
  const fetchPage = (afterSeq: number) =>
    requestJson(`${runUrl(userId, runId)}${afterSeq > 0 ? `?after_seq=${afterSeq}` : ""}`, {
      schema: WorkflowRunDetailSchema,
      fallbackMessage: i18n.t("common:errors.api.runCouldNotLoaded"),
    });
  const first = await fetchPage(0);
  const events: WorkflowRunEvent[] = [...first.events];
  let latest = first;
  let pages = 1;
  while (latest.hasMoreEvents && latest.events.length > 0 && pages < MAX_DETAIL_PAGES) {
    latest = await fetchPage(events[events.length - 1].seq);
    events.push(...latest.events);
    pages += 1;
  }
  // The newest page carries the freshest run status.
  return { run: latest.run, inputs: first.inputs, events, hasMoreEvents: latest.hasMoreEvents };
}

/**
 * Start a run of the LIVE version; resolves to its id. 409 while the workflow
 * already has a live run, or (`not_live`) before its first Publish.
 */
export async function startWorkflowRun(
  userId: string,
  workflowId: string,
  inputs: Record<string, unknown>,
): Promise<string> {
  const data = await requestJson(`${workflowUrl(userId, workflowId)}/runs`, {
    method: "POST",
    csrf: true,
    body: { inputs },
    schema: WorkflowRunStartedSchema,
    fallbackMessage: i18n.t("common:errors.api.runCouldNotStarted"),
  });
  return data.runId;
}

/**
 * Start a **test run** of the current draft (plan 50 R7); resolves to its id.
 * Nothing needs publishing. Refusals carry `detailObject.code`
 * (`draft_invalid`, `missing_upstream`, `upstream_changed`, …): read them
 * with `testRunErrorOf` (`features/workflows/lib/testRun`).
 */
export async function startWorkflowTestRun(
  userId: string,
  workflowId: string,
  request: WorkflowTestRunRequest,
): Promise<string> {
  const body: Record<string, unknown> = { inputs: request.inputs };
  if (request.startAt) body.startAt = request.startAt;
  if (request.stopAt) body.stopAt = request.stopAt;
  if (request.forkFromRunId) body.forkFromRunId = request.forkFromRunId;
  const data = await requestJson(`${workflowUrl(userId, workflowId)}/test-runs`, {
    method: "POST",
    csrf: true,
    body,
    schema: WorkflowRunStartedSchema,
    fallbackMessage: i18n.t("common:errors.api.testRunCouldNotStarted"),
  });
  return data.runId;
}

/** The draft a test run ran (its graph in the run view). */
export async function getWorkflowTestSnapshot(
  userId: string,
  workflowId: string,
  snapshotId: string,
): Promise<WorkflowTestSnapshot> {
  return requestJson(`${workflowUrl(userId, workflowId)}/test-snapshots/${enc(snapshotId)}`, {
    schema: WorkflowTestSnapshotSchema,
    fallbackMessage: i18n.t("common:errors.api.testedDraftCouldNotLoaded"),
  });
}

/** Every pinned output of a workflow. */
export async function listWorkflowPins(userId: string, workflowId: string): Promise<WorkflowPin[]> {
  return requestJson(`${workflowUrl(userId, workflowId)}/pins`, {
    schema: WorkflowPinListSchema,
    fallbackMessage: i18n.t("common:errors.api.pinnedOutputsCouldNotLoaded"),
  });
}

/**
 * Pin `output` on a step (any JSON ≤ 64 KiB; `sourceRunId` the run it came
 * from, none for a typed pin). 422 `pin_unsupported` for a step that picks
 * a path, `unknown_step` when the draft has no such step.
 */
export async function setWorkflowPin(
  userId: string,
  workflowId: string,
  nodeId: string,
  output: unknown,
  sourceRunId?: string | null,
): Promise<WorkflowPin> {
  return requestJson(`${workflowUrl(userId, workflowId)}/pins/${enc(nodeId)}`, {
    method: "PUT",
    csrf: true,
    // `output` is required and may be null: always sent.
    body: { output: output === undefined ? null : output, ...(sourceRunId ? { sourceRunId } : {}) },
    schema: WorkflowPinSchema,
    fallbackMessage: i18n.t("common:errors.api.outputCouldNotPinned"),
  });
}

/** Unpin a step (204, also when it had no pin). */
export async function deleteWorkflowPin(userId: string, workflowId: string, nodeId: string): Promise<void> {
  await requestVoid(`${workflowUrl(userId, workflowId)}/pins/${enc(nodeId)}`, {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.pinCouldNotRemoved"),
  });
}

/**
 * Save one HTTP request step's secret header value (plan 50 §9). Write-only:
 * the answer is a 204 and no route ever returns the value; the draft then
 * holds `[saved secret]` for it. 422 `not_secret_header` / `unknown_step`.
 */
export async function putWorkflowHeaderSecret(
  userId: string,
  workflowId: string,
  body: { nodeId: string; header: string; value: string },
): Promise<void> {
  await requestVoid(`${workflowUrl(userId, workflowId)}/header-secrets`, {
    method: "PUT",
    csrf: true,
    body,
    fallbackMessage: i18n.t("common:errors.api.valueCouldNotSaved"),
  });
}

/** Remove a step's saved header value (204, also when there was none). */
export async function deleteWorkflowHeaderSecret(
  userId: string,
  workflowId: string,
  nodeId: string,
  header: string,
): Promise<void> {
  const query = new URLSearchParams({ nodeId, header });
  await requestVoid(`${workflowUrl(userId, workflowId)}/header-secrets?${query.toString()}`, {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.valueCouldNotRemoved"),
  });
}

/** Answer the approval a `waiting` run is paused on (409 when it is not waiting). */
export async function resumeWorkflowRun(
  userId: string,
  runId: string,
  decision: WorkflowApprovalDecision,
  comment?: string,
): Promise<WorkflowRun> {
  const trimmed = comment?.trim();
  return requestJson(`${runUrl(userId, runId)}/resume`, {
    method: "POST",
    csrf: true,
    body: { decision, ...(trimmed ? { comment: trimmed } : {}) },
    schema: WorkflowRunSchema,
    fallbackMessage: i18n.t("common:errors.api.approvalCouldNotSent"),
  });
}

/** Cancel a queued, running or waiting run; a finished one comes back as is. */
export async function cancelWorkflowRun(userId: string, runId: string): Promise<WorkflowRun> {
  return requestJson(`${runUrl(userId, runId)}/cancel`, {
    method: "POST",
    csrf: true,
    schema: WorkflowRunSchema,
    fallbackMessage: i18n.t("common:errors.api.runCouldNotCancelled"),
  });
}

/**
 * Follow a run's event stream (SSE): its status, the stored events after
 * `afterSeq`, then the live tail. Resolves when the server closes the stream
 * (the run finished or paused for an approval) and rejects on a transport
 * error; abort `signal` to stop. Reconnecting is the caller's job — it passes
 * the last `seq` it applied.
 *
 * Read with `fetch` rather than `EventSource` so the request goes through the
 * shared transport (credentials, the silent 401 refresh-and-retry) like every
 * other call. `: keep-alive` comments and `id:` lines are skipped: the seq is in
 * the event itself.
 */
export async function streamWorkflowRunEvents(
  userId: string,
  runId: string,
  afterSeq: number,
  onFrame: (frame: WorkflowRunStreamFrame) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await requestRaw(
    `${runUrl(userId, runId)}/events/stream?after_seq=${Math.max(0, afterSeq)}`,
    {
      accept: "text/event-stream",
      signal,
      fallbackMessage: i18n.t("common:errors.api.runSLiveUpdatesCould"),
    },
  );
  if (!res.body) return;
  await readSseStream(res.body, ({ data }) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    const frame = toWorkflowRunStreamFrame(parsed);
    if (frame) onFrame(frame);
  });
}
