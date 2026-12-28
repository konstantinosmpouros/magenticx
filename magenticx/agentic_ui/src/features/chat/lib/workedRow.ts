import { i18n } from "@/shared/lib/i18n";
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
  "agent_message",
  "agent_talk",
]);

/**
 * What the run made for the user (a presented file, a chart, a Workflow
 * builder card, a Deep research card, a conversation it started, which goes on
 * after the answer). Never folded away, even when the agent went on working
 * after presenting it: hidden in a collapsed row, a deliverable would look
 * missing.
 */
const DELIVERABLE_KINDS: ReadonlySet<TimelineBlock["kind"]> = new Set([
  "artifact",
  "chart",
  "workflow_build",
  "research",
  "started_conversation",
]);

type SplitBlock = Pick<TimelineBlock, "kind"> & { items?: readonly unknown[] };

/**
 * A block that is only questions to the user (`ask_user`, the research plan's
 * Start / Narrow it / Change direction) still waiting for an answer: the user
 * has to see it, so it stays in view. Answered, skipped or expired, it is one
 * of the run's steps again and folds into the "Worked for …" row in its place
 * in time — a finished answer keeps no loose question rows.
 */
const isWaitingQuestion = (block: SplitBlock): boolean =>
  block.kind === "thinking" &&
  Boolean(block.items?.length) &&
  block.items!.every((item) => {
    const entry = item as { kind?: string; questions?: unknown; status?: string };
    return entry.kind === "hitl" && Boolean(entry.questions) && entry.status === "pending";
  });

/** Shown outside the row: what the run made, and a question still waiting for the user. */
const staysInView = (block: SplitBlock, settled: boolean): boolean =>
  DELIVERABLE_KINDS.has(block.kind) || (!settled && isWaitingQuestion(block));

/** A thinking block with nothing in it shows nothing, so it is no step; nor is a waiting question. */
const isStep = (block: SplitBlock, settled: boolean): boolean =>
  STEP_KINDS.has(block.kind) &&
  !(block.kind === "thinking" && !block.items?.length) &&
  !(!settled && isWaitingQuestion(block));

type WorkedSplit = {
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
export function splitWorkedBlocks(blocks: readonly SplitBlock[], settled = false): WorkedSplit | null {
  let lastStep = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    if (isStep(blocks[i], settled)) {
      lastStep = i;
      break;
    }
  }
  if (lastStep < 0) return null;
  const steps: number[] = [];
  const lifted: number[] = [];
  for (let i = 0; i <= lastStep; i += 1) {
    (staysInView(blocks[i], settled) ? lifted : steps).push(i);
  }
  const after = blocks.map((_, i) => i).slice(lastStep + 1);
  return { steps, final: [...lifted, ...after] };
}

/**
 * The split for a group member before the last one: all of it is progress
 * notes, so every block goes inside the row except its deliverables.
 */
export function splitWholeBlocks(blocks: readonly SplitBlock[], settled = false): WorkedSplit {
  const steps: number[] = [];
  const final: number[] = [];
  blocks.forEach((block, index) => (staysInView(block, settled) ? final : steps).push(index));
  return { steps, final };
}

/**
 * The deliverables of one member of a folded answer group that the group's
 * head draws together, under its row, so presented files that end up next to
 * each other share one row of tiles even when different messages of the group
 * presented them. A member before the last gives all its deliverables (all it
 * shows outside the row); the last gives the deliverables its answer opens
 * with — those lifted out of the row, then any presented before its first
 * words — and keeps the rest of its answer in its own place. Indexes into
 * `blocks`, in order.
 */
export function foldedDeliverables(blocks: readonly SplitBlock[], isTail: boolean): number[] {
  if (!isTail) return splitWholeBlocks(blocks, true).final;
  const split = splitWorkedBlocks(blocks, true);
  const shown = split ? split.final : blocks.map((_, index) => index);
  const leading: number[] = [];
  for (const index of shown) {
    if (!staysInView(blocks[index], true)) break;
    leading.push(index);
  }
  return leading;
}

/**
 * Whether a group member draws anything inside the row: a member before the
 * last draws all its non-deliverable blocks there, the last only its steps.
 */
export function hasRowContent(blocks: readonly SplitBlock[], isTail: boolean): boolean {
  return isTail
    ? splitWorkedBlocks(blocks, true) !== null
    : blocks.some((block) => !staysInView(block, true));
}

type WorkedDurationInput = {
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
 * Whether a background task one of the group's messages started (plan 41) has
 * not settled yet: the answer is not over — a wake-up will add to it — so its
 * steps stay flat and the "Worked for …" row waits.
 */
export function groupHasRunningTask(
  tasks: Readonly<Record<string, AsyncTask>> | null | undefined,
  memberIds: readonly string[],
): boolean {
  if (!tasks) return false;
  const members = new Set(memberIds);
  return Object.values(tasks).some(
    (task) =>
      Boolean(task.spawnedByMessageId) &&
      members.has(task.spawnedByMessageId as string) &&
      !SETTLED_ASYNC_TASK_STATUSES.includes(task.status),
  );
}

/** A settled run's time, worded like the thinking blocks': "12s", "1m 12s", "1h 5m". */
export function formatWorkedDuration(ms: number): string {
  if (ms < 1000) return i18n.t("chat:duration.lessThanSecond");
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return i18n.t("chat:duration.hm", { h: hours, m: minutes });
  return minutes > 0 ? i18n.t("chat:duration.ms", { m: minutes, s: seconds }) : i18n.t("chat:duration.s", { s: seconds });
}

const ENDED_LABEL = { cancelled: "chat:worked.cancelled", failed: "chat:worked.failed" } as const satisfies Partial<
  Record<TimelineTerminalStatus, string>
>;

export type WorkedTitle = {
  /** The words: "Worked for", or "Worked" when no times are known. */
  label: string;
  /** The time beside them, already worded; null when unknown. */
  time: string | null;
  /** "Cancelled" / "Failed" for a run that did not complete. */
  ended: string | null;
};

/** What the row's header says. The row is drawn only once the answer is done. */
export function workedTitle({
  durationMs,
  status,
}: {
  durationMs: number | null;
  status?: TimelineTerminalStatus | null;
}): WorkedTitle {
  return {
    label: durationMs === null ? i18n.t("chat:worked.worked") : i18n.t("chat:worked.workedFor"),
    time: durationMs === null ? null : formatWorkedDuration(durationMs),
    ended: status === "cancelled" || status === "failed" ? i18n.t(ENDED_LABEL[status]) : null,
  };
}
