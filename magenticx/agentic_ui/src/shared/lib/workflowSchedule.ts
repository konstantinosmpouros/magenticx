/**
 * A workflow's live schedule (`Workflow.schedule`, the bridge's
 * `workflow_schedules` row for its `trigger.schedule` start node) in words —
 * shared by the Automations page's workflow rows and the workflow view's
 * header and graph: the cadence, the line under it (next run, paused,
 * finished), the last scheduled run with its status, the trigger card's
 * compact subtitle, and the optimistic pause / resume. Pure: no React.
 */
import type { WorkflowSchedule } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import {
  describeSchedule,
  formatNextRunShort,
  formatRelative,
  formatRunTime,
  parseMaybeUtc,
} from "@/shared/lib/schedule";

/** The schedule in plain words ("Every weekday at 09:00"), like a schedule card's. */
export const describeWorkflowSchedule = (schedule: WorkflowSchedule): string =>
  describeSchedule({
    scheduleKind: schedule.kind,
    scheduleSpec: schedule.spec,
    timezone: schedule.timezone,
  }) || i18n.t("common:schedule.onASchedule");

/** The schedule's next run, or why there is none (paused, finished). */
export function scheduleNextLine(schedule: WorkflowSchedule, now: Date): string {
  if (schedule.status === "paused") return i18n.t("common:schedule.workflow.pausedNoUpcoming");
  if (schedule.status === "finished") return i18n.t("common:schedule.workflow.finishedNoMore");
  if (!schedule.nextRunAt) return i18n.t("common:schedule.workflow.noUpcoming");
  const next = parseMaybeUtc(schedule.nextRunAt);
  return i18n.t("common:schedule.workflow.next", {
    relative: formatRelative(next, now),
    time: formatRunTime(next, now),
  });
}

/** A scheduled fire's status in words (a run's status while the run exists, else what the fire recorded). */
const LAST_RUN_WORDS: Record<string, () => string> = {
  queued: () => i18n.t("common:schedule.workflow.lastStatus.starting"),
  started: () => i18n.t("common:schedule.workflow.lastStatus.starting"),
  running: () => i18n.t("common:schedule.workflow.lastStatus.running"),
  waiting: () => i18n.t("common:schedule.workflow.lastStatus.waiting"),
  succeeded: () => i18n.t("common:schedule.workflow.lastStatus.succeeded"),
  failed: () => i18n.t("common:schedule.workflow.lastStatus.failed"),
  cancelled: () => i18n.t("common:schedule.workflow.lastStatus.cancelled"),
  skipped: () => i18n.t("common:schedule.workflow.lastStatus.skipped"),
};

/** A schedule's last fire: when, and how it went. Null before its first. */
export function scheduleLastRun(
  schedule: WorkflowSchedule,
  now: Date,
): { label: string; failed: boolean } | null {
  if (!schedule.lastRunAt) return null;
  const when = i18n.t("common:schedule.workflow.lastScheduled", {
    relative: formatRelative(parseMaybeUtc(schedule.lastRunAt), now),
  });
  const words = schedule.lastRunStatus ? LAST_RUN_WORDS[schedule.lastRunStatus]?.() : undefined;
  return {
    label: words ? i18n.t("common:schedule.workflow.lastWithStatus", { when, status: words }) : when,
    failed: schedule.lastRunStatus === "failed",
  };
}

/** The trigger card's compact line: "Every day · next 08:00", or "Paused" / "Finished". */
export function workflowScheduleSubtitle(
  schedule: WorkflowSchedule,
  now: Date,
): { text: string; paused: boolean } {
  if (schedule.status === "paused") return { text: i18n.t("common:schedule.workflow.paused"), paused: true };
  if (schedule.status === "finished") return { text: i18n.t("common:schedule.workflow.finished"), paused: true };
  const words = describeWorkflowSchedule(schedule);
  // A one-off already names its moment.
  if (!schedule.nextRunAt || schedule.kind === "one_off") return { text: words, paused: false };
  return {
    text: i18n.t("common:schedule.workflow.subtitle", {
      schedule: words,
      time: formatNextRunShort(parseMaybeUtc(schedule.nextRunAt), now),
    }),
    paused: false,
  };
}

/**
 * The schedule as it will read once a pause (or resume) lands, shown before
 * the server answers. Pause leaves a finished schedule alone, as the bridge
 * does; resume's next slot is the server's to say, so `nextRunAt` stays until
 * its answer replaces the whole object.
 */
export function optimisticSchedule(schedule: WorkflowSchedule, paused: boolean): WorkflowSchedule {
  if (schedule.status === "finished") return schedule;
  return { ...schedule, status: paused ? "paused" : "active" };
}

/**
 * Pause or resume optimistically: `apply` the expected schedule at once, then
 * the server's answer — or, when `send` fails, the schedule as it was (the
 * error is rethrown for the caller's toast).
 */
export async function setSchedulePausedOptimistic({
  current,
  paused,
  apply,
  send,
}: {
  current: WorkflowSchedule;
  paused: boolean;
  apply: (schedule: WorkflowSchedule) => void;
  send: () => Promise<WorkflowSchedule>;
}): Promise<WorkflowSchedule> {
  apply(optimisticSchedule(current, paused));
  try {
    const next = await send();
    apply(next);
    return next;
  } catch (error) {
    apply(current);
    throw error;
  }
}
