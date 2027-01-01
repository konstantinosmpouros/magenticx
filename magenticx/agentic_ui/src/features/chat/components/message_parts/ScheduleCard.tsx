/**
 * A schedule the agent created or changed, as a card of the conversation: a
 * calendar leaf with the day it runs next, its name, its times in words, and
 * what can be done with it. Always as the schedule is now, from the same list
 * the sidebar shows, so a card from last week never says an old time. Until that
 * list knows what the call did, the card says what the call itself gave back.
 *
 * Written here because no ready-made component is a calendar leaf beside a
 * schedule's own actions; its surface and its buttons are the work cards'
 * (`command_card/`), which it stands beside in the chat.
 */
import { CalendarClock, CalendarX2, Pause, Play } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";

import { useScheduleRunning } from "@/features/automations/hooks/useScheduleActions";
import { useSchedulesSince } from "@/features/automations/hooks/useSchedulesSince";
import { schedulePath } from "@/features/automations/lib/routes";
import { scheduleEnd, scheduleName, scheduleNextLine } from "@/features/automations/lib/rows";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { canPause } from "@/features/automations/lib/scheduleMenu";
import { askedTimes, parseMadeSchedule, scheduleWords, type MadeSchedule } from "@/features/chat/lib/scheduleTools";
import { asToolArgs, parseToolArgs } from "@/features/chat/lib/toolPresentation";
import { useBackgroundTasksContext } from "@/features/inference";
import { useFormatters } from "@/shared/hooks/useFormatters";
import type { ScheduledTask, TimelineToolExecution } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { CommandCardButton, CommandCardSurface } from "./command_card/CommandCard";

const LEAF = "flex h-14 w-14 shrink-0 flex-col items-center overflow-hidden rounded-2xl border border-border bg-background";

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

/** What can be done with it; before the list knows it (no `task`), only opening. */
function Actions({ id, task }: { id: string; task: ScheduledTask | null }) {
  const { t } = useTranslation(["automations", "common"]);
  const navigate = useNavigate();
  const { runNow, togglePaused } = useScheduleRunning(useWorkspaceStore((s) => s.userId));
  const paused = task?.status === "paused";
  const Icon = paused ? CalendarClock : Pause;
  return (
    <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
      <CommandCardButton onClick={() => navigate(schedulePath(id))}>{t("common:actions.open")}</CommandCardButton>
      <CommandCardButton quiet disabled={!task || isRunningTask(task)} onClick={() => task && void runNow(task)}>
        <Play aria-hidden />
        {t("actions.runNow")}
      </CommandCardButton>
      {!task || canPause(task) ? (
        <CommandCardButton quiet disabled={!task} onClick={() => task && void togglePaused(task)}>
          <Icon aria-hidden />
          {t(paused ? "actions.resume" : "actions.pause")}
        </CommandCardButton>
      ) : null}
    </div>
  );
}

/** A change is saved this long before its call ends, at most. */
const SAVED_WITHIN_MS = 5_000;

function MadeScheduleCard({ tool, made }: { tool: TimelineToolExecution; made: MadeSchedule }) {
  const { t } = useTranslation(["chat", "automations"]);
  const schedules = useWorkspaceStore((s) => s.scheduledTasks);
  // A shared view has no tasks context: the schedule is not shared with the chat.
  const isOwn = useBackgroundTasksContext() !== null;
  const listed = isOwn ? schedules?.find((one) => one.id === made.id) : undefined;
  const asked = askedTimes(asToolArgs(parseToolArgs(tool.argsText)));
  // Both are the server's clock: a schedule last saved before this call is not yet what the call made of it.
  const older =
    made.changed && tool.endedAt !== undefined && listed !== undefined && listed.updatedAt.getTime() < tool.endedAt - SAVED_WITHIN_MS;
  const otherTimes = made.changed && listed !== undefined && asked !== "" && scheduleWords(listed) !== asked;
  const known = useSchedulesSince(tool.id, isOwn && (!listed || older || otherTimes));
  const task = older && !known ? undefined : listed;
  const gone = isOwn && schedules !== null && known && !task;
  const title = task ? scheduleName(task) : made.title;
  const times = task ? scheduleWords(task) : asked || (listed ? scheduleWords(listed) : "");
  const now = task ?? { status: made.paused ? "paused" : "active", nextRunAt: made.nextRunAt };
  const end = task ? scheduleEnd(task) : null;
  const saysNext = task !== undefined || (isOwn && !gone && (made.paused || made.nextRunAt !== null));
  return (
    <CommandCardSurface aria-label={title} data-testid="schedule-card">
      <div className="flex items-center gap-3.5 p-4">
        <CalendarLeaf day={saysNext && now.status === "active" ? (now.nextRunAt ?? null) : null} gone={gone} />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[15px] font-semibold leading-5 text-foreground [overflow-wrap:anywhere]">{title}</p>
          {times && !gone ? <p className="text-[13px] leading-5 text-foreground">{times}</p> : null}
          {saysNext ? (
            <p className="text-[12px] leading-[18px] text-muted-foreground">
              {[scheduleNextLine(now, new Date()), end && t("automations:schedule.ends.line", { end })].filter(Boolean).join(" · ")}
            </p>
          ) : null}
          {gone ? <p className="text-[12px] leading-[18px] text-muted-foreground">{t("scheduleTools.deleted")}</p> : null}
        </div>
      </div>
      {isOwn && !gone ? <Actions id={made.id} task={task ?? null} /> : null}
    </CommandCardSurface>
  );
}

export function ScheduleCard({ tool }: { tool: TimelineToolExecution }) {
  const made = parseMadeSchedule(tool.result);
  return made ? <MadeScheduleCard tool={tool} made={made} /> : null;
}
