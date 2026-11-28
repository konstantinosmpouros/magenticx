import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { setConversationApprovalMode, setLastApprovalMode } from "@/shared/lib/api";
import { lastApprovalModeKey, useLastApprovalMode } from "@/shared/hooks/useLastApprovalMode";
import { DEFAULT_APPROVAL_MODE } from "@/shared/lib/consts";
import type { ApprovalMode } from "@/shared/lib/types";
import { nextApprovalMode } from "@/features/chat/lib/approvalMode";

/** The new-chat composer's key in the per-chat picks. */
const NEW_CHAT = "__new__";

export type ApprovalModeState = {
  /** The mode the next tool call of this chat follows. */
  mode: ApprovalMode;
  setMode: (mode: ApprovalMode) => void;
  /** Shift+Tab in the composer: the next mode, wrapping round. */
  cycle: () => void;
};

/**
 * The approval mode of the chat in view (plan 39): its own, else the mode you
 * last used, else "Ask before changes". A switch shows at once and is saved
 * behind it — for a chat to the chat (a running agent applies it from its next
 * step), before a chat exists as your last mode, which the first run starts in.
 * A failed save puts the previous mode back and reports it.
 */
export function useApprovalMode({
  userId,
  conversationId,
  conversationMode,
  onError,
}: {
  userId: string | null;
  conversationId: string | null;
  /** The conversation's stored mode, null until it was switched. */
  conversationMode: ApprovalMode | null | undefined;
  onError?: (error: unknown) => void;
}): ApprovalModeState {
  const queryClient = useQueryClient();
  const lastKey = useMemo(() => lastApprovalModeKey(userId), [userId]);
  const lastMode = useLastApprovalMode(userId);

  // Picks made in this document, by chat: they show before the save lands and
  // survive the chat's own data still carrying the mode it was loaded with.
  const [picked, setPicked] = useState<Record<string, ApprovalMode>>({});
  const key = conversationId ?? NEW_CHAT;
  const mode = picked[key] ?? conversationMode ?? lastMode ?? DEFAULT_APPROVAL_MODE;

  const setMode = useCallback(
    (next: ApprovalMode) => {
      if (!userId || next === mode) return;
      const previous = mode;
      const previousLast = queryClient.getQueryData<ApprovalMode>(lastKey);
      setPicked((prev) => ({ ...prev, [key]: next }));
      queryClient.setQueryData(lastKey, next);
      const save = conversationId
        ? setConversationApprovalMode(userId, conversationId, next)
        : setLastApprovalMode(userId, next);
      save.catch((error: unknown) => {
        setPicked((prev) => ({ ...prev, [key]: previous }));
        queryClient.setQueryData(lastKey, previousLast);
        onError?.(error);
      });
    },
    [conversationId, key, lastKey, mode, onError, queryClient, userId],
  );

  const cycle = useCallback(() => setMode(nextApprovalMode(mode)), [mode, setMode]);

  return { mode, setMode, cycle };
}
