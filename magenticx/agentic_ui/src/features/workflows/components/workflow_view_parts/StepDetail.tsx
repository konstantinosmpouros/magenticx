import type { TFunction } from "i18next";
import { motion } from "framer-motion";
import { ChevronDown, ChevronUp, CircleAlert, Loader2, Play, RotateCcw } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type { WorkflowApprovalDecision, WorkflowTimelineRow } from "@/shared/lib/types";
import { Group, PanelBody, PanelHeader, PanelSection, Row } from "@/shared/ui/panel";
import { PANEL_ICON_BUTTON, SMALL_BUTTON } from "@/shared/lib/consts/panel";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { formatDuration } from "@/features/workflows/lib/format";
import { EXECUTION_STATUS_META } from "@/features/workflows/lib/status";
import type { RunStepTest } from "@/features/workflows/hooks/useRunStepTest";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";
import { ExecutionDetails } from "./ExecutionDetails";
import { StatusChip } from "./StatusChip";
import { PinnedChip } from "../workflow_parts/TestBadges";
import { useTranslation } from "react-i18next";

/** Statuses after which the step has something to test again (it ended). */
const ENDED = new Set(["succeeded", "failed", "pinned", "skipped", "cancelled"]);
/** Statuses with an output worth pinning. */
const HAS_OUTPUT = new Set(["succeeded", "pinned"]);

type StepDetailProps = {
  row: WorkflowTimelineRow;
  /** Every execution of the run in order (previous / next, the step's own runs). */
  rows: readonly WorkflowTimelineRow[];
  onBack: () => void;
  onOpenStep: (executionId: string) => void;
  onResume: (decision: WorkflowApprovalDecision, comment?: string) => Promise<void>;
  /** The Test section's actions; absent (no Test section) where the view cannot start runs. */
  test?: RunStepTest | null;
  /** The step's kind can be pinned (not condition / router / loop / approval). */
  pinnable?: boolean;
  /** The run has ended: Re-run from here can fork it. */
  runEnded?: boolean;
};

const retries = (t: TFunction<"workflows">, attempt: number | null | undefined) => {
  const n = (attempt ?? 1) - 1;
  return n > 0 ? t("stepDetail.afterRetries", { count: n }) : null;
};

/**
 * A step of the run, docked in the run panel (plan 50 §3.3 / §3.7, R8; on a
 * phone inside the run sheet), on the side-panel pattern: the header (step,
 * kind · duration · retries · branch, its status, previous / next, back to
 * all steps), the step's own runs when it ran more than once, the error or
 * the approval card in place for `waiting`, **Test** (Execute this step, Pin
 * its output, Re-run from here — test runs of the draft) and **Data** (Output
 * · Input, segmented; Saved and Tool calls beside them).
 */
export function StepDetail({
  row,
  rows,
  onBack,
  onOpenStep,
  onResume,
  test = null,
  pinnable = false,
  runEnded = false,
}: StepDetailProps) {
  const { t } = useTranslation("workflows");
  const { execution } = row;
  const nodeId = execution.nodeId;
  const meta = EXECUTION_STATUS_META[execution.status];
  const index = rows.findIndex((entry) => entry.execution.executionId === execution.executionId);
  const ownRuns = rows.filter((entry) => entry.execution.nodeId === nodeId);
  const go = (offset: number) => {
    const next = rows[index + offset];
    if (next) onOpenStep(next.execution.executionId);
  };

  const subtitle = [
    row.kindLabel,
    formatDuration(execution.durationMs),
    retries(t, execution.attempt),
    execution.branch ? t("stepDetail.took", { branch: execution.branch }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const ended = ENDED.has(execution.status);
  const pinned = test?.isPinned(nodeId) ?? false;
  const canPin = pinnable && HAS_OUTPUT.has(execution.status);
  const error = test?.errorOf(nodeId) ?? null;
  const pinError = test?.pinErrorOf(nodeId) ?? null;
  const upstream = error?.code === "missing_upstream" ? error.nodeIds[0] : null;
  const upstreamRow = upstream
    ? [...rows].reverse().find((entry) => entry.execution.nodeId === upstream) ?? null
    : null;

  const testSection =
    test && ended ? (
      <PanelSection label={t("stepDetail.test")} description={t("stepDetail.testHint")}>
        <Group>
          <Row
            title={t("stepDetail.execute")}
            description={t("stepDetail.executeHint")}
            control={
              <button
                type="button"
                onClick={() => void test.execute(nodeId)}
                disabled={test.starting}
                className={SMALL_BUTTON}
              >
                {test.starting ? (
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden />
                )}
                {t("stepDetail.executeButton")}
              </button>
            }
          />
          {canPin ? (
            <Row
              title={t("stepDetail.pin")}
              description={pinError ?? t("stepDetail.pinHint")}
              control={
                <ToggleSwitch
                  checked={pinned}
                  disabled={test.pinBusy(nodeId)}
                  onToggle={() => void test.togglePin(nodeId, execution.output)}
                  label={t("stepDetail.pin")}
                />
              }
            />
          ) : null}
          {runEnded ? (
            <Row
              title={t("stepDetail.rerun")}
              description={t("stepDetail.rerunHint")}
              control={
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className={SMALL_BUTTON} disabled={test.starting}>
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                      {t("stepDetail.rerunButton")}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-72 p-3.5" align="end">
                    <p className="text-[13px] font-semibold text-foreground">
                      {t("stepDetail.rerunConfirm", { step: row.label })}
                    </p>
                    <p className="mt-1 text-[12.5px] leading-5 text-muted-foreground">
                      {t("stepDetail.rerunBody")}
                    </p>
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        onClick={() => void test.rerunFrom(nodeId)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-primary px-3.5 text-[12.5px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-ring"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                        {t("runDialog.startTest")}
                      </button>
                    </div>
                  </PopoverContent>
                </Popover>
              }
            />
          ) : null}
        </Group>
        {error ? (
          <div
            role="alert"
            data-testid="run-step-test-error"
            data-code={error.code}
            className="mt-2 flex gap-2 rounded-xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2.5 text-[12.5px] leading-5 text-destructive"
          >
            <CircleAlert className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              {error.message}
              {upstreamRow ? (
                <button
                  type="button"
                  onClick={() => onOpenStep(upstreamRow.execution.executionId)}
                  className="ml-1.5 font-medium text-foreground underline underline-offset-2 focus-ring rounded"
                >
                  {t("stepDetail.openStep", { step: upstreamRow.label })}
                </button>
              ) : null}
            </span>
          </div>
        ) : null}
      </PanelSection>
    ) : null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="run-step-detail">
      <PanelHeader
        title={row.label}
        subtitle={subtitle}
        onBack={onBack}
        backLabel={t("stepDetail.allSteps")}
        actions={
          <span className="flex flex-shrink-0 items-center gap-0.5">
            {execution.status === "pinned" || (pinned && HAS_OUTPUT.has(execution.status)) ? (
              <PinnedChip className="mr-1" />
            ) : null}
            <StatusChip meta={meta} className="mr-1" />
            <button
              type="button"
              className={PANEL_ICON_BUTTON}
              aria-label={t("stepDetail.previous")}
              disabled={index <= 0}
              onClick={() => go(-1)}
            >
              <ChevronUp className="h-4 w-4" aria-hidden />
            </button>
            <button
              type="button"
              className={cn(PANEL_ICON_BUTTON, "-mr-1.5")}
              aria-label={t("stepDetail.next")}
              disabled={index < 0 || index >= rows.length - 1}
              onClick={() => go(1)}
            >
              <ChevronDown className="h-4 w-4" aria-hidden />
            </button>
          </span>
        }
      />
      <PanelBody>
        {ownRuns.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label={t("stepDetail.runsOfStep")}>
            <span className="mr-1 text-xs text-muted-foreground">{t("stepDetail.ranTimes", { count: ownRuns.length })}</span>
            {ownRuns.map((entry) => {
              const active = entry.execution.executionId === execution.executionId;
              return (
                <button
                  key={entry.execution.executionId}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onOpenStep(entry.execution.executionId)}
                  className={cn(
                    "relative rounded-full px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors focus-ring",
                    active ? "text-[hsl(var(--info))]" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {active ? (
                    <motion.span
                      layoutId="run-step-iteration"
                      className="absolute inset-0 rounded-full bg-[hsl(var(--info)/0.12)] ring-1 ring-[hsl(var(--info)/0.3)]"
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    />
                  ) : null}
                  <span className="relative">{t("templates.run", { index: entry.execution.iteration })}</span>
                </button>
              );
            })}
          </div>
        ) : null}
        <SectionBoundary label={t("sections.details")}>
          <ExecutionDetails
            execution={execution}
            label={row.label}
            kind={row.kind}
            kindLabel={row.kindLabel}
            passes={row.passes}
            onResume={onResume}
            hideTitle
            extra={testSection}
          />
        </SectionBoundary>
      </PanelBody>
    </div>
  );
}
