import { foldTimeline } from "./timeline";
import type { MessageOut, RunTimeline } from "@/shared/lib/types";

// The timeline of a settled answer, folded from its persisted event log once
// and shared by everyone who draws it: the message itself (useRunTimeline) and
// the head of its answer group, whose "Worked for …" row shows every member's
// steps (useWorkedGroups). Keyed on the event-log array, which only changes
// when the bridge sends new state; a timeline is never mutated, so sharing one
// is safe.

type Entry = {
  status: string;
  content: string | undefined;
  thinking: string[] | undefined;
  timeline: RunTimeline;
};

const cache = new WeakMap<object, Entry>();

/** The run status a settled message folds with (an error without a status failed). */
export const settledRunStatus = (message: MessageOut): string =>
  message.streamingStatus ?? (message.error ? "failed" : "completed");

/** Fold `message`'s event log (or its legacy aggregates), reusing an earlier fold of the same state. */
export function settledTimeline(message: MessageOut): RunTimeline {
  const status = settledRunStatus(message);
  const events = message.rawEvents;
  const hit = Array.isArray(events) ? cache.get(events) : undefined;
  if (hit && hit.status === status && hit.content === message.content && hit.thinking === message.thinking) {
    return hit.timeline;
  }
  const timeline = foldTimeline(events, {
    status,
    legacyMessage: { content: message.content, thinking: message.thinking },
  });
  if (Array.isArray(events)) {
    cache.set(events, { status, content: message.content, thinking: message.thinking, timeline });
  }
  return timeline;
}
