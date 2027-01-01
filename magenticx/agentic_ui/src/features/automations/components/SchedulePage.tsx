/**
 * A schedule's own page, until a run of it has a chat: from then on opening it
 * opens that chat (`pages/ScheduleView`). When it runs next, its runs so far (the
 * ones that got no chat: failed, skipped), and how it is set up.
 */
import type { ReactNode } from "react";
import { ArrowLeft, History, Pencil, SearchX } from "lucide-react";
import { useTranslation } from "react-i18next";

import { APPROVAL_MODE_HINTS, APPROVAL_MODE_SHORT_LABELS } from "@/shared/lib/consts";
import type { ScheduleActions, ScheduledTask, ScheduledTaskRun } from "@/shared/lib/types";
import { SidebarTrigger } from "@/shared/ui/sidebar";
import { SoftPanel } from "@/shared/ui/surfaces";
import { RowMenu } from "@/features/automations/components/automations_parts/AutomationRow";
import { RunNowButton, ScheduleSwitch } from "@/features/automations/components/ScheduleControls";
import { ScheduleRuns } from "@/features/automations/components/ScheduleRuns";
import { useScheduleRuns } from "@/features/automations/hooks/useScheduleRuns";
import { scheduleCadence, scheduleEnd, scheduleName, scheduleNextLine } from "@/features/automations/lib/rows";
import { scheduleMenu } from "@/features/automations/lib/scheduleMenu";
import { PRIMARY_BUTTON } from "@/features/automations/lib/styles";

/** What the page has a button for is not in its menu again. */
const ON_THE_PAGE = ["run", "toggle", "edit"];

const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1);

/** The page's frame: the way back, and on a phone the sidebar's button. */
export function ScheduleFrame({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  const { t } = useTranslation("common");
  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8">
      <div className="mx-auto w-full max-w-[60rem] pb-16 pt-4 sm:pt-6">
        <div className="flex items-center gap-1">
          <SidebarTrigger
            aria-label={t("sidebar.toggle")}
            className="-ml-2 inline-flex h-10 w-10 flex-shrink-0 rounded-xl bg-transparent text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:bg-[hsl(var(--hover-surface-strong))] focus-visible:ring-2 focus-visible:ring-ring md:hidden [&_svg]:size-5"
          />
          <button
            type="button"
            onClick={onBack}
            className="-ml-1.5 inline-flex items-center gap-2 rounded-lg px-1.5 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-ring [@media(pointer:coarse)]:min-h-11"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            {t("actions.back")}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** An id that is none of the user's schedules: unknown, deleted or someone else's, all said the same way. */
export function ScheduleNotFound({ onBack }: { onBack: () => void }) {
  const { t } = useTranslation("automations");
  return (
    <SoftPanel className="mt-6 px-6 py-12 text-center">
      <span className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
        <SearchX size={20} aria-hidden />
      </span>
      <h1 className="text-base font-semibold text-foreground">{t("schedule.notFound.title")}</h1>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{t("schedule.notFound.body")}</p>
      <button type="button" onClick={onBack} className={`${PRIMARY_BUTTON} mt-5`}>
        <ArrowLeft className="h-4 w-4" aria-hidden /> {t("schedule.notFound.back")}
      </button>
    </SoftPanel>
  );
}

/** One line of the Details card. */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-t border-border/60 px-[18px] py-3.5 first:border-t-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground">{children}</dd>
    </div>
  );
}

export function SchedulePage({
  task,
  actions,
  onOpenRun,
}: {
  task: ScheduledTask;
  actions: ScheduleActions;
  onOpenRun: (run: ScheduledTaskRun) => void;
}) {
  const { t } = useTranslation(["automations", "common"]);
  const runs = useScheduleRuns(task);
  const end = scheduleEnd(task);
  const name = scheduleName(task);
  return (
    <>
      <header className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 sm:mt-5">
        <div className="min-w-0 max-w-full">
          <h1 className="line-clamp-2 break-words text-xl font-semibold tracking-tight text-foreground sm:text-[1.625rem] sm:leading-tight">
            {name}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{scheduleNextLine(task, new Date())}</p>
        </div>
        <div className="flex items-center gap-3">
          <ScheduleSwitch task={task} actions={actions} />
          <RunNowButton task={task} actions={actions} className="h-9" />
          <RowMenu name={name} actions={scheduleMenu(task, actions).filter((action) => !ON_THE_PAGE.includes(action.id))} />
        </div>
      </header>

      <div className="mt-8 grid gap-7 lg:grid-cols-[minmax(0,1fr)_340px]">
        <section aria-label={t("schedule.history")}>
          <h2 className="flex h-7 items-center text-sm font-semibold text-foreground">{t("schedule.history")}</h2>
          <div className="mt-2 flex min-h-[220px] flex-col rounded-[1.4rem] border border-border bg-card p-2 lg:min-h-[330px]">
            <ScheduleRuns
              runs={runs}
              label={t("schedule.history")}
              onOpen={onOpenRun}
              empty={
                <div className="m-auto flex flex-col items-center gap-1.5 px-4 py-8 text-center">
                  <History className="mb-1.5 h-6 w-6 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                  <p className="text-sm text-foreground">{t("schedule.noRuns")}</p>
                  <p className="text-[13px] text-muted-foreground">{t("schedule.noRunsText")}</p>
                </div>
              }
            />
          </div>
        </section>

        <section aria-label={t("schedule.details")} className="min-w-0">
          <div className="flex h-7 items-center justify-between">
            <h2 className="text-sm font-semibold text-foreground">{t("schedule.details")}</h2>
            <button
              type="button"
              onClick={() => actions.edit(task)}
              className="touch-hit relative -mr-1.5 inline-flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-ring"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              {t("common:actions.edit")}
            </button>
          </div>
          <dl className="mt-2 rounded-[1.4rem] border border-border bg-card">
            <Detail label={t("schedule.instructions")}>{task.prompt}</Detail>
            <Detail label={t("form.agent")}>{task.agentName || t("row.agentFallback")}</Detail>
            <Detail label={t("timing.repeats")}>
              {scheduleCadence(task)}
              {end ? <span className="block text-muted-foreground">{t("schedule.ends.line", { end })}</span> : null}
            </Detail>
            <Detail label={t("form.steps.results")}>
              {t(task.targetMode === "bound" ? "target.bound" : "target.fresh")}
            </Detail>
            <Detail label={t("form.steps.approvals")}>
              {t("schedule.approvalMode", {
                mode: APPROVAL_MODE_SHORT_LABELS[task.approvalMode],
                hint: lowerFirst(APPROVAL_MODE_HINTS[task.approvalMode]),
              })}
            </Detail>
            <Detail label={t("form.notifyMe")}>{t(task.notify ? "schedule.on" : "schedule.off")}</Detail>
          </dl>
        </section>
      </div>
    </>
  );
}
