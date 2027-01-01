/**
 * Scheduled tasks API — the user's one-off, recurring, and cron-driven jobs.
 */
import type {
  ScheduledTask,
  ScheduledTaskCreatePayload,
  ScheduledTaskRun,
  ScheduledTaskRunPage,
  ScheduledTaskUpdatePayload,
} from "../types";
import { requestJson, requestVoid } from "../http";
import {
  ScheduledTaskRunPageSchema,
  ScheduledTaskRunSchema,
  WireObjectArraySchema,
  WireObjectSchema,
} from "../schemas";
import { transformScheduledTask } from "../consts";
import { SCHEDULED_TASKS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

export async function listScheduledTasks(userId: string): Promise<ScheduledTask[]> {
  const data = await requestJson(`${SCHEDULED_TASKS_BASE_PATH}/${userId}`, {
    schema: WireObjectArraySchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchScheduledTasks"),
  });
  return data.map(transformScheduledTask);
}

export async function createScheduledTask(
  userId: string,
  payload: ScheduledTaskCreatePayload,
): Promise<ScheduledTask> {
  const body: Record<string, unknown> = {
    agentId: payload.agentId,
    prompt: payload.prompt,
    targetMode: payload.targetMode,
    approvalMode: payload.approvalMode,
    notify: payload.notify,
    scheduleKind: payload.scheduleKind,
  };
  if (payload.title) body.title = payload.title;
  if (payload.runAt) body.runAt = payload.runAt;
  if (typeof payload.intervalSeconds === "number") body.intervalSeconds = payload.intervalSeconds;
  if (payload.cronExpr) body.cronExpr = payload.cronExpr;
  if (payload.timezone) body.timezone = payload.timezone;
  if (typeof payload.maxRuns === "number") body.maxRuns = payload.maxRuns;
  if (payload.expiresAt) body.expiresAt = payload.expiresAt;

  const data = await requestJson(`${SCHEDULED_TASKS_BASE_PATH}/${userId}`, {
    method: "POST",
    csrf: true,
    body,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedCreateScheduledTask"),
  });
  return transformScheduledTask(data);
}

export async function updateScheduledTask(
  userId: string,
  taskId: string,
  payload: ScheduledTaskUpdatePayload,
): Promise<ScheduledTask> {
  const body: Record<string, unknown> = {};
  if (typeof payload.title === "string") body.title = payload.title;
  if (typeof payload.prompt === "string") body.prompt = payload.prompt;
  if (payload.status) body.status = payload.status;
  if (payload.agentId) body.agentId = payload.agentId;
  if (payload.targetMode) body.targetMode = payload.targetMode;
  if (payload.approvalMode) body.approvalMode = payload.approvalMode;
  if (typeof payload.notify === "boolean") body.notify = payload.notify;
  if (typeof payload.maxRuns === "number") body.maxRuns = payload.maxRuns;
  if (payload.expiresAt) body.expiresAt = payload.expiresAt;
  if (payload.clearEnd) body.clearEnd = true;
  if (payload.scheduleKind) body.scheduleKind = payload.scheduleKind;
  if (payload.runAt) body.runAt = payload.runAt;
  if (typeof payload.intervalSeconds === "number") body.intervalSeconds = payload.intervalSeconds;
  if (payload.cronExpr) body.cronExpr = payload.cronExpr;
  if (payload.timezone) body.timezone = payload.timezone;

  const data = await requestJson(`${SCHEDULED_TASKS_BASE_PATH}/${userId}/${taskId}`, {
    method: "PATCH",
    csrf: true,
    body,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateScheduledTask"),
  });
  return transformScheduledTask(data);
}

/** Run it now, by hand: its own times do not change. A 409 while its previous run goes. */
export async function runScheduledTask(userId: string, taskId: string): Promise<ScheduledTaskRun> {
  return requestJson(`${SCHEDULED_TASKS_BASE_PATH}/${userId}/${taskId}/run`, {
    method: "POST",
    csrf: true,
    schema: ScheduledTaskRunSchema,
    fallbackMessage: i18n.t("common:errors.api.failedRunScheduledTask"),
  });
}

/** A page of its runs, newest first. */
export async function listScheduledTaskRuns(
  userId: string,
  taskId: string,
  { page, size }: { page: number; size: number },
): Promise<ScheduledTaskRunPage> {
  return requestJson(`${SCHEDULED_TASKS_BASE_PATH}/${userId}/${taskId}/runs?page=${page}&size=${size}`, {
    schema: ScheduledTaskRunPageSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchScheduledTaskRuns"),
  });
}

/** `withConversations` deletes the chats it made too, for good; without it they become ordinary ones. */
export async function deleteScheduledTask(userId: string, taskId: string, withConversations = false): Promise<void> {
  await requestVoid(
    `${SCHEDULED_TASKS_BASE_PATH}/${userId}/${taskId}${withConversations ? "?with_conversations=true" : ""}`,
    {
      method: "DELETE",
      csrf: true,
      fallbackMessage: i18n.t("common:errors.api.failedDeleteScheduledTask"),
    },
  );
}
