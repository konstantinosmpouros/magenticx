import { useState } from "react";

import { runScheduledTask, updateScheduledTask } from "@/shared/lib/api";
import { useToast } from "@/shared/hooks/use-toast";
import { i18n } from "@/shared/lib/i18n";
import { ApiError } from "@/shared/lib/http";
import { describeProviderBlock, providerBlockFrom } from "@/shared/lib/providers";
import { toastError } from "@/shared/lib/toast";
import type { ScheduleActions, ScheduledTask, ScheduleFormPayload } from "@/shared/lib/types";
import { getInferenceStartErrorCopy } from "@/features/inference/inferenceErrors";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { putSchedule, replaceSchedule } from "@/features/automations/lib/scheduleList";

/** Why a run by hand did not start, in the user's words. */
function runFailure(error: unknown): { title: string; description?: string } {
  // A toast, not the composer's banner: that one is about the chat's own agent.
  const block = providerBlockFrom(error);
  if (block) return describeProviderBlock(block, []);
  const title = i18n.t("automations:toasts.runFailed");
  if (error instanceof ApiError && error.status === 409)
    return { title, description: i18n.t("automations:toasts.runBusy") };
  const copy = getInferenceStartErrorCopy(error, { title, description: "" });
  return copy.description ? copy : { title };
}

/** Run it now, pause it, let it run again: what needs no dialog, so a card in the chat does it too. */
export function useScheduleRunning(userId: string | null | undefined): Pick<ScheduleActions, "runNow" | "togglePaused"> {
  const { toast } = useToast();
  return {
    runNow: async (task) => {
      if (!userId || isRunningTask(task)) return;
      const shown = { ...task, liveStatus: "running", lastRunStatus: "running", lastRunAt: new Date() };
      replaceSchedule(task, shown);
      try {
        const run = await runScheduledTask(userId, task.id);
        // A run with no chat leaves the last one's: its frame says the rest.
        replaceSchedule(shown, {
          ...task,
          ...(run.conversationId && {
            liveStatus: run.status === "waiting" ? "running" : run.status,
            isWaiting: run.status === "waiting",
            lastRunConversationId: run.conversationId,
            lastRunMessageId: run.messageId,
            usedAt: run.startedAt,
            lastRunAt: run.startedAt,
            lastRunStatus: shown.lastRunStatus,
          }),
        });
      } catch (error) {
        replaceSchedule(shown, task);
        const { title, description } = runFailure(error);
        toastError(toast, title, error, { description });
      }
    },
    togglePaused: async (task) => {
      if (!userId) return;
      const status = task.status === "paused" ? "active" : "paused";
      const shown = { ...task, status };
      replaceSchedule(task, shown);
      try {
        putSchedule(await updateScheduledTask(userId, task.id, { status }));
      } catch (error) {
        replaceSchedule(shown, task);
        toastError(
          toast,
          i18n.t(status === "active" ? "automations:toasts.resumeFailed" : "automations:toasts.pauseFailed"),
          error,
        );
      }
    },
  };
}

/**
 * What the user does with a schedule, from the sidebar, its page, the side
 * panel and Automations alike. Editing and deleting open over the page they were
 * asked on (`ScheduleDialogs`, mounted once by the shell).
 */
export function useScheduleActions({
  userId,
  remove,
}: {
  userId: string | null | undefined;
  /** Rejects when it failed. */
  remove: (task: ScheduledTask, withConversations: boolean) => Promise<void>;
}) {
  const { toast } = useToast();
  const running = useScheduleRunning(userId);
  /** `key` starts a new form each time. */
  const [editing, setEditing] = useState<{ task: ScheduledTask; key: string } | null>(null);
  const [deleting, setDeleting] = useState<ScheduledTask | null>(null);

  const actions: ScheduleActions = {
    ...running,
    edit: (task) => setEditing({ task, key: `edit-${task.id}-${Date.now()}` }),
    askDelete: setDeleting,
  };

  return {
    actions,
    /** For `ScheduleDialogs`. */
    dialogs: {
      editing,
      onCloseEdit: () => setEditing(null),
      /** Rejects with a message for the form. */
      onSave: async (task: ScheduledTask, payload: ScheduleFormPayload) => {
        if (userId) putSchedule(await updateScheduledTask(userId, task.id, payload));
      },
      deleting,
      onCloseDelete: () => setDeleting(null),
      onDelete: async (task: ScheduledTask, withConversations: boolean) => {
        try {
          await remove(task, withConversations);
        } catch (error) {
          toastError(toast, i18n.t("automations:toasts.deleteScheduleFailed"), error);
          // The question stays open for another try.
          throw error;
        }
      },
    },
  };
}
