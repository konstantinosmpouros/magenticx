import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import type {
  WorkflowApprovalDecision,
  WorkflowRun,
  WorkflowRunPanelTab,
  WorkflowRunView,
  WorkflowTimelineRow,
} from "@/shared/lib/types";
import { VIEW_MOTION } from "@/features/workflows/lib/consts";
import { TERMINAL_RUN_STATUSES } from "@/features/workflows/lib/runStatus";
import type { RunStepTest } from "@/features/workflows/hooks/useRunStepTest";
import { ExecutionTimeline } from "./ExecutionTimeline";
import { RunResult } from "./RunResult";
import { StepDetail } from "./StepDetail";
import { SectionBoundary } from "@/shared/ui/SectionBoundary";
import { UnderlineTabs } from "@/shared/ui/underline-tabs";
import { useTranslation } from "react-i18next";
import type { WorkflowsKey } from "@/features/workflows/lib/i18n";

type RunPanelProps = {
  run: WorkflowRun;
  view: WorkflowRunView | null;
  rows: readonly WorkflowTimelineRow[];
  now: number;
  tab: WorkflowRunPanelTab;
  onTab: (tab: WorkflowRunPanelTab) => void;
  /** The step shown in Steps (a pick, else the newest); its details open only when `stepOpen`. */
  selectedRow: WorkflowTimelineRow | null;
  stepOpen: boolean;
  onOpenStep: (executionId: string) => void;
  onCloseStep: () => void;
  following: boolean;
  onFollow: () => void;
  isLive: boolean;
  onResume: (decision: WorkflowApprovalDecision, comment?: string) => Promise<void>;
  /** The step detail's Test section (Execute, Pin, Re-run from here). */
  test?: RunStepTest | null;
  /** Whether a step's kind can be pinned. */
  pinnable?: (kind: string) => boolean;
};

/** The panel's tabs (`label`: a "workflows" key). */
const TABS: ReadonlyArray<{ id: WorkflowRunPanelTab; label: WorkflowsKey }> = [
  { id: "result", label: "runPanel.tabs.result" },
  { id: "steps", label: "runPanel.tabs.steps" },
];

/**
 * Where a view sits, left to right — Result, the step list, then each step in
 * run order — so a change slides the way the user moved (forward from the
 * right, back from the left).
 */
const viewRank = (tab: WorkflowRunPanelTab, stepOpen: boolean, index: number) =>
  tab === "result" ? -2 : stepOpen ? index : -1;

/**
 * The run panel beside the graph (on a phone inside the run sheet): **Result**
 * (the outcome, what matters) and **Steps** (the timeline). A step — picked
 * there, from Result or on the graph — takes the whole panel as its step
 * detail (`StepDetail`: header with All steps and its neighbours, Test, Data).
 * The chosen tab is underlined in place, and views slide in the direction the
 * user went.
 */
export function RunPanel({
  run,
  view,
  rows,
  now,
  tab,
  onTab,
  selectedRow,
  stepOpen,
  onOpenStep,
  onCloseStep,
  following,
  onFollow,
  isLive,
  onResume,
  test = null,
  pinnable,
}: RunPanelProps) {
  const { t } = useTranslation("workflows");
  const tabsId = React.useId();
  const reduceMotion = useReducedMotion();
  const index = selectedRow
    ? rows.findIndex((row) => row.execution.executionId === selectedRow.execution.executionId)
    : -1;

  const rank = viewRank(tab, stepOpen && Boolean(selectedRow), index);
  const lastRank = React.useRef(rank);
  const direction = rank >= lastRank.current ? 1 : -1;
  React.useEffect(() => {
    lastRank.current = rank;
  }, [rank]);

  const viewKey =
    tab === "result" ? "result" : stepOpen && selectedRow ? `step:${selectedRow.execution.executionId}` : "steps";
  const shift = reduceMotion ? 0 : VIEW_MOTION.shift;
  const slide = {
    initial: { opacity: 0, x: direction * shift },
    animate: { opacity: 1, x: 0 },
    exit: { opacity: 0, x: -direction * shift },
    transition: { duration: reduceMotion ? 0 : VIEW_MOTION.base, ease: VIEW_MOTION.ease },
  };

  let content: React.ReactNode;
  if (tab === "result") {
    content = (
      <div className="slim-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-5 pb-8 pt-4">
        <SectionBoundary label={t("sections.result")}>
          <RunResult
            run={run}
            view={view}
            rows={rows}
            now={now}
            onOpenStep={onOpenStep}
            onShowSteps={() => onTab("steps")}
            onResume={onResume}
          />
        </SectionBoundary>
      </div>
    );
  } else if (stepOpen && selectedRow) {
    content = (
      <StepDetail
        row={selectedRow}
        rows={rows}
        onBack={onCloseStep}
        onOpenStep={onOpenStep}
        onResume={onResume}
        test={test}
        pinnable={pinnable ? pinnable(selectedRow.kind) : false}
        runEnded={TERMINAL_RUN_STATUSES.has(run.status)}
      />
    );
  } else {
    content = (
      <SectionBoundary label={t("sections.timeline")}>
        <ExecutionTimeline
          rows={[...rows]}
          selectedId={null}
          onSelect={onOpenStep}
          following={following}
          onFollow={onFollow}
          isLive={isLive}
          showTitle={false}
        />
      </SectionBoundary>
    );
  }

  const stepShown = tab === "steps" && stepOpen && Boolean(selectedRow);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {stepShown ? null : (
      <UnderlineTabs
        tabs={TABS.map((entry) => ({
          ...entry,
          label: t(entry.label),
          count: entry.id === "steps" && rows.length ? rows.length : null,
        }))}
        value={tab}
        onChange={onTab}
        label={t("runPanel.label")}
        panelId={`${tabsId}-panel`}
        tabIdFor={(id) => `${tabsId}-${id}`}
        className="flex-shrink-0 px-5"
      />
      )}

      <div
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-${tab}`}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={viewKey} className="flex min-h-0 flex-1 flex-col" {...slide}>
            {content}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
