/**
 * Settings → Notifications: what the phone app is told, and which phones are.
 */
import { requestJson, requestVoid } from "../http";
import { i18n } from "../i18n";
import { NotificationSettingsSchema } from "../schemas";
import type { NotificationChoices, NotificationSettings } from "../schemas";
import { NOTIFICATIONS_BASE_PATH } from "./paths";

export async function getNotificationSettings(userId: string): Promise<NotificationSettings> {
  return requestJson(`${NOTIFICATIONS_BASE_PATH}/${userId}`, {
    schema: NotificationSettingsSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotLoadNotifications"),
  });
}

/** The person is reading this chat: their phone need not tell them of it. */
export async function markConversationSeen(userId: string, conversationId: string): Promise<void> {
  await requestVoid(`${NOTIFICATIONS_BASE_PATH}/${userId}/seen`, {
    method: "POST",
    csrf: true,
    body: { conversation_id: conversationId },
  });
}

/** The same for a workflow whose page the person has in front, whichever of its runs it shows. */
export async function markWorkflowSeen(userId: string, workflowId: string): Promise<void> {
  await requestVoid(`${NOTIFICATIONS_BASE_PATH}/${userId}/seen`, {
    method: "POST",
    csrf: true,
    body: { workflow_id: workflowId },
  });
}

/** Change what every phone is told: only what is given; returns what was stored. */
export async function saveNotificationSettings(
  userId: string,
  changes: Partial<NotificationChoices>,
): Promise<NotificationSettings> {
  return requestJson(`${NOTIFICATIONS_BASE_PATH}/${userId}`, {
    method: "PUT",
    csrf: true,
    body: changes,
    schema: NotificationSettingsSchema,
    errorMessages: { 429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry") },
    fallbackMessage: i18n.t("common:errors.api.couldNotSaveNotifications"),
  });
}
