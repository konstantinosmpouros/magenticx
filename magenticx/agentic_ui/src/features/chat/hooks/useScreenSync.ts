/**
 * Keeps this screen level with the user's other ones (another tab, the phone).
 *
 * One rule: when the server says a run began, or this screen is back after not
 * listening, read again what may be missing. The conversation channel announces
 * runs live; coming back to the tab, or the channel opening again, covers the
 * time in between.
 */
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";

import {
  connectSidebarChannel,
  getConversationDetail,
  getConversationGroups,
  getSidebarConversations,
} from "@/shared/lib/api";
import { CONV_INITIAL_PAGE_SIZE } from "@/shared/lib/consts";
import type { ConversationDetail, ConversationSummary, SidebarFrame } from "@/shared/lib/types";
import { sortByUpdatedAtDesc } from "@/shared/lib/utils";
import { loadedBackTo, pageReach } from "@/features/chat/lib/recentRows";
import { dropSchedule, putSchedule, readSchedules } from "@/features/automations/lib/scheduleList";
import { patchRowById } from "@/features/inference/runState";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * Coming back reads at most this often: a return fires both `visibilitychange`
 * and `focus`, and a flapping channel opens in bursts.
 */
const MIN_INTERVAL_MS = 3_000;

/** Whether two lists of allowed tools say the same. */
export const sameTools = (a: string[] = [], b: string[] = []): boolean =>
  a.length === b.length && a.every((key, i) => key === b[i]);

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
    sameTools(stored.allowedTools, open.allowedTools) &&
    messages.length === open.messages.length &&
    messages.every((message, i) => message === open.messages[i]);
  if (unchanged) return open;
  const newRunId = stored.activeRunId && !held.has(stored.activeRunId) ? stored.activeRunId : null;
  return {
    ...open,
    title: stored.title,
    allowedTools: stored.allowedTools,
    messages,
    ...(newRunId ? { activeRunId: newRunId, isStreaming: true } : {}),
  };
}

/**
 * The sidebar's rows after its first page was read again: new and renamed chats
 * come in, and a chat gone from the server leaves. Gone means: the sidebar had it
 * when the read began (`before`) and the page, which reaches that far back, does
 * not. Whether a row's answer is on its way comes from the server too, unless the
 * row changed here while the read was on its way. A nested row (`nestedParentId`)
 * comes and goes with its parent.
 */
export function mergeSidebarPage(
  rows: ConversationSummary[],
  page: ConversationSummary[],
  before: ReadonlyMap<string, ConversationSummary>,
  pageSize: number,
): ConversationSummary[] {
  const held = new Map(rows.map((row) => [row.id, row]));
  const fresh = new Set(page.map((row) => row.id));
  const reach = pageReach(page, pageSize);
  const stays = (row: ConversationSummary): boolean => {
    if (fresh.has(row.id)) return false;
    if (!before.has(row.id)) return true;
    if (row.nestedParentId) {
      const parent = held.get(row.nestedParentId);
      return parent !== undefined && stays(parent);
    }
    // Every pinned and every grouped one was read.
    return !row.isPinned && !row.groupId && Date.parse(row.updated_at) < reach;
  };
  return sortByUpdatedAtDesc([
    ...page.map((row) => {
      const mine = held.get(row.id);
      if (!mine) return row;
      const { activeRunId, isStreaming, isWaiting } = mine;
      if (mine !== before.get(row.id)) return { ...row, activeRunId, isStreaming, isWaiting };
      // The page does not say that an answer waits for an approval.
      return { ...row, isWaiting: Boolean(isWaiting) && row.activeRunId === activeRunId };
    }),
    ...rows.filter(stays),
  ]);
}

/**
 * The sidebar's rows after the agent started a conversation or renamed, pinned
 * or archived some. An archived one leaves with those nested under it. One the
 * sidebar does not have comes in only where it has a place: pinned, in a group, or
 * under a parent that is here. Any other is on a page not loaded yet, or came back from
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
      (row) =>
        !here.has(row.id) &&
        (row.isPinned || row.groupId || (row.nestedParentId && here.has(row.nestedParentId))),
    ),
  ]);
}

/**
 * The sidebar's rows after one of them changed on any device: it goes to its
 * place by recency, with its circle. Null when it belongs where this screen has
 * not loaded (an old one renamed, a nested one whose parent is not here): what
 * is missing then takes a read. A schedule's chat is under the schedule's row, so
 * it has a place here only where the user pinned it or put it in a group.
 */
export function mergeLiveRow(
  rows: ConversationSummary[],
  row: ConversationSummary,
  openId: string | null,
): ConversationSummary[] | null {
  if (row.isArchived || (row.scheduledTaskId && !row.isPinned && !row.groupId)) return withoutRow(rows, row.id);
  const mine = rows.find((held) => held.id === row.id);
  const parent = row.nestedParentId ? rows.find((held) => held.id === row.nestedParentId) : null;
  if (!mine && !row.isPinned && !row.groupId) {
    const top = rows.filter((held) => !held.isPinned && !held.groupId && !held.nestedParentId);
    const oldest = Math.min(...top.map((held) => Date.parse(held.updated_at)));
    if (row.nestedParentId ? !parent : Date.parse(row.updated_at) < oldest) return null;
  }
  // The open chat's mark is this screen's own to say (`useSeenOnScreen`).
  const next = {
    ...row,
    isUnread: row.id === openId && mine ? mine.isUnread : row.isUnread,
    // A rename or a pin does not say whether the answer waits: it does as before.
    isWaiting: row.isWaiting ?? (Boolean(mine?.isWaiting) && mine?.activeRunId === row.activeRunId),
  };
  const placed = mine ? rows.map((held) => (held.id === row.id ? next : held)) : [next, ...rows];
  // A message in a nested chat moves its parent up, as the backend does.
  const moved = parent && Date.parse(parent.updated_at) < Date.parse(row.updated_at) ? parent.id : null;
  return sortByUpdatedAtDesc(moved ? patchRowById(placed, moved, { updated_at: row.updated_at }) : placed);
}

/** Without a chat, and those nested under it. The same list when it was not there. */
const withoutRow = (rows: ConversationSummary[], id: string): ConversationSummary[] =>
  rows.some((row) => row.id === id) ? rows.filter((row) => row.id !== id && row.nestedParentId !== id) : rows;

/** Read the user's groups. A failure leaves them as they are, or none when they were never read. */
async function readGroups(userId: string): Promise<void> {
  try {
    const groups = await getConversationGroups(userId);
    if (useWorkspaceStore.getState().userId === userId) useWorkspaceStore.getState().setConversationGroups(groups);
  } catch (error) {
    if (useWorkspaceStore.getState().userId === userId)
      // Their conversations then show in Recent, rather than nowhere.
      useWorkspaceStore.getState().setConversationGroups((held) => held ?? []);
    if (import.meta.env.DEV) console.warn("Failed to read the groups:", error);
  }
}

/** Read the sidebar's first page, its groups and the schedules again and take in what changed. A failure leaves them as they are. */
export async function rereadSidebar(
  userId: string,
  setConversations: Dispatch<SetStateAction<ConversationSummary[]>>,
): Promise<void> {
  const before = new Map(useWorkspaceStore.getState().conversations.map((row) => [row.id, row]));
  void readGroups(userId);
  readSchedules(userId).catch((error: unknown) => {
    if (import.meta.env.DEV) console.warn("Failed to read the schedules:", error);
  });
  try {
    const page = await getSidebarConversations(userId, CONV_INITIAL_PAGE_SIZE);
    // The account may have been switched meanwhile.
    if (useWorkspaceStore.getState().userId !== userId) return;
    const reach = pageReach(page, CONV_INITIAL_PAGE_SIZE);
    // Never less far back than it was: what shows stays.
    const { conversations, setConvLoadedTo } = useWorkspaceStore.getState();
    setConvLoadedTo((known) => (conversations.length ? Math.min(loadedBackTo(conversations, known), reach) : reach));
    setConversations((rows) => mergeSidebarPage(rows, page, before, CONV_INITIAL_PAGE_SIZE));
  } catch (error) {
    if (import.meta.env.DEV) console.warn("Failed to re-read the sidebar:", error);
  }
}

/**
 * The sidebar live with the person's other devices: a chat that starts, ends or
 * changes anywhere shows here at once, also when it is not the open one.
 *
 * An open chat's channel carries these frames (`useBackgroundTasks`), so this
 * listens on its own only without one: a screen holds one connection either way.
 * Whichever opens, the list is read again for what was missed before it.
 */
export function useLiveSidebar({
  userId,
  conversationId,
  setConversations,
  onRow,
}: Pick<UseScreenSyncOptions, "userId" | "conversationId" | "setConversations"> & {
  /** A row changed, for what else shows that chat: the open one's title, a copy kept of it. */
  onRow: (row: ConversationSummary) => void;
}) {
  const onFrame = useCallback(
    (frame: SidebarFrame) => {
      if (!userId) return;
      if (frame.type === "conversation_removed") {
        setConversations((rows) => withoutRow(rows, frame.conversationId));
        return;
      }
      if (frame.type === "conversation_groups") {
        useWorkspaceStore.getState().setConversationGroups(frame.groups);
        return;
      }
      if (frame.type === "scheduled_task") {
        putSchedule(frame.task);
        return;
      }
      if (frame.type === "scheduled_task_removed") {
        dropSchedule(frame.taskId);
        // The chats it made may be ordinary ones now, with a place in Recent.
        void rereadSidebar(userId, setConversations);
        return;
      }
      onRow(frame.conversation);
      const { conversations, currentConversation, scheduledTasks } = useWorkspaceStore.getState();
      const rows = mergeLiveRow(conversations, frame.conversation, currentConversation?.id ?? null);
      // Nested under a schedule's chat: the schedule's own frame brings it.
      const isUnderSchedule = scheduledTasks?.some((task) => task.nested.some((row) => row.id === frame.conversation.id));
      if (rows) setConversations(rows);
      else if (frame.conversation.nestedParentId && !isUnderSchedule) void rereadSidebar(userId, setConversations);
    },
    [onRow, setConversations, userId],
  );
  const onOpen = useCallback(() => {
    if (userId) void rereadSidebar(userId, setConversations);
  }, [setConversations, userId]);

  // With the first load of the list; from then on `rereadSidebar` reads them with it.
  useEffect(() => {
    if (userId) void readGroups(userId);
  }, [userId]);

  const alone = Boolean(userId) && !conversationId;
  useEffect(() => {
    if (!alone || !userId) return undefined;
    const controller = new AbortController();
    connectSidebarChannel(userId, onFrame, { signal: controller.signal, onOpen }).catch((error: unknown) => {
      // Refused, or the session ended: coming back to the tab still reads the list.
      if (import.meta.env.DEV && (error as { name?: string })?.name !== "AbortError") {
        console.warn("The live conversation list closed:", error);
      }
    });
    return () => controller.abort();
  }, [alone, onFrame, onOpen, userId]);

  return { onFrame, onOpen };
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
