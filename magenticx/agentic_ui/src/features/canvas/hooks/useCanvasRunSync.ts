import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { canvasKey } from "../lib/queryKeys";

/** How long after a run ends its documents may still be on their way (the bridge's run-end capture). */
const SETTLE_MS = 8000;

/**
 * Keeps the canvas in step with the conversation's runs, whether the canvas
 * is open or not (the open canvas also re-reads on its own `revision`).
 *
 * When a run ends, or a run presents a document (a research report: its
 * `documentPaths` change), the conversation's canvas reads are refreshed:
 * the ones on screen re-read now, and the ones cached for a closed canvas are
 * dropped, so the next Open fetches the document as it is and never shows an
 * older version first.
 *
 * `capturePending` is true while a run is live and for a few seconds after
 * it ends: the window in which a document the run wrote may not be recorded
 * yet. The canvas then reads "not found" as "not yet" and asks again, showing
 * its skeleton instead of "no longer available".
 */
export function useCanvasRunSync({
  userId,
  conversationId,
  busy,
  documentPaths,
}: {
  userId: string | null;
  conversationId: string | null;
  /** A run of this conversation is live. */
  busy: boolean;
  /** The documents the conversation's runs presented, as one key (e.g. research reports' paths). */
  documentPaths: string;
}): { capturePending: boolean } {
  const queryClient = useQueryClient();
  // When the last run ended (a number, so each end restarts the window).
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const seen = useRef({ busy, documentPaths, conversationId });

  useEffect(() => {
    const before = seen.current;
    seen.current = { busy, documentPaths, conversationId };
    if (!userId || !conversationId || before.conversationId !== conversationId) return;
    const ended = before.busy && !busy;
    if (!ended && before.documentPaths === documentPaths) return;
    const key = canvasKey(userId, conversationId);
    queryClient.removeQueries({ queryKey: key, type: "inactive" });
    void queryClient.invalidateQueries({ queryKey: key, refetchType: "active" });
    if (ended) setEndedAt(Date.now());
  }, [queryClient, userId, conversationId, busy, documentPaths]);

  useEffect(() => {
    if (endedAt === null) return undefined;
    const timer = window.setTimeout(() => setEndedAt(null), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [endedAt]);

  return { capturePending: busy || endedAt !== null };
}
