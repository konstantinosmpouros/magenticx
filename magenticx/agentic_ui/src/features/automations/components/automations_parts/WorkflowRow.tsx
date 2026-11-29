/**
 * One workflow on the Automations page (its Workflows tab), in the shared row
 * anatomy: the workflow icon, its name with its newest run's status, whatever
 * started it (Running / Succeeded / Failed / Not run …), its one-line
 * description, "schedule · next · last run · version", Run, and a ⋯ menu (Open, Edit in
 * builder, Pause / Resume schedule, Delete). A click on the row opens it.
 */
import * as React from "react";
import { ArrowUpRight, CalendarClock, Pause, Pencil, Play, Trash2 } from "lucide-react";

import type { AutomationRowAction, WorkflowAutomationItem } from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowActionButton,
  RowBody,
  RowIconTile,
  RowMenu,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { automationKind } from "@/features/automations/lib/kinds";
import { workflowRowMeta, workflowRunStatus } from "@/features/automations/lib/rows";

export type WorkflowRowProps = {
  item: WorkflowAutomationItem;
  now: Date;
  index: number;
  reduceMotion: boolean;
  onOpen: (workflowId: string) => void;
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

export const WorkflowRow = React.forwardRef<HTMLLIElement, WorkflowRowProps>(function WorkflowRow(
  { item, now, index, reduceMotion, onOpen, onEdit, onRunNow, onDelete, onSetSchedulePaused },
  ref,
) {
  const { workflow } = item;
  const [starting, setStarting] = React.useState(false);
  const schedule = workflow.schedule ?? null;
  const paused = schedule?.status === "paused";
  const canToggle = Boolean(onSetSchedulePaused && schedule && schedule.status !== "finished");

  const runNow = async () => {
    setStarting(true);
    try {
      await onRunNow(workflow.id);
    } finally {
      setStarting(false);
    }
  };

  const actions: AutomationRowAction[] = [
    { id: "open", label: "Open", icon: ArrowUpRight, onSelect: () => onOpen(workflow.id) },
    { id: "edit", label: "Edit in builder", icon: Pencil, onSelect: () => onEdit(workflow.id) },
    ...(canToggle && onSetSchedulePaused
      ? [
          {
            id: "schedule",
            label: paused ? "Resume schedule" : "Pause schedule",
            icon: paused ? CalendarClock : Pause,
            onSelect: () => void onSetSchedulePaused(workflow.id, !paused),
          },
        ]
      : []),
    {
      id: "delete",
      label: "Delete",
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
        status={workflowRunStatus(workflow)}
        description={workflow.description}
        meta={workflowRowMeta(workflow, now)}
        metaTestId="workflow-meta-line"
        onOpen={() => onOpen(workflow.id)}
      />
      <RowActionButton label="Run" icon={Play} busy={starting} onClick={() => void runNow()} />
      <RowMenu name={workflow.name} actions={actions} />
    </AutomationRowFrame>
  );
});
