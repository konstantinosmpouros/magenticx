/**
 * Conversation CRUD — list (active/pinned/archived), detail, fork, and the
 * lifecycle mutations (delete, archive, unarchive, pin, unpin, save, report, rename, retitle).
 */
import type {
  ArchivedMonths,
  CompactionOutcome,
  ConversationDetail,
  ConversationReportPayload,
  ConversationSummary,
  MessageOut,
  MonthPage,
} from "../types";
import { requestJson, requestVoid } from "../http";
import {
  ArchivedMonthsSchema,
  CompactConversationResponseSchema,
  RecapSchema,
  SideAnswerSchema,
  WireObjectSchema,
  WirePageItemsSchema,
} from "../schemas";
import {
  transformConversationDetail,
  transformConversationSummary,
  transformMessage,
} from "../consts";
import { CONVERSATIONS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

// Fetch conversations for a user. The bridge returns either a bare array or a
// Page shape ({ items, total, page, size }); both are accepted.
export async function getConversations(
  userId: string,
  page: number = 1,
  size: number = 10,
): Promise<ConversationSummary[]> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}?page=${page}&size=${size}`, {
    schema: WirePageItemsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchConversations"),
  });
  return data.map(transformConversationSummary);
}

// The pagination ceiling. The bridge caps pins at or below it, so one request
// at this size always returns every pinned conversation.
const PINNED_PAGE_SIZE = 100;

// Fetch every pinned conversation for a user, newest pin first.
async function getPinnedConversations(userId: string): Promise<ConversationSummary[]> {
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/pinned?page=1&size=${PINNED_PAGE_SIZE}`,
    {
      schema: WirePageItemsSchema,
      fallbackMessage: i18n.t("common:errors.api.failedFetchPinnedConversations"),
    },
  );
  return data.map(transformConversationSummary);
}

// The sidebar's first load: every pin plus the first page of Chats, fetched in
// parallel. The two lists are disjoint server-side, so they simply concatenate;
// later pages come from getConversations and never contain a pinned row.
export async function getSidebarConversations(
  userId: string,
  size: number,
): Promise<ConversationSummary[]> {
  const [pinned, recent] = await Promise.all([
    getPinnedConversations(userId),
    getConversations(userId, 1, size),
  ]);
  return [...pinned, ...recent];
}

/** How many archived chats each month holds; `query` narrows them by title. */
export async function getArchivedMonths(userId: string, query: string): Promise<ArchivedMonths> {
  return requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/archived/months${query ? `?q=${encodeURIComponent(query)}` : ""}`, {
    schema: ArchivedMonthsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchArchivedConversations"),
  });
}

/** A page of the chats archived in one month, newest first. */
export async function getArchivedConversations(
  userId: string,
  { month, query, page, size }: MonthPage,
): Promise<ConversationSummary[]> {
  const params = new URLSearchParams({ month, page: String(page), size: String(size) });
  if (query) params.set("q", query);
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/archived?${params}`,
    {
      schema: WirePageItemsSchema,
      fallbackMessage: i18n.t("common:errors.api.failedFetchArchivedConversations"),
    },
  );
  return data.map(transformConversationSummary);
}

// Fetch conversation details with full message history
export async function getConversationDetail(
  userId: string,
  conversationId: string,
): Promise<ConversationDetail> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}`, {
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchConversationDetails"),
  });
  return transformConversationDetail(data);
}

// Delete a conversation
export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await requestVoid(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}`, {
    method: "DELETE",
    csrf: true,
    fallbackMessage: i18n.t("common:errors.api.failedDeleteConversation"),
  });
}

// Archive a conversation and return the updated summary
export async function archiveConversation(
  userId: string,
  conversationId: string,
): Promise<ConversationSummary> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/archive`, {
    method: "PATCH",
    csrf: true,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedArchiveConversation"),
  });
  return transformConversationSummary(data);
}

// Unarchive a conversation and return the updated summary
export async function unarchiveConversation(
  userId: string,
  conversationId: string,
): Promise<ConversationSummary> {
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/unarchive`,
    {
      method: "PATCH",
      csrf: true,
      schema: WireObjectSchema,
      fallbackMessage: i18n.t("common:errors.api.failedUnarchiveConversation"),
    },
  );
  return transformConversationSummary(data);
}

// Pin or unpin a conversation and return the updated summary. Pinning fails
// with 409 past the pin cap, or for a private or archived conversation.
export async function setConversationPinned(
  userId: string,
  conversationId: string,
  pinned: boolean,
): Promise<ConversationSummary> {
  const action = pinned ? "pin" : "unpin";
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/${action}`,
    {
      method: "PATCH",
      csrf: true,
      schema: WireObjectSchema,
      fallbackMessage: pinned ? i18n.t("common:errors.api.failedPinConversation") : i18n.t("common:errors.api.failedUnpinConversation"),
    },
  );
  return transformConversationSummary(data);
}

// Save a private conversation as a normal one ("Save chat") and return the
// updated summary. One-way; 409 when it is already saved.
export async function saveConversation(
  userId: string,
  conversationId: string,
): Promise<ConversationSummary> {
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/visibility`,
    {
      method: "PATCH",
      csrf: true,
      body: { isPrivate: false },
      schema: WireObjectSchema,
      fallbackMessage: i18n.t("common:errors.api.failedSaveConversation"),
    },
  );
  return transformConversationSummary(data);
}

// Report a conversation with an optional specific message target
export async function reportConversation(
  userId: string,
  conversationId: string,
  payload: ConversationReportPayload,
): Promise<ConversationSummary> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/report`, {
    method: "POST",
    csrf: true,
    body: payload,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedReportConversation"),
  });
  return transformConversationSummary(data);
}

// Rename a conversation and return the updated summary
export async function renameConversation(
  userId: string,
  conversationId: string,
  title: string,
): Promise<ConversationSummary> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/title`, {
    method: "PATCH",
    csrf: true,
    body: { title },
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedRenameConversation"),
  });
  return transformConversationSummary(data);
}

// `/rename` with no text: the bridge writes a new title for the branch ending at
// `leafMessageId` (the tip of the branch on screen) with the conversation
// agent's own main model, saves it like a rename and returns the summary. A
// provider that is off is a 409 `provider_inactive` (see providerBlockFrom).
export async function generateConversationTitle(
  userId: string,
  conversationId: string,
  leafMessageId: string,
): Promise<ConversationSummary> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/title/generate`, {
    method: "POST",
    csrf: true,
    body: { leafMessageId },
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedRetitleConversation"),
  });
  return transformConversationSummary(data);
}

// `/btw`: a quick question answered from the branch ending at `leafMessageId`,
// also while that message is still being written. The answer is stored nowhere.
export async function askSideQuestion(
  userId: string,
  conversationId: string,
  ask: { leafMessageId: string; question: string },
  signal?: AbortSignal,
): Promise<string> {
  const { answer } = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/side-question`, {
    method: "POST",
    csrf: true,
    body: ask,
    schema: SideAnswerSchema,
    fallbackMessage: i18n.t("common:errors.api.failedSideQuestion"),
    signal,
  });
  return answer;
}

// Where an old conversation was left, up to `leafMessageId`; null when it gets no recap.
export async function fetchRecap(
  userId: string,
  conversationId: string,
  leafMessageId: string,
  signal: AbortSignal,
): Promise<string | null> {
  const { recap } = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/recap`, {
    method: "POST",
    csrf: true,
    body: { leafMessageId },
    signal,
    schema: RecapSchema,
  });
  return recap;
}

// The recap after `messageId` was closed: it is not shown again.
export async function closeRecap(userId: string, conversationId: string, messageId: string): Promise<void> {
  await requestVoid(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/recap/${messageId}`, {
    method: "DELETE",
    csrf: true,
  });
}

// Fork the current branch ending at the selected AI message.
export async function forkConversation(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<ConversationSummary> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/fork`, {
    method: "POST",
    csrf: true,
    body: { messageId },
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedForkConversation"),
  });
  return transformConversationSummary(data);
}

// Compact the conversation's context now, after the given answer (plan 34).
// The summary call can take a while; the bridge bounds it below the proxy's
// timeout, so this always resolves with the bridge's own answer.
export async function compactConversation(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<CompactionOutcome> {
  const data = await requestJson(`${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/compact`, {
    method: "POST",
    csrf: true,
    body: { messageId },
    schema: CompactConversationResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedCompactConversation"),
  });
  return data.status === "compacted" && data.message
    ? { status: "compacted", message: transformMessage(data.message) }
    : { status: "nothing_to_compact", message: null };
}

// Take back the compaction recorded on the given answer, while nothing was sent after it.
export async function undoCompaction(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<MessageOut> {
  const data = await requestJson(
    `${CONVERSATIONS_BASE_PATH}/${userId}/${conversationId}/compact/undo`,
    {
      method: "POST",
      csrf: true,
      body: { messageId },
      schema: WireObjectSchema,
      fallbackMessage: i18n.t("common:errors.api.failedUndoCompaction"),
    },
  );
  return transformMessage(data);
}
