import { useCallback, useEffect, useRef, useState } from "react";

import { closeRecap, fetchRecap } from "@/shared/lib/api";
import type { MessageOut } from "@/shared/lib/types";

/** How old the last message is before a recap is asked for (the bridge's `RECAP_AFTER`, which decides). */
const RECAP_AFTER_MS = 24 * 60 * 60 * 1000;
/** Stay this long before a new one is written: looking through conversations costs nothing. */
const RECAP_DELAY_MS = 1500;

/** Where an old conversation was left: the words, the message they follow and when that was. */
export type Recap = { messageId: string; text: string; leftAt: Date };

type RecapOptions = {
  userId: string | null;
  conversation: { id: string; isPrivate?: boolean; messages?: MessageOut[] } | null;
  /** The last message of the branch on screen. */
  leafMessageId: string | null;
  /** An answer is being written. */
  busy: boolean;
};

/**
 * "Where we left off", when an old conversation is opened: the one kept on its
 * last message shows at once, and only when there is none a new one is asked for.
 * It shows as long as its message is still the last one on screen, so sending,
 * retrying, editing or switching branch takes it away without being told.
 * Leaving or going on before it is written drops the request, and the bridge
 * stops the model call with it. Nobody asked for it, so a failure shows nothing.
 */
export function useRecap({ userId, conversation, leafMessageId, busy }: RecapOptions) {
  const conversationId = conversation?.id ?? null;
  const [recap, setRecap] = useState<Recap | null>(null);
  const openedRef = useRef<string | null>(null);
  const requestRef = useRef<AbortController | null>(null);
  /** What this visit wrote or closed, by message: newer than the conversation as it was loaded. */
  const keptRef = useRef(new Map<string, string>());

  useEffect(
    () => () => {
      openedRef.current = null;
      setRecap(null);
    },
    [conversationId],
  );
  useEffect(() => () => requestRef.current?.abort(), [conversationId, leafMessageId]);
  useEffect(() => {
    if (busy) requestRef.current?.abort();
  }, [busy]);

  const leaf = conversation?.messages?.find((message) => message.id === leafMessageId);
  const isPrivate = conversation?.isPrivate ?? false;
  useEffect(() => {
    // Only the branch the conversation opens on: looking through others asks nothing.
    if (!userId || !conversationId || !leaf || openedRef.current === conversationId) return;
    openedRef.current = conversationId;
    const leftAt = leaf.completedAt ?? leaf.created_at;
    const kept = keptRef.current.get(leaf.id) ?? leaf.recap ?? null;
    if (kept !== null) {
      if (kept) setRecap({ messageId: leaf.id, text: kept, leftAt });
      return;
    }
    if (busy || isPrivate || Date.now() - leftAt.getTime() < RECAP_AFTER_MS) return;
    const request = new AbortController();
    requestRef.current = request;
    window.setTimeout(() => {
      if (request.signal.aborted) return;
      fetchRecap(userId, conversationId, leaf.id, request.signal)
        .then((text) => {
          if (!text || request.signal.aborted) return;
          keptRef.current.set(leaf.id, text);
          setRecap({ messageId: leaf.id, text, leftAt });
        })
        .catch(() => undefined);
    }, RECAP_DELAY_MS);
  }, [busy, conversationId, isPrivate, leaf, userId]);

  /** The ✕: it is not shown for this message again, on any device. */
  const close = useCallback(() => {
    setRecap(null);
    if (!userId || !conversationId || !recap) return;
    keptRef.current.set(recap.messageId, "");
    void closeRecap(userId, conversationId, recap.messageId).catch(() => undefined);
  }, [conversationId, recap, userId]);

  return { current: recap && !busy && recap.messageId === leafMessageId ? recap : null, close };
}
