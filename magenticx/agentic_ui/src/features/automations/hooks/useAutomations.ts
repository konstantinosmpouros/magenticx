import { useCallback, useEffect, useMemo, useState } from "react";

import { createScheduledTask, deleteScheduledTask } from "@/shared/lib/api";
import type { ScheduleAutomationItem, ScheduledTask, ScheduledTaskCreatePayload } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { dropSchedule, putSchedule, readSchedules } from "@/features/automations/lib/scheduleList";

/** Stable, so nothing is derived again while the list is on its way. */
const NO_TASKS: ScheduledTask[] = [];

/**
 * The user's schedules: the shared list (`scheduleList.ts`), its first read,
 * creating and deleting one (the rest is `useScheduleActions`), and the running
 * count for the sidebar badge.
 * Nothing is polled: the live frames keep the list current. It is handed out as
 * `ScheduleAutomationItem`s, the Schedules area's rows.
 */
export function useAutomations({ userId }: { userId: string | null | undefined }) {
  const held = useWorkspaceStore((s) => s.scheduledTasks);
  const tasks = held ?? NO_TASKS;
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    if (!userId) return;
    setFailed(false);
    try {
      await readSchedules(userId);
    } catch (err) {
      if (import.meta.env.DEV) console.error("Failed to load automations:", err);
      setFailed(true);
    }
  }, [userId]);

  useEffect(() => {
    if (userId) void refresh();
    else useWorkspaceStore.getState().setScheduledTasks(null);
  }, [userId, refresh]);

  const create = useCallback(
    async (payload: ScheduledTaskCreatePayload) => {
      if (!userId) throw new Error(i18n.t("automations:errors.notSignedIn"));
      const task = await createScheduledTask(userId, payload);
      putSchedule(task);
      return task;
    },
    [userId],
  );


  /** `withConversations` deletes the chats it made too. */
  const remove = useCallback(
    async (taskId: string, withConversations = false) => {
      if (!userId) throw new Error(i18n.t("automations:errors.notSignedIn"));
      await deleteScheduledTask(userId, taskId, withConversations);
      dropSchedule(taskId);
    },
    [userId],
  );

  const items = useMemo<ScheduleAutomationItem[]>(
    () => tasks.map((task) => ({ kind: "schedule", task })),
    [tasks],
  );
  const runningCount = useMemo(() => tasks.filter(isRunningTask).length, [tasks]);

  return {
    items,
    loading: Boolean(userId) && held === null && !failed,
    // A list already on screen stays; the next read is the reconnect's.
    error: held === null && failed ? i18n.t("automations:errors.load") : null,
    refresh,
    create,
    remove,
    runningCount,
  };
}
