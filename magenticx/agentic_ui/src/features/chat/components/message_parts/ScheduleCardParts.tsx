/**
 * The parts of a schedule's card (`ScheduleCard.tsx`), from the top: its name
 * and how it stands; the time in large with its next run beside it; what it will
 * do, until it is made; one line while a run goes, waits or has failed; and the
 * actions from edge to edge. The card itself is pressed to open the schedule, so
 * "Open" here is only its sign.
 *
 * Written here because no ready-made component is a time in large beside what
 * comes next; the face and the words of a state are the work cards' own.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  CirclePause,
  Hand,
  LoaderCircle,
  Pause,
  Play,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { useScheduleRunning } from "@/features/automations/hooks/useScheduleActions";
import { dayOf, daysFrom, scheduleRunWhen } from "@/features/automations/lib/rows";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { canPause } from "@/features/automations/lib/scheduleMenu";
import type { ScheduleCallPhase } from "@/features/chat/lib/scheduleCall";
import { runDay, untilRun, type ScheduleFace } from "@/features/chat/lib/scheduleFace";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { clock, formatRelative } from "@/shared/lib/schedule";
import type { ScheduledTask } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { useCardTransition } from "./command_card/cardMotion";
import { CommandCardFace, CommandCardNotice } from "./command_card/CommandCardParts";
import { Collapse } from "../Collapse";

const SECTION = "border-t border-border/70";

/** How it stands, once it is made. A run that waits is told under the time; the schedule is then as it was. */
function Status({ task }: { task: Pick<ScheduledTask, "status" | "liveStatus" | "isWaiting"> }) {
  const { t } = useTranslation("automations");
  if (isRunningTask(task) && !task.isWaiting) {
    return (
      <span className="[&_svg]:animate-spin [[data-still]_&_svg]:animate-none motion-reduce:[&_svg]:animate-none">
        <CommandCardNotice icon={LoaderCircle}>{t("status.running")}</CommandCardNotice>
      </span>
    );
  }
  switch (task.status) {
    case "paused":
      return <CommandCardNotice icon={CirclePause}>{t("status.paused")}</CommandCardNotice>;
    case "completed":
      return <CommandCardNotice icon={CheckCircle2}>{t("status.finished")}</CommandCardNotice>;
    case "failed":
      return (
        <CommandCardNotice icon={AlertTriangle} tone="destructive">
          {t("status.failed")}
        </CommandCardNotice>
      );
    default:
      return (
        <CommandCardNotice icon={CheckCircle2} tone="success">
          {t("status.active")}
        </CommandCardNotice>
      );
  }
}

export function ScheduleCardHead({
  title,
  phase,
  status,
}: {
  title: string;
  phase: ScheduleCallPhase;
  /** Null until it is made, and where the chat is shared. */
  status: Pick<ScheduledTask, "status" | "liveStatus" | "isWaiting"> | null;
}) {
  const { t } = useTranslation("chat");
  const isMade = phase === "made";
  return (
    <div className="flex items-center gap-3 px-4 pt-4">
      <CommandCardFace icon={CalendarClock} state={isMade ? "over" : phase === "approving" ? "wait" : "work"} />
      <div className="flex h-9 min-w-0 flex-1 flex-col justify-center">
        <h3
          className={cn("truncate text-base font-semibold text-foreground", isMade ? "leading-[22px]" : "leading-[18px]")}
          title={title}
        >
          {title}
        </h3>
        {isMade ? null : (
          <div className="flex text-[13px] leading-[18px] text-muted-foreground" aria-live="polite">
            {phase === "approving" ? (
              <CommandCardNotice icon={Hand} tone="warning">
                {t("workCard.approving")}
              </CommandCardNotice>
            ) : (
              t(phase === "saving" ? "scheduleCard.saving" : "artifact.preparing")
            )}
          </div>
        )}
      </div>
      <div className="flex text-[13px]" aria-live="polite" data-testid="schedule-card-status">
        {status ? <Status task={status} /> : null}
      </div>
    </div>
  );
}

/** What gives way to another: a short cross-fade in the same place. */
function Fade({ name, className, children }: { name: string; className?: string; children: ReactNode }) {
  const transition = useCardTransition();
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div
        key={name}
        className={className}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={transition({ duration: 0.25, ease: EASE_ENTER })}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

const Blank = ({ className }: { className: string }) => (
  <span className={cn("block rounded-lg bg-[hsl(var(--foreground)/0.09)]", className)} />
);

/** A time or "15 min" in the largest type; longer words in a smaller one, so what comes next keeps its place. */
function largeType(text: string): string {
  if (text.length <= 7) return "text-[54px] leading-[52px] tracking-[-0.035em]";
  if (text.length <= 11) return "text-[38px] leading-[44px] tracking-[-0.03em]";
  return "text-[26px] leading-8 tracking-[-0.02em]";
}

export function ScheduleTimes({
  face,
  on,
  now,
  next,
  every,
  first,
  lastRunAt,
  shared,
}: {
  /** Null while the call has not said when. */
  face: ScheduleFace | null;
  /** It runs by itself, or will once it is approved. */
  on: boolean;
  now: Date;
  next: Date | null;
  /** Seconds from the user's yes to its first run, for one that only says how often. */
  every: number | null;
  /** It does not exist yet: what comes is its first run. */
  first: boolean;
  lastRunAt: Date | null;
  /** Nobody's schedule here: when it runs next is not told. */
  shared: boolean;
}) {
  const { t } = useTranslation("chat");
  if (!face) {
    return (
      <div aria-hidden className="flex h-[112px] items-end justify-between gap-4 px-4 pb-4">
        <div>
          <Blank className="h-11 w-[136px]" />
          <Blank className="mt-3 h-3.5 w-24" />
        </div>
        <div className="flex flex-col items-end">
          <Blank className="h-3.5 w-16" />
          <Blank className="mt-2.5 h-3.5 w-20" />
        </div>
      </div>
    );
  }
  const comes = on && (next !== null || every !== null);
  const day = next ? runDay(next, face.large, now) : every === null ? "" : formatRelative(new Date(now.getTime() + every * 1000), now);
  const then = next ? untilRun(next, now).words : !comes && lastRunAt ? t("scheduleCard.last", { day: dayOf(lastRunAt, now) }) : "";
  return (
    <div className="flex min-h-[112px] items-end justify-between gap-4 px-4 pb-4 pt-3">
      <div className="relative min-w-0">
        <Fade
          name={face.large}
          className={cn(
            "font-semibold tabular-nums [overflow-wrap:anywhere]",
            largeType(face.large),
            on ? "text-foreground" : "text-muted-foreground/70",
          )}
        >
          {face.large}
        </Fade>
        {face.words ? <p className="mt-2 line-clamp-2 text-[15px] leading-5 text-muted-foreground">{face.words}</p> : null}
      </div>
      {shared ? null : (
        <div className="shrink-0 text-right" data-testid="schedule-card-next">
          <p className="text-[13px] leading-[18px] text-muted-foreground">
            {t(!comes ? "scheduleCard.noNextRun" : first ? "scheduleCard.firstRun" : "scheduleCard.nextRun")}
          </p>
          {day ? <p className="text-[15px] font-semibold leading-5 tabular-nums text-foreground">{day}</p> : null}
          {then ? <p className="mt-2 text-[15px] leading-5 text-muted-foreground">{then}</p> : null}
        </div>
      )}
    </div>
  );
}

/** What it will do. While it is being written its newest lines show, with the caret after them. */
export function ScheduleInstruction({ text, writing }: { text: string; writing: boolean }) {
  return (
    <div className={cn(SECTION, "px-4 py-3.5 text-[14px] leading-5 text-foreground/85")}>
      <div className="flex h-10 flex-col justify-end overflow-hidden">
        <p className={cn("min-h-10 shrink-0 [overflow-wrap:anywhere]", !writing && "line-clamp-2")}>
          {text}
          {writing ? (
            <span aria-hidden className="card-loop card-caret ml-px inline-block h-3.5 w-[1.5px] translate-y-0.5 bg-primary" />
          ) : null}
        </p>
      </div>
    </div>
  );
}

/** Whether its last run failed, or could not start: its row says "running" from the start on, the end is in its answer. */
const lastRunFailed = (task: ScheduledTask): boolean =>
  task.lastRunStatus === "failed" || (task.lastRunStatus !== "skipped" && task.liveStatus === "failed");

/** One line more while a run goes or waits for the user, and after one that failed. */
export function ScheduleRunLine({ task, now }: { task: ScheduledTask; now: Date }) {
  const { t } = useTranslation(["chat", "automations"]);
  const isRunning = isRunningTask(task);
  // Given up by itself, its state already says so.
  const failed = !isRunning && task.status !== "failed" && lastRunFailed(task);
  // A slot that was skipped meanwhile moved the time on: it is not when this run began.
  const at = task.lastRunStatus === "skipped" ? null : task.lastRunAt;
  const when = at && (daysFrom(now, at) === 0 ? clock(at.getHours(), at.getMinutes()) : scheduleRunWhen(at, now));
  return (
    <Collapse open={isRunning || failed}>
      <div className={cn(SECTION, "flex min-h-10 flex-wrap items-center gap-x-3 px-4 py-1 text-[13px]")} data-testid="schedule-card-run">
        {task.isWaiting ? (
          <CommandCardNotice icon={Hand} tone="warning">
            {t("scheduleCard.waits")}
          </CommandCardNotice>
        ) : failed ? (
          <CommandCardNotice icon={AlertTriangle} tone="destructive">
            {when ? t("scheduleCard.failedAt", { when }) : t("automations:row.lastRunFailed")}
          </CommandCardNotice>
        ) : (
          <span className="text-foreground">
            {when ? t("scheduleCard.runningSince", { when }) : t("automations:row.runningNow")}
          </span>
        )}
        {isRunning ? (
          <span className="ml-auto text-muted-foreground">{t(task.isWaiting ? "scheduleCard.openToAnswer" : "scheduleCard.openToWatch")}</span>
        ) : null}
      </div>
    </Collapse>
  );
}

const CELL =
  "flex min-h-12 min-w-0 flex-1 items-center justify-center gap-2 px-2 py-1 text-center text-[14px] leading-4 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";

function BarButton(props: Omit<ComponentPropsWithoutRef<"button">, "type" | "className">) {
  return (
    <button
      type="button"
      className={cn(
        CELL,
        "text-foreground transition-colors duration-150 hover:bg-[hsl(var(--hover-surface))] disabled:opacity-40 disabled:hover:bg-transparent [&_svg]:text-muted-foreground focus-ring focus-visible:ring-inset",
      )}
      {...props}
    />
  );
}

/** What can be done with it, from edge to edge; before the list knows it (no `task`), only opening. */
export function ScheduleActionsBar({ task }: { task: ScheduledTask | null }) {
  const { t } = useTranslation(["automations", "common"]);
  const { runNow, togglePaused } = useScheduleRunning(useWorkspaceStore((s) => s.userId));
  const isPaused = task?.status === "paused";
  const Icon = isPaused ? CalendarClock : Pause;
  return (
    <div className={cn(SECTION, "flex divide-x divide-border/70")}>
      <span aria-hidden className={cn(CELL, "font-semibold text-primary")}>
        {t("common:actions.open")}
        <ArrowRight />
      </span>
      <BarButton disabled={!task || isRunningTask(task)} onClick={() => task && void runNow(task)}>
        <Play aria-hidden />
        {t("actions.runNow")}
      </BarButton>
      {!task || canPause(task) ? (
        <BarButton disabled={!task} onClick={() => task && void togglePaused(task)}>
          <Icon aria-hidden />
          {t(isPaused ? "actions.resume" : "actions.pause")}
        </BarButton>
      ) : null}
    </div>
  );
}
