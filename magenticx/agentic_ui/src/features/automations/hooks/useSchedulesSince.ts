import { useEffect } from "react";

import { nextRead, readSchedules } from "@/features/automations/lib/scheduleList";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Per call of the agent's, the first read of the list that began after this
 * screen saw it finished. Outside the component, so a card shown again (another chat
 * and back) does not ask again.
 */
const firstReads = new Map<string, number>();

function firstReadAfter(callId: string): number {
  const number = firstReads.get(callId) ?? nextRead();
  firstReads.set(callId, number);
  return number;
}

/**
 * Whether the person's list of schedules was read after this call finished, so
 * that what it lacks is really gone. While it was not and `doubted` (the list
 * does not show what the call did), it is read again, once: the live frame that
 * would have said it may be late, or lost. Reads are counted, not timed: the
 * call's own times are the server's clock. Before the call `finished` nothing of
 * it is known, whatever was read.
 */
export function useSchedulesSince(callId: string, finished: boolean, doubted: boolean): boolean {
  const needed = finished ? firstReadAfter(callId) : Infinity;
  const userId = useWorkspaceStore((s) => s.userId);
  // Before the list's first read there is nothing to doubt: it is on its way.
  const loaded = useWorkspaceStore((s) => s.scheduledTasks !== null);
  const known = useWorkspaceStore((s) => s.schedulesRead >= needed);
  const ask = finished && doubted && loaded && !known;
  useEffect(() => {
    // Another card may have asked since.
    if (!ask || !userId || nextRead() > needed) return;
    readSchedules(userId).catch((error: unknown) => {
      if (import.meta.env.DEV) console.warn("Failed to read the schedules:", error);
    });
  }, [ask, userId, needed]);
  return known;
}
