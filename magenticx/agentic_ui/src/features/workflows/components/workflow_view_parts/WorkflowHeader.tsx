import type { ReactNode } from "react";
import {
  CalendarClock,
  History,
  Loader2,
  MoreHorizontal,
  Pause,
  Pencil,
  Play,
  Square,
  Trash2,
  Workflow as WorkflowIcon,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { WorkflowSchedule } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  describeWorkflowSchedule,
  scheduleLastRun,
  scheduleNextLine,
} from "@/shared/lib/workflowSchedule";
import { ICON_BUTTON, PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/features/workflows/lib/consts";
import { TestRunBadge } from "../workflow_parts/TestBadges";
import { useTranslation } from "react-i18next";

type WorkflowHeaderProps = {
  name: string;
  description: string | null;
  /** The run picker (absent before the first run). */
  picker?: ReactNode;
  /** Shown while the selected run is live. */
  onCancel?: () => void;
  cancelling?: boolean;
  onRun: () => void;
  runDisabled?: boolean;
  /** Why Run is off, as its tooltip (e.g. "Not live yet — publish first"). */
  runHint?: string;
  /** Run's label (default "Run"; "Test run" before the first Publish, plan 50 D2). */
  runLabel?: string;
  /** A tooltip on an enabled Run (what it will run). */
  runTip?: string;
  /** The shown run is a test run of the draft: a "Test" badge by the name. */
  testRun?: boolean;
  /** Open the builder (the ⋯ menu's "Edit"). */
  onEdit?: () => void;
  /** Open the version history (the ⋯ menu's "Version history"). */
  onHistory?: () => void;
  /** Ask to delete the workflow (the ⋯ menu's "Delete workflow", last). */
  onDelete?: () => void;
  /** The workflow's schedule (its `trigger.schedule` start node): a line under the name. */
  schedule?: WorkflowSchedule | null;
  /** The clock the schedule line reads relative times against (ms). */
  now?: number;
  /** Pause (true) or resume (false) the schedule; no button without it. */
  onSetSchedulePaused?: (paused: boolean) => void;
  scheduleBusy?: boolean;
  /** The phone's one-row header (plan 50 R8): name and one line, the picker, Run / Cancel as icons, ⋯. */
  compact?: boolean;
};

/**
 * The ⋯ menu: Edit, Version history, (compact) Pause / Resume schedule, then
 * Delete workflow. Not modal, like the builder's ⋯ menu: a modal menu's body
 * lock could be left behind when the item navigates away.
 */
function HeaderMenu({
  onEdit,
  onHistory,
  onDelete,
  schedule,
}: {
  onEdit?: () => void;
  onHistory?: () => void;
  onDelete?: () => void;
  /** The compact header's schedule toggle, moved into the menu. */
  schedule?: { paused: boolean; onToggle: () => void; busy: boolean } | null;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  if (!onEdit && !onHistory && !onDelete && !schedule) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={cn(ICON_BUTTON, "touch-hit relative h-9 w-9 rounded-xl [@media(pointer:coarse)]:size-9")}
          aria-label={t("header.moreActions")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[11rem] rounded-xl p-1">
        {onEdit ? (
          <DropdownMenuItem onSelect={onEdit} className="gap-2 rounded-lg">
            <Pencil aria-hidden />
            {t("common:actions.edit")}
          </DropdownMenuItem>
        ) : null}
        {schedule ? (
          <DropdownMenuItem onSelect={schedule.onToggle} disabled={schedule.busy} className="gap-2 rounded-lg">
            {schedule.paused ? <CalendarClock aria-hidden /> : <Pause aria-hidden />}
            {schedule.paused ? t("header.resumeSchedule") : t("header.pauseSchedule")}
          </DropdownMenuItem>
        ) : null}
        {onHistory ? (
          <DropdownMenuItem onSelect={onHistory} className="gap-2 rounded-lg">
            <History aria-hidden />
            {t("header.versionHistory")}
          </DropdownMenuItem>
        ) : null}
        {onDelete ? (
          <>
            {onEdit || onHistory || schedule ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              onSelect={onDelete}
              className="gap-2 rounded-lg text-destructive focus:bg-destructive/10 focus:text-destructive"
            >
              <Trash2 aria-hidden />
              {t("header.deleteWorkflow")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The compact header's round 36px buttons (a 44px touch target by an invisible hit area). */
const COMPACT_BUTTON =
  "touch-hit relative inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full transition-[background-color,transform] focus-ring active:scale-[0.97] disabled:pointer-events-none disabled:opacity-60";

/**
 * The workflow view's header, in the Automations page's style: the
 * workflow's name and description on the left; the run picker,
 * Cancel (while the run is live) and the primary Run ▸ on the right. On a
 * phone the sidebar toggle leads, since the view covers the chat header's.
 * A scheduled workflow adds a line under the name: its cadence, next run (or
 * paused / finished), the last scheduled run and how it went, and Pause /
 * Resume. With `onHistory`, the ⋯ menu's "Version history" opens the builder's version history (as the agent page's version row opens its
 * History tab).
 *
 * `compact` (a phone, plan 50 R8) keeps it to one 56px row like the
 * preview's: the sidebar toggle, the name over one line (the schedule, else
 * the description), the run picker, Run or Cancel as a round icon, and ⋯
 * (which takes Pause / Resume schedule). A narrow desktop view (the app
 * sidebar open) takes it too, so the name keeps its room before the picker
 * and Run shrink; there the sidebar's own toggle stays, so this one hides.
 */
export function WorkflowHeader({
  name,
  description,
  picker,
  onCancel,
  cancelling = false,
  onRun,
  runDisabled = false,
  runHint,
  runLabel: runLabelProp,
  runTip,
  testRun = false,
  onEdit,
  onHistory,
  onDelete,
  schedule = null,
  now = Date.now(),
  onSetSchedulePaused,
  scheduleBusy = false,
  compact = false,
}: WorkflowHeaderProps) {
  const { t } = useTranslation(["workflows", "common"]);
  const runLabel = runLabelProp ?? t("header.run");
  const at = new Date(now);
  const lastRun = schedule ? scheduleLastRun(schedule, at) : null;
  const paused = schedule?.status === "paused";
  if (compact) {
    const line = schedule
      ? `${describeWorkflowSchedule(schedule)} · ${scheduleNextLine(schedule, at)}`
      : description;
    return (
      <header className="relative z-30 flex h-14 flex-shrink-0 items-center gap-1.5 border-b border-border/60 bg-background/95 px-2 backdrop-blur">
        <SidebarTrigger
          aria-label={t("header.toggleSidebar")}
          className="inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
        />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <h1 className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-foreground">{name}</h1>
            {testRun ? <TestRunBadge className="px-1" /> : null}
          </div>
          {line ? (
            <p
              className="flex min-w-0 items-center gap-1 text-[11.5px] text-muted-foreground"
              data-testid={schedule ? "workflow-header-schedule" : undefined}
              data-schedule-status={schedule?.status}
            >
              {schedule ? (
                paused ? (
                  <Pause className="h-3 w-3 flex-shrink-0" aria-hidden />
                ) : (
                  <CalendarClock className="h-3 w-3 flex-shrink-0" aria-hidden />
                )
              ) : null}
              <span className="truncate">{line}</span>
            </p>
          ) : null}
        </div>
        {picker}
        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            aria-label={t("header.cancelRun")}
            className={cn(
              COMPACT_BUTTON,
              "border border-border/70 text-muted-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive",
            )}
          >
            {cancelling ? (
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
            ) : (
              <Square className="h-3 w-3" aria-hidden />
            )}
          </button>
        ) : (
          <button
            type="button"
            onClick={onRun}
            disabled={runDisabled}
            aria-label={runDisabled && runHint ? `${runLabel}: ${runHint}` : runLabel}
            title={runDisabled ? runHint : runTip}
            className={cn(COMPACT_BUTTON, "bg-primary text-primary-foreground hover:bg-primary/90")}
          >
            <Play className="h-3.5 w-3.5" aria-hidden />
          </button>
        )}
        <HeaderMenu
          onEdit={onEdit}
          onHistory={onHistory}
          onDelete={onDelete}
          schedule={
            schedule && onSetSchedulePaused && schedule.status !== "finished"
              ? { paused, onToggle: () => onSetSchedulePaused(!paused), busy: scheduleBusy }
              : null
          }
        />
      </header>
    );
  }
  return (
    <header className="relative flex-shrink-0 border-b border-border/60 px-4 pb-3 pt-4 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <SidebarTrigger
            aria-label={t("header.toggleSidebar")}
            className="inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          <span className="hidden h-10 w-10 flex-shrink-0 place-items-center rounded-xl bg-primary/10 text-primary sm:grid">
            <WorkflowIcon className="h-[18px] w-[18px]" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground sm:text-xl">
                {name}
              </h1>
              {testRun ? <TestRunBadge /> : null}
            </div>
            {description ? (
              <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{description}</p>
            ) : null}
            {schedule ? (
              <div
                className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground"
                data-testid="workflow-header-schedule"
                data-schedule-status={schedule.status}
              >
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-foreground/90">
                  {paused ? (
                    <Pause
                      className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                  ) : (
                    <CalendarClock className="h-3.5 w-3.5 flex-shrink-0 text-primary" aria-hidden />
                  )}
                  <span className="truncate">{describeWorkflowSchedule(schedule)}</span>
                </span>
                <span aria-hidden>·</span>
                <span className="truncate">{scheduleNextLine(schedule, at)}</span>
                {lastRun ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden
                        className={cn(
                          "h-1.5 w-1.5 flex-shrink-0 rounded-full",
                          lastRun.failed ? "bg-destructive" : "bg-success",
                        )}
                      />
                      <span className="truncate">{lastRun.label}</span>
                    </span>
                  </>
                ) : null}
                {onSetSchedulePaused && schedule.status !== "finished" ? (
                  <button
                    type="button"
                    onClick={() => onSetSchedulePaused(!paused)}
                    disabled={scheduleBusy}
                    className="inline-flex min-h-[1.75rem] items-center gap-1 rounded-full border border-border/60 px-2.5 py-0.5 text-[11px] font-medium text-foreground transition-colors focus-ring disabled:opacity-60 [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:min-h-11"
                  >
                    {scheduleBusy ? (
                      <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden />
                    ) : paused ? (
                      <CalendarClock className="h-3 w-3" aria-hidden />
                    ) : (
                      <Pause className="h-3 w-3" aria-hidden />
                    )}
                    {paused ? t("header.resumeSchedule") : t("header.pauseSchedule")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Below the title on a phone, the full width: the run picker shrinks
            (truncating its label) so every action stays on screen. */}
        <div className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:flex-shrink-0">
          {picker}
          {onCancel ? (
            <button
              type="button"
              onClick={onCancel}
              disabled={cancelling}
              className={cn(
                SECONDARY_BUTTON,
                "[@media(hover:hover)]:hover:border-destructive/40 [@media(hover:hover)]:hover:text-destructive",
              )}
            >
              {cancelling ? (
                <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
              ) : (
                <Square className="h-3.5 w-3.5" aria-hidden />
              )}
              {t("common:actions.cancel")}
            </button>
          ) : null}
          {runDisabled && runHint ? (
            <Tooltip>
              <TooltipTrigger asChild>
                {/* A disabled button takes no pointer: the span carries the tooltip. */}
                <span tabIndex={0} className="rounded-xl focus-ring" aria-label={`${runLabel}: ${runHint}`}>
                  <button type="button" disabled className={cn(PRIMARY_BUTTON, "pointer-events-none")} tabIndex={-1} aria-hidden>
                    <Play className="h-4 w-4" aria-hidden />
                    {runLabel}
                  </button>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs">
                {runHint}
              </TooltipContent>
            </Tooltip>
          ) : runTip ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" onClick={onRun} disabled={runDisabled} className={PRIMARY_BUTTON}>
                  <Play className="h-4 w-4" aria-hidden />
                  {runLabel}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom" className="text-xs">
                {runTip}
              </TooltipContent>
            </Tooltip>
          ) : (
            <button type="button" onClick={onRun} disabled={runDisabled} className={PRIMARY_BUTTON}>
              <Play className="h-4 w-4" aria-hidden />
              {runLabel}
            </button>
          )}
          <HeaderMenu onEdit={onEdit} onHistory={onHistory} onDelete={onDelete} />
        </div>
      </div>
    </header>
  );
}
