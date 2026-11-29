/**
 * What an Automations row says, for both tabs: its one status chip and its
 * one meta line. Schedules: Active / Paused (or Running, Failed, Finished)
 * and "agent · cadence · next run". Workflows: the last scheduled run's
 * outcome and "cadence · next · last run · version".
 *
 * Why one place: the audit found the same state said three times on a card
 * (chip, "Paused — no upcoming runs", a last-run dot). Each fact now has one
 * home: the state in the chip, the timing in the meta line. Pure: no React.
 */
import type {
  AutomationMetaPart,
  AutomationRowStatus,
  ScheduledTask,
  Workflow,
} from "@/shared/lib/types";
import { describeSchedule, formatRelative, parseMaybeUtc } from "@/shared/lib/schedule";
import { describeWorkflowSchedule } from "@/shared/lib/workflowSchedule";
import { foreignTimezone, taskStatusKind } from "@/features/automations/lib/schedule";

/** A schedule's chip. A live run wins, as it does for the status filter. */
export function scheduleRowStatus(task: Pick<ScheduledTask, "liveStatus" | "status">): AutomationRowStatus {
  switch (taskStatusKind(task)) {
    case "running":
      return { label: "Running", tone: "running", pulse: true };
    case "paused":
      return { label: "Paused", tone: "warning" };
    case "failed":
      return { label: "Failed", tone: "danger" };
    case "completed":
      return { label: "Finished", tone: "neutral" };
    default:
      return { label: "Active", tone: "success" };
  }
}

/** The name a schedule goes by everywhere (row, menu, delete confirm). */
export const scheduleName = (task: Pick<ScheduledTask, "title" | "prompt">): string =>
  task.title?.trim() || task.prompt || "Untitled schedule";

/**
 * A schedule's meta line: its agent, its cadence, then what happens next —
 * the next run while active, else the last run (a paused schedule's state is
 * already in its chip). A failed last run is flagged, with the error as its
 * tooltip.
 */
export function scheduleRowMeta(task: ScheduledTask, now: Date): AutomationMetaPart[] {
  const kind = taskStatusKind(task);
  const tz = foreignTimezone(task);
  const parts: AutomationMetaPart[] = [
    { text: task.agentName || "Agent" },
    { text: `${describeSchedule(task)}${tz ? ` (${tz})` : ""}` },
  ];
  const failed =
    kind === "lastFailed" || String(task.lastRunStatus ?? task.liveStatus ?? "") === "failed";
  if (kind === "running") parts.push({ text: "Running now" });
  else if (task.status === "active" && task.nextRunAt)
    parts.push({ text: `Next ${formatRelative(task.nextRunAt, now)}` });
  else if (task.lastRunAt && !failed)
    parts.push({ text: `Last run ${formatRelative(task.lastRunAt, now)}` });
  else if (!task.lastRunAt) parts.push({ text: task.status === "active" ? "No upcoming runs" : "Not run yet" });
  if (failed && kind !== "running")
    parts.push({ text: "Last run failed", danger: true, title: task.lastError ?? undefined });
  return parts;
}

/** A schedule fire's status as the bridge records it → the workflow row's chip. */
const WORKFLOW_RUN_STATUS: Record<string, AutomationRowStatus> = {
  queued: { label: "Running", tone: "running", pulse: true },
  started: { label: "Running", tone: "running", pulse: true },
  running: { label: "Running", tone: "running", pulse: true },
  waiting: { label: "Waiting", tone: "warning", pulse: true },
  succeeded: { label: "Succeeded", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

/**
 * A workflow's chip: its last scheduled run's outcome, "Not run" before the
 * schedule's first fire. Null for a workflow run only by hand — the list
 * carries no last run for those (reading the runs per row would cost one
 * request per workflow), so the row says nothing rather than guess.
 */
export function workflowRunStatus(workflow: Workflow): AutomationRowStatus | null {
  const schedule = workflow.schedule ?? null;
  if (!schedule) return null;
  if (!schedule.lastRunAt) return { label: "Not run", tone: "neutral" };
  return (schedule.lastRunStatus && WORKFLOW_RUN_STATUS[schedule.lastRunStatus]) || null;
}

/**
 * A workflow's meta line: its schedule (with "paused" / "finished" when it is
 * not running), the next run while active, the last run when there is one —
 * or, run by hand, its last edit — and its version.
 */
export function workflowRowMeta(workflow: Workflow, now: Date): AutomationMetaPart[] {
  const schedule = workflow.schedule ?? null;
  const parts: AutomationMetaPart[] = [];
  if (schedule) {
    const state = schedule.status === "paused" ? ", paused" : schedule.status === "finished" ? ", finished" : "";
    parts.push({ text: `${describeWorkflowSchedule(schedule)}${state}` });
    if (schedule.status === "active" && schedule.nextRunAt)
      parts.push({ text: `Next ${formatRelative(parseMaybeUtc(schedule.nextRunAt), now)}` });
    if (schedule.lastRunAt)
      parts.push({ text: `Last run ${formatRelative(parseMaybeUtc(schedule.lastRunAt), now)}` });
  } else if (workflow.updatedAt) {
    parts.push({ text: `Updated ${formatRelative(parseMaybeUtc(workflow.updatedAt), now)}` });
  }
  if (workflow.latestVersionNo !== null) parts.push({ text: `v${workflow.latestVersionNo}` });
  return parts;
}
