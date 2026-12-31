import { CalendarClock, Pause, Pencil, Play, Trash2 } from "lucide-react";

import { i18n } from "@/shared/lib/i18n";
import type { AutomationRowAction, ScheduleActions, ScheduledTask } from "@/shared/lib/types";
import { isRunningTask } from "@/features/automations/lib/schedule";

/** Whether it can be paused or resumed: a finished one has nothing left to pause. */
export const canPause = (task: Pick<ScheduledTask, "status">): boolean =>
  task.status === "active" || task.status === "paused" || task.status === "failed";

/** A schedule's menu, the same on Automations, in the sidebar and on its page. */
export function scheduleMenu(task: ScheduledTask, actions: ScheduleActions): AutomationRowAction[] {
  const isPaused = task.status === "paused";
  return [
    {
      id: "run",
      label: i18n.t("automations:actions.runNow"),
      icon: Play,
      disabled: isRunningTask(task),
      onSelect: () => void actions.runNow(task),
    },
    ...(canPause(task)
      ? [
          {
            id: "toggle",
            label: i18n.t(isPaused ? "automations:actions.resume" : "automations:actions.pause"),
            icon: isPaused ? CalendarClock : Pause,
            onSelect: () => void actions.togglePaused(task),
          },
        ]
      : []),
    { id: "edit", label: i18n.t("common:actions.edit"), icon: Pencil, onSelect: () => actions.edit(task) },
    {
      id: "delete",
      label: i18n.t("common:actions.delete"),
      icon: Trash2,
      danger: true,
      onSelect: () => actions.askDelete(task),
    },
  ];
}
