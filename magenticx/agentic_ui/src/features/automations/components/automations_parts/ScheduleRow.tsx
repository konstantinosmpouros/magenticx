/**
 * One schedule on the Automations page (its Schedules tab), in the shared row
 * anatomy: the agent's icon, the schedule's name with its one chip (Active /
 * Paused, or Running / Failed / Finished), "agent · cadence · next run",
 * Pause / Resume, and a ⋯ menu (Open latest result, Edit, Delete). A click on
 * the row opens its Edit panel.
 */
import * as React from "react";
import { ArrowUpRight, CalendarClock, Pause, Pencil, Play, Trash2 } from "lucide-react";

import type {
  Agent,
  AutomationRowAction,
  ScheduleAutomationItem,
  ScheduledTask,
} from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowActionButton,
  RowBody,
  RowIconTile,
  RowMenu,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { scheduleName, scheduleRowMeta, scheduleRowStatus } from "@/features/automations/lib/rows";

export type ScheduleRowProps = {
  item: ScheduleAutomationItem;
  agents: Agent[];
  now: Date;
  index: number;
  reduceMotion: boolean;
  onToggle: (task: ScheduledTask) => Promise<void>;
  onEdit: (task: ScheduledTask) => void;
  onDelete: (task: ScheduledTask) => void;
  onOpenResult: (conversationId: string, agentId?: string | null) => void;
  /** Just created: the row scrolls itself into view and pulses once. */
  highlighted?: boolean;
};

export const ScheduleRow = React.forwardRef<HTMLLIElement, ScheduleRowProps>(function ScheduleRow(
  { item, agents, now, index, reduceMotion, onToggle, onEdit, onDelete, onOpenResult, highlighted },
  ref,
) {
  const { task } = item;
  const [busy, setBusy] = React.useState(false);
  const isPaused = task.status === "paused";
  const canToggle = task.status === "active" || task.status === "paused" || task.status === "failed";
  const name = scheduleName(task);
  const AgentIcon = agents.find((agent) => agent.id === task.agentId)?.icon ?? CalendarClock;
  const resultConversationId = task.lastRunConversationId;

  const toggle = async () => {
    setBusy(true);
    try {
      await onToggle(task);
    } finally {
      setBusy(false);
    }
  };

  const actions: AutomationRowAction[] = [
    ...(resultConversationId
      ? [
          {
            id: "result",
            label: "Open latest result",
            icon: ArrowUpRight,
            onSelect: () => onOpenResult(resultConversationId, task.agentId),
          },
        ]
      : []),
    { id: "edit", label: "Edit", icon: Pencil, onSelect: () => onEdit(task) },
    { id: "delete", label: "Delete", icon: Trash2, danger: true, disabled: busy, onSelect: () => onDelete(task) },
  ];

  return (
    <AutomationRowFrame
      ref={ref}
      kind={item.kind}
      index={index}
      reduceMotion={reduceMotion}
      highlighted={highlighted}
    >
      <RowIconTile icon={AgentIcon} />
      <RowBody
        name={name}
        status={scheduleRowStatus(task)}
        meta={scheduleRowMeta(task, now)}
        onOpen={() => onEdit(task)}
      />
      {canToggle ? (
        <RowActionButton
          label={isPaused ? "Resume" : "Pause"}
          icon={isPaused ? Play : Pause}
          busy={busy}
          onClick={() => void toggle()}
        />
      ) : null}
      <RowMenu name={name} actions={actions} />
    </AutomationRowFrame>
  );
});
