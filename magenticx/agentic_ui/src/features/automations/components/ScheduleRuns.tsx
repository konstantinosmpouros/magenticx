/**
 * A schedule's runs as a list of one-line rows: how each went, when, and what is
 * worth saying about it. On its page and in the side panel's Schedule tab.
 */
import type { ReactNode } from "react";
import { CircleCheck, CircleMinus, CircleSlash, CircleX, Hand, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ScheduledTaskRun, ScheduledTaskRunStatus } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Loader } from "@/shared/ui/shadcn-io/loader";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { useScheduleRuns } from "@/features/automations/hooks/useScheduleRuns";
import { scheduleRunWhen } from "@/features/automations/lib/rows";
import { SECONDARY_BUTTON } from "@/features/automations/lib/styles";

const ICONS: Record<Exclude<ScheduledTaskRunStatus, "running">, { icon: LucideIcon; tone: string }> = {
  completed: { icon: CircleCheck, tone: "text-success" },
  waiting: { icon: Hand, tone: "text-warning" },
  failed: { icon: CircleX, tone: "text-destructive" },
  cancelled: { icon: CircleMinus, tone: "text-muted-foreground" },
  skipped: { icon: CircleSlash, tone: "text-muted-foreground" },
};
/** The catalogue's word for each (`status.*`). */
const STATUS_WORDS = {
  running: "running",
  waiting: "waiting",
  completed: "succeeded",
  failed: "failed",
  cancelled: "cancelled",
  skipped: "skipped",
} as const satisfies Record<ScheduledTaskRunStatus, string>;

const ROW =
  "flex h-10 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13px] text-foreground [@media(pointer:coarse)]:h-11";

function RunRow({ run, isOpen, onOpen }: { run: ScheduledTaskRun; isOpen: boolean; onOpen: () => void }) {
  const { t } = useTranslation("automations");
  const word = t(`status.${STATUS_WORDS[run.status]}`);
  // How it went is worth a word only when it did not simply go well.
  const goesUnsaid = run.status === "completed" || run.status === "running";
  const note = goesUnsaid ? (run.byHand ? t("schedule.byHand") : null) : word;
  const { icon: Icon, tone } = run.status === "running" ? { icon: null, tone: "" } : ICONS[run.status];
  const content = (
    <>
      <span aria-hidden className={cn("grid w-4 shrink-0 place-items-center", tone)}>
        {Icon ? <Icon className="h-4 w-4" /> : <Loader size={14} className="text-muted-foreground" />}
      </span>
      <span className={cn("min-w-0 flex-1 truncate tabular-nums", isOpen && "font-medium")}>
        {scheduleRunWhen(run.startedAt, new Date())}
      </span>
      {goesUnsaid ? <span className="sr-only">{word}</span> : null}
      {note ? <span className="shrink-0 text-xs text-muted-foreground">{note}</span> : null}
      {run.error ? <span className="sr-only">{run.error}</span> : null}
    </>
  );
  const row = run.conversationId ? (
    <button
      type="button"
      onClick={onOpen}
      aria-current={isOpen || undefined}
      className={cn(
        ROW,
        "transition-colors focus-ring",
        isOpen ? "bg-[hsl(var(--hover-surface))]" : "hover:bg-[hsl(var(--hover-surface))]",
      )}
    >
      {content}
    </button>
  ) : (
    // Focusable only for its tooltip: there is no chat to open.
    <div tabIndex={run.error ? 0 : undefined} className={cn(ROW, "text-muted-foreground focus-ring")}>
      {content}
    </div>
  );
  if (!run.error) return <li>{row}</li>;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger asChild>{row}</TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-xs whitespace-pre-wrap break-words">
          {run.error}
        </TooltipContent>
      </Tooltip>
    </li>
  );
}

export function ScheduleRuns({
  runs,
  label,
  empty,
  openRunId = null,
  onOpen,
}: {
  runs: ReturnType<typeof useScheduleRuns>;
  /** The list's accessible name. */
  label: string;
  /** What stands here before the first one. */
  empty: ReactNode;
  /** The one whose chat is on screen. */
  openRunId?: string | null;
  onOpen: (run: ScheduledTaskRun) => void;
}) {
  const { t } = useTranslation(["automations", "common"]);
  if (runs.hasFailed && !runs.runs.length)
    return (
      <div role="alert" className="flex flex-col items-center gap-3 px-3 py-8 text-center text-[13px] text-muted-foreground">
        {t("schedule.runsFailed")}
        <button type="button" onClick={runs.retry} className={SECONDARY_BUTTON}>
          {t("common:actions.retry")}
        </button>
      </div>
    );
  if (runs.isLoading && !runs.runs.length)
    return (
      <div aria-busy="true" aria-label={label} className="space-y-1">
        {[0, 1, 2].map((row) => (
          <div key={row} className="flex h-10 items-center px-2.5">
            <div className="loading-skeleton h-3.5 w-2/5 rounded-full" />
          </div>
        ))}
      </div>
    );
  if (!runs.runs.length) return empty;
  return (
    <>
      <ul aria-label={label}>
        {runs.runs.map((run) => (
          <RunRow key={run.id} run={run} isOpen={run.id === openRunId} onOpen={() => onOpen(run)} />
        ))}
      </ul>
      {runs.hasMore ? (
        <button
          type="button"
          disabled={runs.isLoadingMore}
          onClick={runs.loadMore}
          className="mt-1 h-10 w-full rounded-xl text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:opacity-60 [@media(pointer:coarse)]:h-11"
        >
          {t("schedule.showMore")}
        </button>
      ) : null}
    </>
  );
}
