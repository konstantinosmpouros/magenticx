/**
 * The panel's Schedule tab, in a chat that a schedule's run made: when it runs,
 * its switch, Run now and Edit, and all its runs, each leading to its chat.
 */
import { useState } from "react";
import { CalendarClock, Pencil } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ScheduleActions, ScheduledTask, ScheduledTaskRun } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { RunNowButton, ScheduleSwitch } from "@/features/automations/components/ScheduleControls";
import { ScheduleRuns } from "@/features/automations/components/ScheduleRuns";
import { useScheduleRuns } from "@/features/automations/hooks/useScheduleRuns";
import { scheduleCadence, scheduleEnd, scheduleNextLine } from "@/features/automations/lib/rows";
import { SECONDARY_BUTTON } from "@/features/automations/lib/styles";
import { EmptyTab } from "./PanelParts";

/** What the Schedule tab shows and does. */
export type PanelSchedule = {
  task: ScheduledTask;
  actions: ScheduleActions;
  /** The conversation on screen. */
  conversationId: string | null;
  onOpenRun: (run: ScheduledTaskRun) => void;
};

export function ScheduleTab({
  schedule: { task, actions, conversationId, onOpenRun },
  onLeave,
}: {
  schedule: PanelSchedule;
  /** Closes a sheet, which would cover the chat that opens. */
  onLeave: () => void;
}) {
  const { t } = useTranslation(["automations", "common"]);
  const runs = useScheduleRuns(task);
  const end = scheduleEnd(task);
  // Several runs may share the chat on screen: the one just gone to, else the newest.
  const [wentTo, setWentTo] = useState<string | null>(null);
  const here = runs.runs.filter((run) => run.conversationId && run.conversationId === conversationId);
  const openRun = here.find((run) => run.id === wentTo) ?? here[0];
  return (
    <>
      <section aria-label={t("schedule.tab")} className="m-1.5 rounded-[1.2rem] border border-border p-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold text-foreground">{scheduleCadence(task)}</p>
            <p className="mt-1 text-[13px] text-muted-foreground">{scheduleNextLine(task, new Date())}</p>
            {end ? <p className="mt-0.5 text-[13px] text-muted-foreground">{t("schedule.ends.line", { end })}</p> : null}
          </div>
          <ScheduleSwitch task={task} actions={actions} />
        </div>
        <div className="mt-3.5 flex flex-wrap gap-2">
          <RunNowButton task={task} actions={actions} className="h-8 text-[13px]" />
          <button
            type="button"
            onClick={() => actions.edit(task)}
            className={cn(SECONDARY_BUTTON, "h-8 text-[13px]")}
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden />
            {t("common:actions.edit")}
          </button>
        </div>
      </section>
      <section aria-label={t("schedule.runs")} className="mt-3 px-1.5">
        <h3 className="flex h-7 items-center justify-between px-2.5 text-xs text-muted-foreground">
          {t("schedule.runs")}
          {runs.total ? <span className="tabular-nums">{runs.total}</span> : null}
        </h3>
        <ScheduleRuns
          runs={runs}
          label={t("schedule.runs")}
          openRunId={openRun?.id}
          onOpen={(run) => {
            setWentTo(run.id);
            onOpenRun(run);
            onLeave();
          }}
          empty={<EmptyTab icon={CalendarClock} title={t("schedule.noRuns")} text={t("schedule.noRunsHere")} />}
        />
      </section>
    </>
  );
}
