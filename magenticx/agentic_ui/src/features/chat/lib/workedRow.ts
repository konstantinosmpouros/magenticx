import type {
  AsyncTask,
  RunTiming,
  TimelineBlock,
  TimelineTerminalStatus,
  WorkedLeg,
} from "@/shared/lib/types";
import { SETTLED_ASYNC_TASK_STATUSES } from "@/shared/lib/schemas";

// The "Worked for 1m 12s" row an answer opens with (WorkedRow): which of the
// answer's blocks it folds away, how long the run worked, and what its header
// says. Pure, so every case is unit-tested without rendering.

/**
 * Blocks that are the agent's work — their presence is what gives an answer a
 * row at all. A plain reply (text only) has none and keeps no row.
 */
const STEP_KINDS: ReadonlySet<TimelineBlock["kind"]> = new Set([
  "thinking",
  "subagent",
  "task_ref",
  "task_settled",
  "task_input",
]);

/**
 * What the run made for the user (a presented file, a chart). Never folded
 * away, even when the agent went on working after presenting it: hidden in a
 * collapsed row, a deliverable would look missing.
 */
const DELIVERABLE_KINDS: ReadonlySet<TimelineBlock["kind"]> = new Set(["artifact", "chart"]);

type SplitBlock = Pick<TimelineBlock, "kind"> & { items?: readonly unknown[] };

/** A thinking block with nothing in it shows nothing, so it is no step. */
const isStep = (block: SplitBlock): boolean =>
  STEP_KINDS.has(block.kind) && !(block.kind === "thinking" && !block.items?.length);

export type WorkedSplit = {
  /** Indexes of the blocks inside the row, in order. */
  steps: number[];
  /** Indexes of the blocks shown under it: deliverables lifted out, then the answer. */
  final: number[];
};

/**
 * Splits an answer's blocks around its last step: everything up to it — the
 * steps and any text the agent wrote between them — goes inside the row; what
 * comes after the last step is the answer and stays visible. Deliverables
 * before the last step are lifted out, ahead of the answer, in their order.
 * Null when the answer has no step (no row).
 */
export function splitWorkedBlocks(blocks: readonly SplitBlock[]): WorkedSplit | null {
  let lastStep = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (isStep(blocks[i])) {
      lastStep = i;
      break;
    }
  }
  if (lastStep < 0) return null;
  const steps: number[] = [];
  const lifted: number[] = [];
  for (let i = 0; i <= lastStep; i += 1) {
    (DELIVERABLE_KINDS.has(blocks[i].kind) ? lifted : steps).push(i);
  }
  const after = blocks.map((_, i) => i).slice(lastStep + 1);
  return { steps, final: [...lifted, ...after] };
}

/**
 * The split for a group member before the last one: all of it is progress
 * notes, so every block goes inside the row except its deliverables.
 */
export function splitWholeBlocks(blocks: readonly SplitBlock[]): WorkedSplit {
  const steps: number[] = [];
  const final: number[] = [];
  blocks.forEach((block, index) => (DELIVERABLE_KINDS.has(block.kind) ? final : steps).push(index));
  return { steps, final };
}

/**
 * Whether a group member draws anything inside the row: a member before the
 * last draws all its non-deliverable blocks there, the last only its steps.
 */
export function hasRowContent(blocks: readonly SplitBlock[], isTail: boolean): boolean {
  return isTail
    ? splitWorkedBlocks(blocks) !== null
    : blocks.some((block) => !DELIVERABLE_KINDS.has(block.kind));
}

export type WorkedDurationInput = {
  /** The run's start and end as the bridge recorded them, when it did. */
  startedAt?: Date | null;
  completedAt?: Date | null;
  timing?: RunTiming | null;
  /** The current time while the run is live; null once it has settled. */
  now?: number | null;
};

const validTime = (date?: Date | null): number | null => {
  const time = date?.getTime();
  return typeof time === "number" && Number.isFinite(time) ? time : null;
};

/**
 * How long the run worked, in ms: end − start − the time it waited on the
 * user. Start and end are the bridge's record when present, else the event
 * log's first and last event; a live run ends now. A wait still open counts
 * up to the end, so a run cancelled at an approval does not count its wait,
 * and a live one's clock stands still while it waits. Null when the run left
 * no times at all (an answer older than them).
 */
export function workedDurationMs({ startedAt, completedAt, timing, now }: WorkedDurationInput): number | null {
  const start = validTime(startedAt) ?? timing?.firstAt ?? null;
  const end = typeof now === "number" ? now : (validTime(completedAt) ?? timing?.lastAt ?? null);
  if (start === null || end === null) return null;
  let waited = timing?.waitMs ?? 0;
  if (timing?.waitingSince != null) waited += Math.max(0, end - Math.max(timing.waitingSince, start));
  return Math.max(0, end - start - waited);
}

/**
 * How long an answer group worked: the sum of its runs' worked times, each
 * already without its waits on the user. A live run counts to `now` — or to
 * the start of its open wait, so the total stands still meanwhile. Runs that
 * left no times add nothing; null only when none of them left any.
 */
export function groupWorkedDurationMs(legs: readonly WorkedLeg[], now: number): number | null {
  let total: number | null = null;
  for (const leg of legs) {
    const waitingSince = leg.timing?.waitingSince ?? null;
    const end = leg.live ? (waitingSince !== null ? Math.max(now, waitingSince) : now) : null;
    const ms = workedDurationMs({ ...leg, now: end });
    if (ms !== null) total = (total ?? 0) + ms;
  }
  return total;
}

/**
 * What the group's background tasks are doing (plan 41): `working` while any
 * task one of its messages started has not settled — the answer is not over,
 * a wake-up will add to it — and `waiting` while one waits on an approval.
 */
export function groupTaskActivity(
  tasks: Readonly<Record<string, AsyncTask>> | null | undefined,
  memberIds: readonly string[],
): { working: boolean; waiting: boolean } {
  let working = false;
  let waiting = false;
  if (!tasks) return { working, waiting };
  const members = new Set(memberIds);
  for (const task of Object.values(tasks)) {
    if (!task.spawnedByMessageId || !members.has(task.spawnedByMessageId)) continue;
    if (SETTLED_ASYNC_TASK_STATUSES.includes(task.status)) continue;
    working = true;
    if (task.status === "waiting") waiting = true;
  }
  return { working, waiting };
}

/** A settled run's time, worded like the thinking blocks': "12s", "1m 12s", "1h 5m". */
export function formatWorkedDuration(ms: number): string {
  if (ms < 1000) return "<1s";
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

const ENDED_LABEL: Partial<Record<TimelineTerminalStatus, string>> = {
  cancelled: "Cancelled",
  failed: "Failed",
};

export type WorkedTitle = {
  /** The words: "Working…", "Waiting for you…", "Worked for", "Worked". */
  label: string;
  /** The time beside them, already worded; null when unknown. */
  time: string | null;
  /** "Cancelled" / "Failed" for a run that did not complete. */
  ended: string | null;
};

/** What the row's header says, for a live or a settled run. */
export function workedTitle({
  live,
  waiting,
  durationMs,
  status,
}: {
  live: boolean;
  waiting: boolean;
  durationMs: number | null;
  status?: TimelineTerminalStatus | null;
}): WorkedTitle {
  // A live run shows no clock — only the words; the time appears once it settles.
  if (live) {
    return { label: waiting ? "Waiting for you…" : "Working…", time: null, ended: null };
  }
  return {
    label: durationMs === null ? "Worked" : "Worked for",
    time: durationMs === null ? null : formatWorkedDuration(durationMs),
    ended: (status && ENDED_LABEL[status]) ?? null,
  };
}
