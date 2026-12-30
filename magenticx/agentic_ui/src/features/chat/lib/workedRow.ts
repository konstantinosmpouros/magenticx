import { i18n } from "@/shared/lib/i18n";
import type { AsyncTask, RunTiming, TimelineBlock } from "@/shared/lib/types";
import { SETTLED_ASYNC_TASK_STATUSES } from "@/shared/lib/schemas";

// The rows an answer's work folds into: "Worked for 9s · 3 MCP tools, 1 web
// search", or "Thought for 4s" when it only thought. Which of the answer's
// blocks share a row, and how long they took. What a row says is `workTitle`
// (cotTitle). Pure, so every case is unit-tested without rendering.

/**
 * What the agent did, which folds: its thoughts and tools. Everything else is
 * said or made for the reader (text, sub-agents' cards, files, charts, reports,
 * messages between agents) and always stays in view, in its place.
 */
const WORK_KIND: TimelineBlock["kind"] = "thinking";

type StretchBlock = Pick<TimelineBlock, "kind"> & { items?: readonly unknown[] };

/** Questions to the user that still wait for an answer: they have to be seen, so they keep a place of their own. */
const isWaitingQuestion = (block: StretchBlock): boolean =>
  block.kind === "thinking" &&
  Boolean(block.items?.length) &&
  block.items!.every((item) => {
    const entry = item as { kind?: string; questions?: unknown; status?: string };
    return entry.kind === "hitl" && Boolean(entry.questions) && entry.status === "pending";
  });

/**
 * An answer's blocks as they are shown once it is done: each stretch of work
 * between two things that stay in view is one row (`work`: the indexes of its
 * blocks, in order), everything else stands alone. `settled`: the run ended,
 * so no question of it can still be waiting. A thinking block with nothing in
 * it shows nothing, and parts no stretch.
 */
export function workStretches(
  blocks: readonly StretchBlock[],
  settled: boolean,
): Array<{ work: number[] } | { shown: number }> {
  const parts: Array<{ work: number[] } | { shown: number }> = [];
  let open: number[] | null = null;
  blocks.forEach((block, index) => {
    if (block.kind === "thinking" && !block.items?.length) return;
    if (block.kind !== WORK_KIND || (!settled && isWaitingQuestion(block))) {
      open = null;
      parts.push({ shown: index });
      return;
    }
    if (open) open.push(index);
    else parts.push({ work: (open = [index]) });
  });
  return parts;
}

/**
 * How long a span of the run was work, in ms: without the time in it that the
 * run waited on the user (an approval, an answer), which is not work. Null
 * when its start or end is not known.
 */
export function workedMs(span: { startedAt?: number; endedAt?: number }, timing?: RunTiming | null): number | null {
  const { startedAt, endedAt } = span;
  if (startedAt === undefined || endedAt === undefined || endedAt < startedAt) return null;
  const waits = [...(timing?.waits ?? [])];
  if (timing?.waitingSince != null) waits.push({ from: timing.waitingSince, to: endedAt });
  const waited = waits.reduce(
    (sum, { from, to }) => sum + Math.max(0, Math.min(to, endedAt) - Math.max(from, startedAt)),
    0,
  );
  return endedAt - startedAt - waited;
}

/** How long a stretch took: its thinking blocks, one after the other. Null when none left any times. */
export function stretchMs(own: readonly (number | null)[]): number | null {
  const known = own.filter((ms): ms is number => ms !== null);
  return known.length ? known.reduce((sum, ms) => sum + ms, 0) : null;
}

/**
 * Whether a background task one of the answer's messages started (plan 41) has
 * not settled yet: the answer is not over, a wake-up will add to it.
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

/** A row's time: "12s", "1m 12s", "1h 5m". Null for less than a second: "0s" says nothing. */
export function formatWorkedDuration(ms: number | null): string | null {
  const total = ms === null ? 0 : Math.round(ms / 1000);
  if (total < 1) return null;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return i18n.t("chat:duration.hm", { h: hours, m: minutes });
  return minutes > 0 ? i18n.t("chat:duration.ms", { m: minutes, s: seconds }) : i18n.t("chat:duration.s", { s: seconds });
}
