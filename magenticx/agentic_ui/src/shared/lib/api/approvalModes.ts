import { requestJson } from "../http";
import { AllowedToolsResponseSchema, ApprovalModeResponseSchema } from "../schemas";
import type { ApprovalMode } from "../types/conversations";
import { CONVERSATIONS_BASE_PATH, PREFERENCES_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

/** Switch a conversation's approval mode (plan 39). A running agent applies it
 *  from its next step; it also becomes your last mode. */
export async function setConversationApprovalMode(
  userId: string,
  conversationId: string,
  mode: ApprovalMode,
): Promise<ApprovalMode> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/approval-mode`, {
    method: "PUT",
    csrf: true,
    body: { mode },
    schema: ApprovalModeResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotSwitchApprovalMode"),
  });
  return data.mode;
}

/** Make a tool allowed for a conversation ask again; returns what is still allowed. */
export async function takeBackAllowedTool(userId: string, conversationId: string, key: string): Promise<string[]> {
  const query = new URLSearchParams({ key });
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/allowed-tools?${query}`, {
    method: "DELETE",
    csrf: true,
    schema: AllowedToolsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotTakeBackTool"),
  });
  return data.allowedTools;
}

/** The mode you last used: a new chat starts in it. */
export async function getLastApprovalMode(userId: string): Promise<ApprovalMode> {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}/approval-mode`, {
    schema: ApprovalModeResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotLoadApprovalMode"),
  });
  return data.mode;
}

/** Pick the mode before the chat exists (the new-chat composer). */
export async function setLastApprovalMode(userId: string, mode: ApprovalMode): Promise<ApprovalMode> {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}/approval-mode`, {
    method: "PUT",
    csrf: true,
    body: { mode },
    schema: ApprovalModeResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotSwitchApprovalMode"),
  });
  return data.mode;
}
