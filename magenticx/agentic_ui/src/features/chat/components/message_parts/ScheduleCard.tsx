/**
 * A schedule the agent created or changed, as a card of the conversation: a
 * calendar leaf with the day it runs next, its name, its times in words, and
 * what can be done with it. Always as the schedule is now, from the same list
 * the sidebar shows, so a card from last week never says an old time.
 *
 * Written here because no ready-made component is a calendar leaf beside a
 * schedule's own actions; the buttons are the Automations page's.
 */
import { CalendarClock, CalendarX2, Pause, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useScheduleRunning } from "@/features/automations/hooks/useScheduleActions";
import { schedulePath } from "@/features/automations/lib/routes";
import { scheduleEnd, scheduleName, scheduleNextLine } from "@/features/automations/lib/rows";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { canPause } from "@/features/automations/lib/scheduleMenu";
import { GHOST_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/features/automations/lib/styles";
import { askedTimes, parseMadeSchedule, scheduleWords } from "@/features/chat/lib/scheduleTools";
import { asToolArgs, parseToolArgs } from "@/features/chat/lib/toolPresentation";
import { useBackgroundTasksContext } from "@/features/inference";
import { useFormatters } from "@/shared/hooks/useFormatters";
import type { ScheduledTask, TimelineToolExecution } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const LEAF = "flex h-14 w-14 shrink-0 flex-col items-center overflow-hidden rounded-2xl border border-border bg-background";
const BUTTON = "h-8 text-[13px]";

/** The day it runs next, torn from a calendar; an icon when no day is ahead. */
function CalendarLeaf({ day, gone }: { day: Date | null; gone: boolean }) {
  const { date } = useFormatters();
  if (!day) {
    const Icon = gone ? CalendarX2 : CalendarClock;
    return (
      <span aria-hidden className={cn(LEAF, "justify-center text-muted-foreground")}>
        <Icon className="h-5 w-5" />
      </span>
    );
  }
  return (
    <span aria-hidden className={LEAF}>
      <span className="w-full bg-primary py-0.5 text-center text-[10.5px] font-semibold leading-4 text-primary-foreground">
        {date(day, { month: "short" })}
      </span>
      <span className="flex flex-1 items-center text-xl font-semibold tabular-nums leading-none text-foreground">
        {day.getDate()}
      </span>
    </span>
  );
}

function Actions({ task }: { task: ScheduledTask }) {
  const { t } = useTranslation(["automations", "common"]);
  const navigate = useNavigate();
  const { runNow, togglePaused } = useScheduleRunning(useWorkspaceStore((s) => s.userId));
  const paused = task.status === "paused";
  const Icon = paused ? CalendarClock : Pause;
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 px-4 py-3">
      <button type="button" onClick={() => navigate(schedulePath(task.id))} className={cn(PRIMARY_BUTTON, BUTTON)}>
        {t("common:actions.open")}
      </button>
      <button
        type="button"
        disabled={isRunningTask(task)}
        onClick={() => void runNow(task)}
        className={cn(SECONDARY_BUTTON, BUTTON, "disabled:pointer-events-none disabled:opacity-50")}
      >
        <Play className="h-3.5 w-3.5" aria-hidden />
        {t("actions.runNow")}
      </button>
      {canPause(task) ? (
        <button type="button" onClick={() => void togglePaused(task)} className={cn(GHOST_BUTTON, BUTTON)}>
          <Icon className="h-3.5 w-3.5" aria-hidden />
          {t(paused ? "actions.resume" : "actions.pause")}
        </button>
      ) : null}
    </div>
  );
}

export function ScheduleCard({ tool }: { tool: TimelineToolExecution }) {
  const { t } = useTranslation(["chat", "automations"]);
  const made = parseMadeSchedule(tool.result);
  const schedules = useWorkspaceStore((s) => s.scheduledTasks);
  // A shared view has no tasks context: the schedule is not shared with the chat.
  const isOwn = useBackgroundTasksContext() !== null;
  if (!made) return null;
  const task = isOwn ? schedules?.find((one) => one.id === made.id) : undefined;
  const gone = isOwn && schedules !== null && !task;
  const title = task ? scheduleName(task) : made.title;
  const times = task ? scheduleWords(task) : askedTimes(asToolArgs(parseToolArgs(tool.argsText)));
  const end = task ? scheduleEnd(task) : null;
  return (
    <section
      aria-label={title}
      data-testid="schedule-card"
      className="mb-1.5 w-[440px] max-w-full overflow-hidden rounded-[1.4rem] border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_8px_24px_-12px_hsl(var(--foreground)/0.12)] max-sm:w-full"
    >
      <div className="flex items-center gap-3.5 p-4">
        <CalendarLeaf day={task?.status === "active" ? (task.nextRunAt ?? null) : null} gone={gone} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[15px] font-semibold leading-5 text-foreground [overflow-wrap:anywhere]">{title}</p>
          {times && !gone ? <p className="mt-0.5 text-[13px] leading-5 text-foreground">{times}</p> : null}
          {task ? (
            <p className="text-[12px] leading-[18px] text-muted-foreground">
              {[scheduleNextLine(task, new Date()), end && t("automations:schedule.ends.line", { end })].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          {gone ? <p className="text-[12px] leading-[18px] text-muted-foreground">{t("scheduleTools.deleted")}</p> : null}
        </div>
      </div>
      {task ? <Actions task={task} /> : null}
    </section>
  );
}
