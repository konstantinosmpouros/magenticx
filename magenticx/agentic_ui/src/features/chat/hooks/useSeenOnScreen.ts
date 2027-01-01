/**
 * Tell the bridge that the person is reading this chat, so that it is not unread
 * any more on any device and their phone stays quiet about it. The bridge waits ten seconds before it tells the phone of an
 * answer, a question, an approval or its agent's own notification in a chat.
 *
 * Somebody who reads one chat of a schedule needs no telling about its other
 * runs either: the bridge takes back what is pending of those too, so news of
 * them (`scheduleNews`) is said for the chat on screen. Their chats stay unread.
 *
 * When a chat counts as read: `useSayOnScreen`. In a voice conversation the person
 * hears the answer, whatever is on the screen.
 */
import { useMemo } from "react";

import { patchRowById } from "@/features/inference/runState";
import { useSayOnScreen } from "@/shared/hooks/useSayOnScreen";
import { markConversationSeen } from "@/shared/lib/api";
import type { ScheduledTask } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Where the newest run of the open chat's schedule stands, when that run has
 * another chat: it changes as the run begins, waits and ends. The open chat's
 * own runs are its own news.
 */
export function scheduleNews(
  schedule: Pick<ScheduledTask, "lastRunConversationId" | "lastRunMessageId" | "liveStatus" | "isWaiting"> | null,
  conversationId: string | null | undefined,
): string[] {
  if (!schedule?.lastRunMessageId || schedule.lastRunConversationId === conversationId) return [];
  return [`${schedule.lastRunMessageId}:${schedule.liveStatus ?? ""}:${schedule.isWaiting ? "waits" : ""}`];
}

/**
 * `news` names what is new in the chat (the last answer, what waits, what its agent notifies)
 * and in its schedule's other runs; a change of it is told again.
 */
export function useSeenOnScreen(
  userId: string | null | undefined,
  conversationId: string | null | undefined,
  news: string,
  inVoice = false,
): void {
  const say = useMemo(() => {
    if (!userId || !conversationId) return null;
    return () => {
      // This screen's own row at once, not at its next read.
      useWorkspaceStore
        .getState()
        .setConversations((rows) => patchRowById(rows, conversationId, { isUnread: false }));
      return markConversationSeen(userId, conversationId);
    };
  }, [userId, conversationId]);
  useSayOnScreen(say, news, inVoice);
}
