/**
 * Run-status sets, mirroring the bridge (`dialogue_bridge/engine/automation/workflow_runs/state.py`):
 *
 * - **active** — a leg is (or is about to be) streaming: follow the event stream;
 * - **live** — not over yet: active, or paused on an approval (`waiting`);
 * - **terminal** — over for good.
 */
import { i18n } from "@/shared/lib/i18n";
import type { WorkflowRunStatus } from "@/shared/lib/types";

const ACTIVE_RUN_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set(["queued", "running"]);
const LIVE_RUN_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set([
  "queued",
  "running",
  "waiting",
]);
export const TERMINAL_RUN_STATUSES: ReadonlySet<WorkflowRunStatus> = new Set([
  "succeeded",
  "failed",
  "cancelled",
]);

export const isActiveRunStatus = (status: WorkflowRunStatus | null | undefined): boolean =>
  !!status && ACTIVE_RUN_STATUSES.has(status);

export const isLiveRunStatus = (status: WorkflowRunStatus | null | undefined): boolean =>
  !!status && LIVE_RUN_STATUSES.has(status);

/** What a start answered with 409 (the workflow already has a live run) reads as, in the interface language. */
export const liveRunMessage = (): string => i18n.t("workflows:run.alreadyLive");
