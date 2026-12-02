import type { RunTiming } from "@/shared/lib/types";

// How long a run worked, kept by the timeline fold (reduceTimelineEvents) as
// it walks the event log — live frame by frame, and in one pass on a reload,
// so both give the same figure.
//
// Work is the span from the first event to the last, less the time the run sat
// waiting on the user. A wait opens when the run gains a pending interrupt (an
// approval or an `ask_user` question, top-level or inside a sub-agent's
// envelope — the fold's own `interrupts` list decides) and closes when none is
// pending any more (the BRIDGE_HITL_RESOLVED markers). A resumed leg's
// RUN_STARTED also closes it: the agent is working again, whatever the log
// says, which keeps an old log that never recorded its resolution from
// counting the rest of the run as a wait.

type RawEvent = Record<string, unknown>;

/** A run that has seen no events yet. */
export function createRunTiming(): RunTiming {
  return { firstAt: null, lastAt: null, waitMs: 0, waitingSince: null };
}

const stampOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;

/**
 * Advance `timing` past one event, in place — the fold hands it a copy it owns
 * for the frame. `pendingBefore` / `pendingAfter` are how many interrupts were
 * pending around the event's own fold step.
 */
export function advanceRunTiming(
  timing: RunTiming,
  event: RawEvent,
  pendingBefore: number,
  pendingAfter: number,
): void {
  const at = stampOf(event.timestamp);
  const endAt = stampOf(event.timestampEnd) ?? at;
  if (at !== null && (timing.firstAt === null || at < timing.firstAt)) timing.firstAt = at;
  if (endAt !== null && (timing.lastAt === null || endAt > timing.lastAt)) timing.lastAt = endAt;

  if (timing.waitingSince === null) {
    // Only a newly raised interrupt opens a wait: one still marked pending in
    // a log with no resolution must not reopen it at every later event.
    if (pendingAfter > pendingBefore && at !== null) timing.waitingSince = at;
    return;
  }
  if (pendingAfter === 0 || event.type === "RUN_STARTED") {
    const closedAt = at ?? timing.lastAt;
    if (closedAt !== null) timing.waitMs += Math.max(0, closedAt - timing.waitingSince);
    timing.waitingSince = null;
  }
}
