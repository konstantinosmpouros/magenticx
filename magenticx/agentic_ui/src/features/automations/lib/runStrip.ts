/**
 * A workflow row's run strip (plan 50 R1, the preview's `wf-hist`): its last
 * runs as small ticks, oldest left, so a run of failures reads at a glance.
 * Pure: which runs, in what order, and how each status is drawn.
 *
 * Where the runs come from: the list API carries only each workflow's newest
 * run (`Workflow.lastRun`), so the strip's older runs are read once from the
 * workflow's runs list (`useWorkflowRunStrips`, bounded) and the newest one is
 * always taken from `lastRun`, which the page's poll keeps fresh.
 */
import type { Workflow, WorkflowRunStatus, WorkflowRunTick } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

/** How many runs a strip shows. */
export const RUN_STRIP_LENGTH = 9;

/**
 * At most this many workflows (in list order) have their runs read for a
 * strip per visit: each read is one request against the per-user workflow
 * read limit (60 a minute, shared with the rest of the page). A workflow past
 * the cap shows its newest run alone.
 */
export const RUN_STRIP_FETCH_CAP = 12;

/** How many strips are read at once. */
export const RUN_STRIP_CONCURRENCY = 3;

/** How long a failed read waits before the page tries it again (ms). */
export const RUN_STRIP_RETRY_MS = 60_000;

/** How each status is drawn: the tick's height (px), its colour, and its word for the strip's label (`automations:runStrip.status.<label>`). */
export const RUN_TICK: Record<
  WorkflowRunStatus,
  { height: number; className: string; label: "succeeded" | "failed" | "waiting" | "running" | "cancelled" }
> = {
  succeeded: { height: 10, className: "bg-success/70", label: "succeeded" },
  failed: { height: 16, className: "bg-destructive", label: "failed" },
  waiting: { height: 13, className: "bg-warning", label: "waiting" },
  running: {
    height: 13,
    className: "bg-[hsl(var(--subagent-active))] motion-safe:animate-pulse",
    label: "running",
  },
  queued: {
    height: 13,
    className: "bg-[hsl(var(--subagent-active))] motion-safe:animate-pulse",
    label: "running",
  },
  cancelled: { height: 6, className: "bg-muted-foreground/40", label: "cancelled" },
};

/**
 * The strip's ticks, oldest first: the newest run from `lastRun` (fresh from
 * the list's poll, so a running tick turns green without a re-read), then the
 * runs read earlier (`known`, newest first) without it.
 */
export function runStripTicks(
  lastRun: Workflow["lastRun"],
  known: readonly WorkflowRunTick[] | undefined,
): WorkflowRunTick[] {
  const older = (known ?? []).filter((run) => run.id !== lastRun?.id);
  const newestFirst = lastRun ? [{ id: lastRun.id, status: lastRun.status }, ...older] : older;
  return newestFirst.slice(0, RUN_STRIP_LENGTH).reverse();
}

/**
 * Whether a workflow's runs must be read (again): it has run, and the runs
 * read earlier do not include its newest run — never read, or it ran since.
 */
export const runStripNeedsRead = (
  workflow: Pick<Workflow, "lastRun">,
  known: readonly WorkflowRunTick[] | undefined,
): boolean => Boolean(workflow.lastRun && !known?.some((run) => run.id === workflow.lastRun?.id));

/** The strip's accessible name: "Last runs: succeeded, failed, running". */
export const runStripLabel = (ticks: readonly WorkflowRunTick[]): string =>
  i18n.t("automations:runStrip.label", {
    runs: ticks.map((tick) => i18n.t(`automations:runStrip.status.${RUN_TICK[tick.status].label}`)).join(", "),
  });
