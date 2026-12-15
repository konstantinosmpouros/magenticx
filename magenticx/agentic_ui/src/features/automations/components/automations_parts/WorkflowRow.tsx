/**
 * One workflow on the Automations page (its Workflows tab), in the shared row
 * anatomy (plan 50 R1): the workflow icon, its name over its one-line
 * description and "schedule · next · last run · version"; on the right its
 * run strip (the last live runs, desktop), its newest live run's status chip
 * (Running / Waiting / Succeeded / Failed / Not run …; a click opens that
 * run), a quick Run (desktop; before the first Publish it runs a test of the
 * draft, plan 50 D2) and a ⋯ menu (Run, Open, Edit in builder, Pause / Resume
 * schedule, Delete — a sheet on a phone). A click on the row opens it. A
 * published workflow edited since shows "Unpublished changes" by its name.
 */
import * as React from "react";
import { ArrowUpRight, CalendarClock, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  AutomationRowAction,
  WorkflowAutomationItem,
  WorkflowRunTick,
} from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowBody,
  RowIconTile,
  RowMenu,
  RowQuickAction,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { RowStatusChip } from "@/features/automations/components/automations_parts/RowStatusChip";
import { RunStrip } from "@/features/automations/components/automations_parts/RunStrip";
import { UnpublishedMarker } from "@/features/automations/components/automations_parts/UnpublishedMarker";
import { automationKind } from "@/features/automations/lib/kinds";
import { workflowRowMeta, workflowRunStatus } from "@/features/automations/lib/rows";
import { hasUnpublishedChanges } from "@/features/workflows/lib/drafts";

export type WorkflowRowProps = {
  item: WorkflowAutomationItem;
  now: Date;
  index: number;
  reduceMotion: boolean;
  /** The last runs, oldest first (`useWorkflowRunStrips`); none = no strip. */
  runs?: readonly WorkflowRunTick[];
  onOpen: (workflowId: string) => void;
  /** Open one run of it (the chip opens its newest). Without it the chip is plain. */
  onOpenRun?: (workflowId: string, runId: string) => void;
  onEdit: (workflowId: string) => void;
  /** Resolves when the run started (or the view opened); the button spins until then. */
  onRunNow: (workflowId: string) => Promise<void>;
  onDelete: (workflowId: string) => void;
  /**
   * Pause (true) or resume (false) the workflow's schedule; resolves once the
   * server answered. Only offered while it has a schedule that isn't finished.
   */
  onSetSchedulePaused?: (workflowId: string, paused: boolean) => Promise<void>;
};

const NO_RUNS: readonly WorkflowRunTick[] = [];

export const WorkflowRow = React.forwardRef<HTMLLIElement, WorkflowRowProps>(function WorkflowRow(
  {
    item,
    now,
    index,
    reduceMotion,
    runs = NO_RUNS,
    onOpen,
    onOpenRun,
    onEdit,
    onRunNow,
    onDelete,
    onSetSchedulePaused,
  },
  ref,
) {
  const { t } = useTranslation(["automations", "common"]);
  const { workflow } = item;
  const [starting, setStarting] = React.useState(false);
  const schedule = workflow.schedule ?? null;
  const paused = schedule?.status === "paused";
  const canToggle = Boolean(onSetSchedulePaused && schedule && schedule.status !== "finished");
  const status = workflowRunStatus(workflow);
  const lastRun = workflow.lastRun ?? null;
  // Never published: Run runs a test of the draft (plan 50 D2).
  const live = workflow.liveVersionNo !== null;

  const runNow = async () => {
    setStarting(true);
    try {
      await onRunNow(workflow.id);
    } finally {
      setStarting(false);
    }
  };

  const actions: AutomationRowAction[] = [
    {
      id: "run",
      label: t(live ? "actions.run" : "actions.testRun"),
      icon: Play,
      disabled: starting,
      onSelect: () => void runNow(),
    },
    { id: "open", label: t("common:actions.open"), icon: ArrowUpRight, onSelect: () => onOpen(workflow.id) },
    { id: "edit", label: t("actions.editInBuilder"), icon: Pencil, onSelect: () => onEdit(workflow.id) },
    ...(canToggle && onSetSchedulePaused
      ? [
          {
            id: "schedule",
            label: t(paused ? "actions.resumeSchedule" : "actions.pauseSchedule"),
            icon: paused ? CalendarClock : Pause,
            onSelect: () => void onSetSchedulePaused(workflow.id, !paused),
          },
        ]
      : []),
    {
      id: "delete",
      label: t("common:actions.delete"),
      icon: Trash2,
      danger: true,
      disabled: starting,
      onSelect: () => onDelete(workflow.id),
    },
  ];

  return (
    <AutomationRowFrame ref={ref} kind={item.kind} index={index} reduceMotion={reduceMotion}>
      <RowIconTile icon={automationKind("workflow").icon} />
      <RowBody
        name={workflow.name}
        description={workflow.description}
        meta={workflowRowMeta(workflow, now)}
        metaTestId="workflow-meta-line"
        badge={
          hasUnpublishedChanges(workflow) ? <UnpublishedMarker liveVersionNo={workflow.liveVersionNo} /> : null
        }
        onOpen={() => onOpen(workflow.id)}
      />
      <RunStrip ticks={runs} className="mr-1 max-sm:hidden" />
      {status ? (
        lastRun && onOpenRun ? (
          <button
            type="button"
            onClick={() => onOpenRun(workflow.id, lastRun.id)}
            aria-label={t("actions.openLastRun", { status: status.label })}
            className="touch-hit relative z-10 flex-shrink-0 rounded-full focus-ring"
          >
            <RowStatusChip status={status} compact />
          </button>
        ) : (
          <RowStatusChip status={status} compact />
        )
      ) : null}
      <RowQuickAction
        label={t(live ? "actions.run" : "actions.testRun")}
        tooltip={t(live ? "actions.runNow" : "actions.notLiveTooltip")}
        icon={Play}
        busy={starting}
        onClick={() => void runNow()}
      />
      <RowMenu name={workflow.name} actions={actions} />
    </AutomationRowFrame>
  );
});
