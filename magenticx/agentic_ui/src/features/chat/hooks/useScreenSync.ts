/**
 * Keeps this screen level with the user's other ones (another tab, the phone).
 *
 * One rule: when the server says a run began, or this screen is back after not
 * listening, read again what may be missing. The conversation channel announces
 * runs live; coming back to the tab, or the channel opening again, covers the
 * time in between.
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import { getConversationDetail, getSidebarConversations } from "@/shared/lib/api";
import { CONV_INITIAL_PAGE_SIZE } from "@/shared/lib/consts";
import type { ConversationDetail, ConversationSummary } from "@/shared/lib/types";
import { sortByUpdatedAtDesc } from "@/shared/lib/utils";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Coming back reads at most this often: a return fires both `visibilitychange`
 * and `focus`, and a flapping channel opens in bursts.
 */
const MIN_INTERVAL_MS = 3_000;

/**
 * The open conversation with what the server has and this screen lacks.
 *
 * Nothing on screen is lost: a row only this screen holds (an optimistic
 * message) stays, after the stored ones, and so does a row that is newer here,
 * since an answer can finish while the read is on its way. The same object comes
 * back when there is nothing new, so a quiet read renders nothing. A run is
 * taken over, and then followed by `useInferenceRuns`, only when its answer is
 * new to this screen: one it already has it follows, or saw end.
 */
export function mergeStoredConversation(
  open: ConversationDetail,
  stored: ConversationDetail,
): ConversationDetail {
  const held = new Map(open.messages.map((message) => [message.id, message]));
  const storedIds = new Set(stored.messages.map((message) => message.id));
  const messages = [
    ...stored.messages.map((message) => {
      const mine = held.get(message.id);
      return mine && mine.updated_at.getTime() >= message.updated_at.getTime() ? mine : message;
    }),
    ...open.messages.filter((message) => !storedIds.has(message.id)),
  ];
  const unchanged =
    stored.title === open.title &&
    messages.length === open.messages.length &&
    messages.every((message, i) => message === open.messages[i]);
  if (unchanged) return open;
  const newRunId = stored.activeRunId && !held.has(stored.activeRunId) ? stored.activeRunId : null;
  return {
    ...open,
    title: stored.title,
    messages,
    ...(newRunId ? { activeRunId: newRunId, isStreaming: true } : {}),
  };
}

/**
 * The sidebar's rows after its first page was read again: new and renamed chats
 * come in, and a chat gone from the server leaves. Gone means: the sidebar had it
 * when the read began (`before`) and the page, which reaches that far back, does
 * not. Whether a row's answer is streaming stays as this screen knows it. A nested
 * row (`nestedParentId`) comes and goes with its parent.
 */
export function mergeSidebarPage(
  rows: ConversationSummary[],
  page: ConversationSummary[],
  before: ReadonlySet<string>,
  pageSize: number,
): ConversationSummary[] {
  const held = new Map(rows.map((row) => [row.id, row]));
  const fresh = new Set(page.map((row) => row.id));
  const recent = page.filter((row) => !row.isPinned && !row.nestedParentId);
  const reach = recent.length < pageSize ? 0 : Math.min(...recent.map((row) => Date.parse(row.updated_at)));
  const stays = (row: ConversationSummary): boolean => {
    if (fresh.has(row.id)) return false;
    if (!before.has(row.id)) return true;
    if (row.nestedParentId) {
      const parent = held.get(row.nestedParentId);
      return parent !== undefined && stays(parent);
    }
    return !row.isPinned && Date.parse(row.updated_at) < reach;
  };
  return sortByUpdatedAtDesc([
    ...page.map((row) => ({
      ...row,
      activeRunId: held.get(row.id)?.activeRunId ?? null,
      isStreaming: held.get(row.id)?.isStreaming ?? false,
      isWaiting: held.get(row.id)?.isWaiting ?? false,
    })),
    ...rows.filter(stays),
  ]);
}

/**
 * The sidebar's rows after the agent started a conversation or renamed, pinned
 * or archived some. An archived one leaves with those nested under it. One the
 * sidebar does not have comes in only where it has a place: pinned, or under a
 * parent that is here. Any other is on a page not loaded yet, or came back from
 * the archive, which the sidebar's own read brings (`rereadSidebar`).
 */
export function mergeChangedConversations(
  rows: ConversationSummary[],
  changed: ConversationSummary[],
): ConversationSummary[] {
  const archived = new Set(changed.filter((row) => row.isArchived).map((row) => row.id));
  const kept = rows.filter((row) => !archived.has(row.id) && !archived.has(row.nestedParentId ?? ""));
  const news = new Map(changed.filter((row) => !row.isArchived).map((row) => [row.id, row]));
  const here = new Set(kept.map((row) => row.id));
  return sortByUpdatedAtDesc([
    ...kept.map((row) => {
      const next = news.get(row.id);
      if (!next) return row;
      // Whether its answer is on its way stays as this screen knows it.
      const { activeRunId, isStreaming, isWaiting, hasActiveTasks } = row;
      return { ...next, activeRunId, isStreaming, isWaiting, hasActiveTasks };
    }),
    ...[...news.values()].filter(
      (row) => !here.has(row.id) && (row.isPinned || (row.nestedParentId && here.has(row.nestedParentId))),
    ),
  ]);
}

/** Read the sidebar's first page again and take in what changed. A failure leaves it as it is. */
export async function rereadSidebar(
  userId: string,
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>,
): Promise<void> {
  const before = new Set(useWorkspaceStore.getState().conversations.map((row) => row.id));
  try {
    const page = await getSidebarConversations(userId, CONV_INITIAL_PAGE_SIZE);
    // The account may have been switched meanwhile.
    if (useWorkspaceStore.getState().userId !== userId) return;
    setConversations((rows) => mergeSidebarPage(rows, page, before, CONV_INITIAL_PAGE_SIZE));
  } catch (error) {
    if (import.meta.env.DEV) console.warn("Failed to re-read the sidebar:", error);
  }
}

type UseScreenSyncOptions = {
  userId: string | null;
  /** The open stored conversation; null for a new chat or a shared view. */
  conversationId: string | null;
  setCurrentConversation: Dispatch<SetStateAction<ConversationDetail | null>>;
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>;
};

/**
 * Reads the open conversation and the sidebar again when the tab comes back into
 * view. Returns the conversation's own read: with `force` always, else at most
 * once per `MIN_INTERVAL_MS`.
 */
export function useScreenSync({
  userId,
  conversationId,
  setCurrentConversation,
  setConversations,
}: UseScreenSyncOptions): (force: boolean) => void {
  const lastReadRef = useRef(0);
  const lastReturnRef = useRef(0);

  // Opening a conversation has just read it.
  useEffect(() => {
    lastReadRef.current = Date.now();
  }, [conversationId]);

  const readConversation = useCallback(
    (force: boolean) => {
      if (!userId || !conversationId) return;
      if (!force && Date.now() - lastReadRef.current < MIN_INTERVAL_MS) return;
      lastReadRef.current = Date.now();
      getConversationDetail(userId, conversationId)
        .then((stored) =>
          setCurrentConversation((open) =>
            open?.id === stored.id ? mergeStoredConversation(open, stored) : open,
          ),
        )
        .catch((error: unknown) => {
          // What is on screen stays; the next return tries again.
          if (import.meta.env.DEV) console.warn("Failed to re-read the conversation:", error);
        });
    },
    [conversationId, setCurrentConversation, userId],
  );

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastReturnRef.current < MIN_INTERVAL_MS) return;
      lastReturnRef.current = Date.now();
      if (userId) void rereadSidebar(userId, setConversations);
      readConversation(false);
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [readConversation, setConversations, userId]);

  return readConversation;
}
