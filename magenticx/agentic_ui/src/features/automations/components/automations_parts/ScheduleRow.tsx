/**
 * One schedule on the Automations page (its Schedules tab), in the shared row
 * anatomy (plan 50 R1): the agent's icon, the schedule's name over "agent ·
 * cadence · next run", its one chip on the right (Active / Paused, or Running
 * / Failed / Finished), and a ⋯ menu (Open latest result, Pause / Resume,
 * Edit, Delete). A click on the row opens its Edit panel. No run strip: the
 * schedules API keeps only a schedule's last run.
 */
import * as React from "react";
import { ArrowUpRight, CalendarClock, Pause, Pencil, Play, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  Agent,
  AutomationRowAction,
  ScheduleAutomationItem,
  ScheduledTask,
} from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowBody,
  RowIconTile,
  RowMenu,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { RowStatusChip } from "@/features/automations/components/automations_parts/RowStatusChip";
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
  const { t } = useTranslation(["automations", "common"]);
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
            label: t("actions.openLatestResult"),
            icon: ArrowUpRight,
            onSelect: () => onOpenResult(resultConversationId, task.agentId),
          },
        ]
      : []),
    ...(canToggle
      ? [
          {
            id: "toggle",
            label: t(isPaused ? "actions.resume" : "actions.pause"),
            icon: isPaused ? Play : Pause,
            disabled: busy,
            onSelect: () => void toggle(),
          },
        ]
      : []),
    { id: "edit", label: t("common:actions.edit"), icon: Pencil, onSelect: () => onEdit(task) },
    { id: "delete", label: t("common:actions.delete"), icon: Trash2, danger: true, disabled: busy, onSelect: () => onDelete(task) },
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
      <RowBody name={name} meta={scheduleRowMeta(task, now)} onOpen={() => onEdit(task)} />
      <RowStatusChip status={scheduleRowStatus(task)} compact />
      <RowMenu name={name} actions={actions} />
    </AutomationRowFrame>
  );
});
