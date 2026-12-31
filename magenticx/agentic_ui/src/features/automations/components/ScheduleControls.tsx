/** A schedule's switch and its Run now button, the same on its page and in the side panel. */
import { Play } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ScheduleActions, ScheduledTask } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { scheduleName } from "@/features/automations/lib/rows";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { canPause } from "@/features/automations/lib/scheduleMenu";
import { PRIMARY_BUTTON } from "@/features/automations/lib/styles";

type Props = { task: ScheduledTask; actions: ScheduleActions };

/** On while it runs at its times. A finished one has none left, so no switch. */
export function ScheduleSwitch({ task, actions }: Props) {
  const { t } = useTranslation("automations");
  if (!canPause(task)) return null;
  return (
    <ToggleSwitch
      size="sm"
      checked={task.status !== "paused"}
      onToggle={() => void actions.togglePaused(task)}
      label={t("schedule.switch", { name: scheduleName(task) })}
    />
  );
}

export function RunNowButton({ task, actions, className }: Props & { className?: string }) {
  const { t } = useTranslation("automations");
  return (
    <button
      type="button"
      disabled={isRunningTask(task)}
      onClick={() => void actions.runNow(task)}
      className={cn(PRIMARY_BUTTON, className)}
    >
      <Play className="h-3.5 w-3.5" aria-hidden />
      {t("actions.runNow")}
    </button>
  );
}
