/**
 * The user's own groups in the sidebar, and which conversations and workflows
 * are in them. Each is in one group at most.
 */
import { requestJson, requestVoid } from "../http";
import {
  ConversationGroupSchema,
  ConversationGroupsSchema,
  WireObjectSchema,
  WirePageItemsSchema,
} from "../schemas";
import { transformConversationSummary, transformSidebarRows } from "../consts";
import type { ConversationGroup, ConversationSummary } from "../types";
import { CONVERSATION_GROUPS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

const saveFailed = () => i18n.t("common:errors.api.failedUpdateGroups");

/** The groups from top to bottom. */
export async function getConversationGroups(userId: string): Promise<ConversationGroup[]> {
  return requestJson(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}`, {
    schema: ConversationGroupsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchGroups"),
  });
}

/** The bridge's ceiling for a page. */
const GROUPED_PAGE_SIZE = 100;

/**
 * Every conversation that is in a group, whatever its age, each followed by
 * those nested under it. Read whole, so a group never lacks its old ones.
 */
export async function getGroupedConversations(userId: string): Promise<ConversationSummary[]> {
  const rows: Record<string, unknown>[] = [];
  for (let page = 1; ; page += 1) {
    const items = await requestJson(
      `${CONVERSATION_GROUPS_BASE_PATH}/${userId}/conversations?page=${page}&size=${GROUPED_PAGE_SIZE}`,
      { schema: WirePageItemsSchema, fallbackMessage: i18n.t("common:errors.api.failedFetchGroups") },
    );
    rows.push(...items);
    if (items.length < GROUPED_PAGE_SIZE) return transformSidebarRows(rows);
  }
}

/** Make an empty group, at the top. 409 when there are as many as allowed. */
export async function createConversationGroup(userId: string, name: string): Promise<ConversationGroup> {
  return requestJson(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}`, {
    method: "POST",
    csrf: true,
    body: { name },
    schema: ConversationGroupSchema,
    fallbackMessage: saveFailed(),
  });
}

/** Rename a group; answers with all of them. */
export async function renameConversationGroup(
  userId: string,
  groupId: string,
  name: string,
): Promise<ConversationGroup[]> {
  return requestJson(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}/${groupId}`, {
    method: "PATCH",
    csrf: true,
    body: { name },
    schema: ConversationGroupsSchema,
    fallbackMessage: saveFailed(),
  });
}

/** Delete a group. What is in it goes back to Recent, or its conversations are deleted with it. */
export async function deleteConversationGroup(
  userId: string,
  groupId: string,
  withConversations: boolean,
): Promise<void> {
  await requestVoid(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}/${groupId}?withConversations=${withConversations}`, {
    method: "DELETE",
    csrf: true,
    fallbackMessage: saveFailed(),
  });
}

/** Put the groups in this order; answers with all of them. */
export async function orderConversationGroups(userId: string, groupIds: string[]): Promise<ConversationGroup[]> {
  return requestJson(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}/order`, {
    method: "PUT",
    csrf: true,
    body: { groupIds },
    schema: ConversationGroupsSchema,
    fallbackMessage: saveFailed(),
  });
}

/** Put a conversation in a group, or (`null`) back in Recent. */
export async function setConversationGroup(
  userId: string,
  conversationId: string,
  groupId: string | null,
): Promise<ConversationSummary> {
  const data = await requestJson(
    `${CONVERSATION_GROUPS_BASE_PATH}/${userId}/conversations/${conversationId}`,
    { method: "PUT", csrf: true, body: { groupId }, schema: WireObjectSchema, fallbackMessage: saveFailed() },
  );
  return transformConversationSummary(data);
}

/** Put a workflow in a group, or (`null`) back in Recent. */
export async function setWorkflowGroup(
  userId: string,
  workflowId: string,
  groupId: string | null,
): Promise<void> {
  await requestVoid(`${CONVERSATION_GROUPS_BASE_PATH}/${userId}/workflows/${workflowId}`, {
    method: "PUT",
    csrf: true,
    body: { groupId },
    fallbackMessage: saveFailed(),
  });
}
