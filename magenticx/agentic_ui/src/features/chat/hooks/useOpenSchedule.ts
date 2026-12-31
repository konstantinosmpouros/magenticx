import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import type { ScheduledTaskRun } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { MESSAGE_PARAM } from "@/features/chat/hooks/useMessageDeepLink";

/**
 * The schedule whose run made the chat in the route, or null. Known before that
 * chat has loaded when it can be (its latest run's chat, one opened from its
 * runs, one seen before): the side panel then stays while the user goes from run
 * to run, instead of closing and opening again.
 */
export function useOpenSchedule(conversationId: string | null) {
  const navigate = useNavigate();
  const loaded = useWorkspaceStore((s) =>
    s.currentConversation && s.currentConversation.id === conversationId
      ? (s.currentConversation.scheduledTaskId ?? null)
      : undefined,
  );
  /** Schedule ids by the id of a chat of theirs. */
  const [seen, setSeen] = useState<Readonly<Record<string, string>>>({});
  const remember = useCallback(
    (chatId: string, scheduleId: string) =>
      setSeen((current) => (current[chatId] === scheduleId ? current : { ...current, [chatId]: scheduleId })),
    [],
  );
  useEffect(() => {
    if (conversationId && loaded) remember(conversationId, loaded);
  }, [conversationId, loaded, remember]);

  const schedule = useWorkspaceStore((s) => {
    if (!conversationId || loaded === null) return null;
    const id = loaded ?? seen[conversationId];
    return (
      s.scheduledTasks?.find((task) => (id ? task.id === id : task.lastRunConversationId === conversationId)) ?? null
    );
  });

  const isOneChat = schedule?.targetMode === "bound";
  /** Opens a run's chat, at its own message where several runs share the chat. */
  const openRun = useCallback(
    (run: ScheduledTaskRun) => {
      if (!run.conversationId) return;
      remember(run.conversationId, run.taskId);
      const isShared = isOneChat || run.conversationId === conversationId;
      const at = isShared && run.messageId ? `?${MESSAGE_PARAM}=${encodeURIComponent(run.messageId)}` : "";
      navigate(`/c/${run.conversationId}${at}`);
    },
    [conversationId, isOneChat, navigate, remember],
  );

  return { schedule, openRun };
}
