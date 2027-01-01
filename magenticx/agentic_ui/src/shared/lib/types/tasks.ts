import type { z } from "zod";

import type { ScheduledTaskRunPageSchema, ScheduledTaskRunSchema } from "../schemas";
import type { ApprovalMode, ConversationSummary } from "./conversations";
// ------------------------------------------------------
// Scheduled Tasks — recurring/one-off agent jobs that fire headlessly.
// ------------------------------------------------------
import type { InferenceRunStatus } from "./inference";

export type ScheduleKind = "one_off" | "interval" | "cron";
export type TaskTargetMode = "fresh" | "bound";
type ScheduledTaskStatus = "active" | "paused" | "completed" | "failed";

export type ScheduledTask = {
  id: string;
  agentId?: string | null;
  agentName?: string | null;
  agentSlug?: string | null;
  conversationId?: string | null;
  title?: string | null;
  prompt: string;
  targetMode: TaskTargetMode | string;
  /** Which tool calls ask first on every fire (plan 39); nobody is there to answer. */
  approvalMode: ApprovalMode;
  /** Tell the phone when a run of it ends or waits. */
  notify: boolean;
  scheduleKind: ScheduleKind | string;
  scheduleSpec: Record<string, any>;
  timezone?: string | null;
  status: ScheduledTaskStatus | string;
  nextRunAt?: Date | null;
  lastRunAt?: Date | null;
  lastRunStatus?: string | null;
  lastRunMessageId?: string | null;
  lastError?: string | null;
  runCount: number;
  maxRuns?: number | null;
  expiresAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** How its newest run stands, read from that run's answer. */
  liveStatus?: InferenceRunStatus | string | null;
  /** The conversation of the newest run that has one: what the schedule opens. */
  lastRunConversationId?: string | null;
  /** That conversation has news the person has not seen. */
  isUnread: boolean;
  /** Its run waits for an approval. */
  isWaiting: boolean;
  /** When it was last used: its place in Recent. */
  usedAt: Date;
  /** The conversations nested (`/btw`) under any of its own, oldest first. */
  nested: ConversationSummary[];
};

/** One time a schedule ran, by itself or by hand. */
export type ScheduledTaskRun = z.infer<typeof ScheduledTaskRunSchema>;
export type ScheduledTaskRunStatus = ScheduledTaskRun["status"];
export type ScheduledTaskRunPage = z.infer<typeof ScheduledTaskRunPageSchema>;

export type ScheduledTaskCreatePayload = {
  agentId: string;
  prompt: string;
  title?: string;
  targetMode: TaskTargetMode;
  approvalMode: ApprovalMode;
  notify: boolean;
  scheduleKind: ScheduleKind;
  runAt?: string; // ISO-8601 UTC (one_off)
  intervalSeconds?: number; // interval
  cronExpr?: string; // cron
  timezone?: string; // IANA tz (cron)
  maxRuns?: number;
  expiresAt?: string; // ISO-8601 UTC
};

/** What the schedule form gives; `clearEnd` only when one is edited. */
export type ScheduleFormPayload = ScheduledTaskCreatePayload & Pick<ScheduledTaskUpdatePayload, "clearEnd">;

export type ScheduledTaskUpdatePayload = {
  title?: string;
  prompt?: string;
  status?: "active" | "paused";
  agentId?: string;
  targetMode?: TaskTargetMode;
  approvalMode?: ApprovalMode;
  notify?: boolean;
  /** Take its end away. */
  clearEnd?: boolean;
  maxRuns?: number;
  expiresAt?: string; // ISO-8601 UTC
  scheduleKind?: ScheduleKind;
  runAt?: string; // ISO-8601 UTC (one_off)
  intervalSeconds?: number; // interval
  cronExpr?: string; // cron
  timezone?: string; // IANA tz (cron)
};
