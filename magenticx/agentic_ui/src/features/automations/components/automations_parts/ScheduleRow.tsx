/**
 * One schedule on the Automations page (its Schedules tab), in the shared row
 * anatomy (plan 50 R1): the clock a schedule has in the sidebar, its name over "agent ·
 * cadence · next run", its one chip on the right (Active / Paused, or Running
 * / Failed / Finished), and a ⋯ menu (Open latest result, then the schedule's
 * menu, `scheduleMenu`). A click on the row opens its Edit panel. Its runs are
 * in the side panel of its chats.
 */
import * as React from "react";
import { ArrowUpRight, CalendarClock } from "lucide-react";
import { useTranslation } from "react-i18next";

import type {
  AutomationRowAction,
  ScheduleActions,
  ScheduleAutomationItem,
} from "@/shared/lib/types";
import {
  AutomationRowFrame,
  RowBody,
  RowIconTile,
  RowMenu,
} from "@/features/automations/components/automations_parts/AutomationRow";
import { RowStatusChip } from "@/features/automations/components/automations_parts/RowStatusChip";
import { scheduleName, scheduleRowMeta, scheduleRowStatus } from "@/features/automations/lib/rows";
import { scheduleMenu } from "@/features/automations/lib/scheduleMenu";

type ScheduleRowProps = {
  item: ScheduleAutomationItem;
  now: Date;
  index: number;
  reduceMotion: boolean;
  actions: ScheduleActions;
  onOpenResult: (conversationId: string, agentId?: string | null) => void;
  /** Just created: the row scrolls itself into view and pulses once. */
  highlighted?: boolean;
};

export const ScheduleRow = React.forwardRef<HTMLLIElement, ScheduleRowProps>(function ScheduleRow(
  { item, now, index, reduceMotion, actions, onOpenResult, highlighted },
  ref,
) {
  const { t } = useTranslation("automations");
  const { task } = item;
  const name = scheduleName(task);
  const resultConversationId = task.lastRunConversationId;

  const menu: AutomationRowAction[] = [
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
    ...scheduleMenu(task, actions),
  ];

  return (
    <AutomationRowFrame
      ref={ref}
      kind={item.kind}
      index={index}
      reduceMotion={reduceMotion}
      highlighted={highlighted}
    >
      <RowIconTile icon={CalendarClock} />
      <RowBody name={name} meta={scheduleRowMeta(task, now)} onOpen={() => actions.edit(task)} />
      <RowStatusChip status={scheduleRowStatus(task)} compact />
      <RowMenu name={name} actions={menu} />
    </AutomationRowFrame>
  );
});
