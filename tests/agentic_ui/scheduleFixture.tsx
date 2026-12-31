import { vi } from "vitest";
import type { ComponentProps } from "react";

import AutomationsPage from "@/features/automations/components/AutomationsPage";
import { ScheduleDialogs } from "@/features/automations/components/ScheduleDialogs";
import { useScheduleActions } from "@/features/automations/hooks/useScheduleActions";
import type { ScheduleActions, ScheduledTask, ScheduledTaskRun } from "@/shared/lib/types";

/** A schedule that has not run yet: "Morning briefing", weekdays at 09:00. */
export const scheduleTask = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: "t1",
  agentId: "a1",
  agentName: "Research Analyst",
  title: "Morning briefing",
  prompt: "Brief me",
  targetMode: "fresh",
  notify: true,
  approvalMode: "ask_selected",
  scheduleKind: "cron",
  scheduleSpec: { cron_expr: "0 9 * * 1-5" },
  timezone: "UTC",
  status: "active",
  nextRunAt: new Date(Date.now() + 3600e3),
  lastRunAt: null,
  runCount: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
  isUnread: false,
  isWaiting: false,
  usedAt: new Date(),
  nested: [],
  ...over,
});

export const scheduleRun = (over: Partial<ScheduledTaskRun> = {}): ScheduledTaskRun => ({
  id: "r1",
  taskId: "t1",
  conversationId: "c1",
  messageId: "m1",
  byHand: false,
  startedAt: new Date(),
  status: "completed",
  error: null,
  ...over,
});

export const mockScheduleActions = () => ({
  runNow: vi.fn<ScheduleActions["runNow"]>(async () => {}),
  togglePaused: vi.fn<ScheduleActions["togglePaused"]>(async () => {}),
  edit: vi.fn<ScheduleActions["edit"]>(),
  askDelete: vi.fn<ScheduleActions["askDelete"]>(),
});

/** The Automations page with the schedule dialogs the shell mounts beside it. The API is the test's to mock. */
export function AutomationsPageInShell({
  onDelete,
  ...page
}: Omit<ComponentProps<typeof AutomationsPage>, "actions"> & {
  onDelete: Parameters<typeof useScheduleActions>[0]["remove"];
}) {
  const { actions, dialogs } = useScheduleActions({ userId: "u1", remove: onDelete });
  return (
    <>
      <AutomationsPage {...page} actions={actions} />
      <ScheduleDialogs agents={page.agents} {...dialogs} />
    </>
  );
}
