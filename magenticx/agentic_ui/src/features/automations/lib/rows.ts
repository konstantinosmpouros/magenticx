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
import { i18n } from "@/shared/lib/i18n";
import { formatDate } from "@/shared/lib/i18n/format";
import { clock, describeSchedule, formatRelative, parseMaybeUtc } from "@/shared/lib/schedule";
import { describeWorkflowSchedule } from "@/shared/lib/workflowSchedule";
import { foreignTimezone, taskStatusKind } from "@/features/automations/lib/schedule";

/** A schedule's chip. A live run wins, as it does for the status filter. */
export function scheduleRowStatus(task: Pick<ScheduledTask, "liveStatus" | "status">): AutomationRowStatus {
  switch (taskStatusKind(task)) {
    case "running":
      return { label: i18n.t("automations:status.running"), tone: "running", pulse: true };
    case "paused":
      return { label: i18n.t("automations:status.paused"), tone: "warning" };
    case "failed":
      return { label: i18n.t("automations:status.failed"), tone: "danger" };
    case "completed":
      return { label: i18n.t("automations:status.finished"), tone: "neutral" };
    default:
      return { label: i18n.t("automations:status.active"), tone: "success" };
  }
}

/** The name a schedule goes by everywhere (row, menu, delete confirm). */
export const scheduleName = (task: Pick<ScheduledTask, "title" | "prompt">): string =>
  task.title?.trim() || task.prompt || i18n.t("automations:row.untitled");

/** Its cadence in words, with its timezone when that is not the reader's. */
export function scheduleCadence(task: ScheduledTask): string {
  const timezone = foreignTimezone(task);
  const schedule = describeSchedule(task);
  return timezone ? i18n.t("automations:row.withTimezone", { schedule, timezone }) : schedule;
}

/** Whole days from today to a moment: 0 today, 1 tomorrow, -1 yesterday. */
const daysFrom = (now: Date, date: Date): number =>
  Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );

const timeOf = (date: Date): string => clock(date.getHours(), date.getMinutes());

const dayOf = (date: Date, now: Date): string =>
  formatDate(date, {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });

/** When it runs next ("Next run tomorrow at 08:00"), or why it does not. */
export function scheduleNextLine(task: Pick<ScheduledTask, "status" | "nextRunAt">, now: Date): string {
  if (task.status === "paused") return i18n.t("automations:status.paused");
  if (task.status === "completed") return i18n.t("automations:status.finished");
  if (task.status === "failed") return i18n.t("automations:status.failed");
  if (!task.nextRunAt) return i18n.t("automations:row.noUpcoming");
  const time = timeOf(task.nextRunAt);
  const days = daysFrom(now, task.nextRunAt);
  if (days === 0) return i18n.t("automations:schedule.nextToday", { time });
  if (days === 1) return i18n.t("automations:schedule.nextTomorrow", { time });
  return i18n.t("automations:schedule.nextOn", { day: dayOf(task.nextRunAt, now), time });
}

/** When a run started: "Today, 08:00", "Yesterday, 16:42", "Tue 29 Dec, 08:00". */
export function scheduleRunWhen(startedAt: Date, now: Date): string {
  const time = timeOf(startedAt);
  const days = daysFrom(now, startedAt);
  if (days === 0) return i18n.t("automations:schedule.today", { time });
  if (days === -1) return i18n.t("automations:schedule.yesterday", { time });
  return i18n.t("automations:schedule.onDay", { day: dayOf(startedAt, now), time });
}

/**
 * A schedule's meta line: its agent, its cadence, then what happens next —
 * the next run while active, else the last run (a paused schedule's state is
 * already in its chip). A failed last run is flagged, with the error as its
 * tooltip.
 */
export function scheduleRowMeta(task: ScheduledTask, now: Date): AutomationMetaPart[] {
  const kind = taskStatusKind(task);
  const parts: AutomationMetaPart[] = [
    { text: task.agentName || i18n.t("automations:row.agentFallback") },
    { text: scheduleCadence(task) },
  ];
  const failed =
    kind === "lastFailed" || String(task.lastRunStatus ?? task.liveStatus ?? "") === "failed";
  if (kind === "running") parts.push({ text: i18n.t("automations:row.runningNow") });
  else if (task.status === "active" && task.nextRunAt)
    parts.push({ text: i18n.t("automations:row.next", { when: formatRelative(task.nextRunAt, now) }) });
  else if (task.lastRunAt && !failed)
    parts.push({ text: i18n.t("automations:row.lastRun", { when: formatRelative(task.lastRunAt, now) }) });
  else if (!task.lastRunAt)
    parts.push({
      text: i18n.t(task.status === "active" ? "automations:row.noUpcoming" : "automations:row.notRunYet"),
    });
  if (failed && kind !== "running")
    parts.push({ text: i18n.t("automations:row.lastRunFailed"), danger: true, title: task.lastError ?? undefined });
  return parts;
}

/**
 * A run's status (or, from an older bridge, what a schedule fire recorded) →
 * the workflow row's chip. `waiting` (paused on an approval) and `cancelled`
 * keep their own words: neither is a failure.
 */
const WORKFLOW_RUN_STATUS: Record<
  string,
  { word: "running" | "waiting" | "succeeded" | "failed" | "cancelled"; tone: AutomationRowStatus["tone"]; pulse?: boolean }
> = {
  queued: { word: "running", tone: "running", pulse: true },
  started: { word: "running", tone: "running", pulse: true },
  running: { word: "running", tone: "running", pulse: true },
  waiting: { word: "waiting", tone: "warning", pulse: true },
  succeeded: { word: "succeeded", tone: "success" },
  failed: { word: "failed", tone: "danger" },
  cancelled: { word: "cancelled", tone: "neutral" },
};

/** A run status's chip in the interface language, or null for one it does not know. */
function runStatusChip(status: string | null | undefined): AutomationRowStatus | null {
  const entry = status ? WORKFLOW_RUN_STATUS[status] : undefined;
  if (!entry) return null;
  return {
    label: i18n.t(`automations:status.${entry.word}`),
    tone: entry.tone,
    ...(entry.pulse ? { pulse: true } : {}),
  };
}

const notRun = (): AutomationRowStatus => ({ label: i18n.t("automations:status.notRun"), tone: "neutral" });
/** Never published (plan 50 R5): nothing runs it yet, by hand or on a schedule. */
const notLive = (): AutomationRowStatus => ({ label: i18n.t("automations:status.notLive"), tone: "neutral" });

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
  if (workflow.lastRun) return runStatusChip(workflow.lastRun.status);
  if (workflow.liveVersionNo === null) return notLive();
  if (workflow.lastRun === undefined && !schedule) return null;
  if (!schedule?.lastRunAt) return notRun();
  return runStatusChip(schedule.lastRunStatus);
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
    const words = describeWorkflowSchedule(schedule);
    parts.push({
      text:
        schedule.status === "paused"
          ? i18n.t("automations:row.schedulePaused", { schedule: words })
          : schedule.status === "finished"
            ? i18n.t("automations:row.scheduleFinished", { schedule: words })
            : words,
    });
    if (schedule.status === "active" && schedule.nextRunAt)
      parts.push({
        text: i18n.t("automations:row.next", { when: formatRelative(parseMaybeUtc(schedule.nextRunAt), now) }),
      });
  }
  const lastRun = lastRunAt(workflow);
  if (lastRun)
    parts.push({ text: i18n.t("automations:row.lastRun", { when: formatRelative(parseMaybeUtc(lastRun), now) }) });
  else if (!schedule && workflow.updatedAt)
    parts.push({
      text: i18n.t("automations:row.updated", { when: formatRelative(parseMaybeUtc(workflow.updatedAt), now) }),
    });
  if (workflow.liveVersionNo !== null)
    parts.push({ text: i18n.t("automations:row.version", { version: workflow.liveVersionNo }) });
  return parts;
}

/**
 * A draft row's chip (plan 50): an unsaved Workflow builder draft runs on no
 * schedule and by no hand, so it says so in place of a run status.
 */
export const draftStatus = (): AutomationRowStatus => ({
  label: i18n.t("automations:status.draft"),
  tone: "neutral",
});

/** A draft row's meta line: where it came from, then its last edit. */
export function workflowDraftMeta(workflow: Workflow, now: Date): AutomationMetaPart[] {
  const parts: AutomationMetaPart[] = [
    {
      text: i18n.t(workflow.sourceConversationId ? "automations:row.madeInChat" : "automations:row.madeByBuilder"),
    },
  ];
  if (workflow.updatedAt)
    parts.push({
      text: i18n.t("automations:row.updated", { when: formatRelative(parseMaybeUtc(workflow.updatedAt), now) }),
    });
  return parts;
}
