/**
 * What an Automations row says, for both tabs: its one status chip and its
 * one meta line. Schedules: Active / Paused (or Running, Failed, Finished)
 * and "agent · cadence · next run". Workflows: the newest run's outcome,
 * whatever started it, and "cadence · next · last run · version".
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

/**
 * A run's status (or, from an older bridge, what a schedule fire recorded) →
 * the workflow row's chip. `waiting` (paused on an approval) and `cancelled`
 * keep their own words: neither is a failure.
 */
const WORKFLOW_RUN_STATUS: Record<string, AutomationRowStatus> = {
  queued: { label: "Running", tone: "running", pulse: true },
  started: { label: "Running", tone: "running", pulse: true },
  running: { label: "Running", tone: "running", pulse: true },
  waiting: { label: "Waiting", tone: "warning", pulse: true },
  succeeded: { label: "Succeeded", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "neutral" },
};

const NOT_RUN: AutomationRowStatus = { label: "Not run", tone: "neutral" };
/** Never published (plan 50 R5): nothing runs it yet, by hand or on a schedule. */
const NOT_LIVE: AutomationRowStatus = { label: "Not live yet", tone: "neutral" };

/**
 * A workflow's chip: its newest run's status (`lastRun`, any trigger — "Run
 * now", a schedule fire, the API). With no run at all it is the schedule's
 * last fire when that recorded one without a run (a fire that could not
 * start), else "Not run" — or "Not live yet" for one never published. An older bridge sends no `lastRun`: then only a
 * scheduled workflow has a chip (its last fire), and one run by hand says
 * nothing rather than guess.
 */
export function workflowRunStatus(workflow: Workflow): AutomationRowStatus | null {
  const schedule = workflow.schedule ?? null;
  if (workflow.lastRun) return WORKFLOW_RUN_STATUS[workflow.lastRun.status] ?? null;
  if (workflow.liveVersionNo === null) return NOT_LIVE;
  if (workflow.lastRun === undefined && !schedule) return null;
  if (!schedule?.lastRunAt) return NOT_RUN;
  return (schedule.lastRunStatus && WORKFLOW_RUN_STATUS[schedule.lastRunStatus]) || null;
}

/** When the workflow last ran: its newest run, else (an older bridge) its schedule's last fire. */
function lastRunAt(workflow: Workflow): string | null {
  return workflow.lastRun?.startedAt || workflow.schedule?.lastRunAt || null;
}

/**
 * A workflow's meta line: its schedule (with "paused" / "finished" when it is
 * not running) and the next run while active, then the last run of any kind
 * when there is one — or, never run and not scheduled, its last edit — and
 * its live version (none before the first Publish).
 */
export function workflowRowMeta(workflow: Workflow, now: Date): AutomationMetaPart[] {
  const schedule = workflow.schedule ?? null;
  const parts: AutomationMetaPart[] = [];
  if (schedule) {
    const state = schedule.status === "paused" ? ", paused" : schedule.status === "finished" ? ", finished" : "";
    parts.push({ text: `${describeWorkflowSchedule(schedule)}${state}` });
    if (schedule.status === "active" && schedule.nextRunAt)
      parts.push({ text: `Next ${formatRelative(parseMaybeUtc(schedule.nextRunAt), now)}` });
  }
  const lastRun = lastRunAt(workflow);
  if (lastRun) parts.push({ text: `Last run ${formatRelative(parseMaybeUtc(lastRun), now)}` });
  else if (!schedule && workflow.updatedAt)
    parts.push({ text: `Updated ${formatRelative(parseMaybeUtc(workflow.updatedAt), now)}` });
  if (workflow.liveVersionNo !== null) parts.push({ text: `v${workflow.liveVersionNo}` });
  return parts;
}

/**
 * A draft row's chip (plan 50): an unsaved Workflow builder draft runs on no
 * schedule and by no hand, so it says so in place of a run status.
 */
export const DRAFT_STATUS: AutomationRowStatus = { label: "Draft · not live", tone: "neutral" };

/** A draft row's meta line: where it came from, then its last edit. */
export function workflowDraftMeta(workflow: Workflow, now: Date): AutomationMetaPart[] {
  const parts: AutomationMetaPart[] = [
    { text: workflow.sourceConversationId ? "Made in a chat" : "Made by the Workflow builder" },
  ];
  if (workflow.updatedAt) parts.push({ text: `Updated ${formatRelative(parseMaybeUtc(workflow.updatedAt), now)}` });
  return parts;
}
