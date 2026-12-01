import { useMemo } from "react";
import { settledRunStatus, settledTimeline } from "./settledTimeline";
import type { MessageOut, RunTimeline } from "@/shared/lib/types";

// Derive the timeline of a settled AI message by replaying its persisted raw
// event log — memoized so the fold runs once per message state, not on every
// render (and shared with the answer group's row through settledTimeline).
// Live (still-streaming) messages must NOT use this: their timeline is folded
// incrementally on the InferenceRun by useInferenceRuns.
export function useRunTimeline(message: MessageOut | null | undefined): RunTimeline | null {
  const rawEvents = message?.rawEvents;
  const content = message?.content;
  const thinking = message?.thinking;
  const status = message ? settledRunStatus(message) : null;

  return useMemo(() => {
    if (!message) return null;
    return settledTimeline(message);
    // message identity changes whenever the bridge patches new state in
    // (terminal frame / hydration), so these deps key the fold to the run's
    // final event state without re-walking events per render.
  },[message?.id, rawEvents, content, thinking, status]);
}
