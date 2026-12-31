import { CONV_INITIAL_PAGE_SIZE } from "@/shared/lib/consts";
import type { ConversationSummary, Workflow } from "@/shared/lib/types";

/**
 * How far back the sidebar's Recent section is loaded.
 *
 * Recent comes page by page, newest first, so what is loaded is everything back
 * to some moment. Anything older that this screen happens to hold — a chat just
 * taken out of a group, a workflow last used in spring — waits for the pages
 * before it, or it would stand right after today's chats and drop down as they
 * load. The moment only moves back, so nothing that showed goes away again.
 */

/** A conversation in Recent: not pinned, in no group, not nested under another and not a schedule's (those are under its row). */
export const isRecent = (row: ConversationSummary): boolean =>
  !row.isPinned && !row.groupId && !row.nestedParentId && !row.scheduledTaskId;

/** When a conversation was last used, in ms: what the lists are ordered by. */
export const usedAt = (row: ConversationSummary): number => Date.parse(row.updated_at) || 0;

/** The moment a page of Recent reaches back to; 0 when it was the last one. */
export const pageReach = (page: readonly ConversationSummary[], size: number): number => {
  const times = page.filter(isRecent).map(usedAt);
  return times.length < size ? 0 : Math.min(...times);
};

/**
 * The moment everything in Recent is loaded back to; 0: all of it. Before a page
 * has said it (`known` is null) the first load is what is held.
 */
export const loadedBackTo = (rows: readonly ConversationSummary[], known: number | null): number =>
  known ?? pageReach(rows, CONV_INITIAL_PAGE_SIZE);

/** The next page of Recent to ask for, counting the rows loaded so far. */
export const nextRecentPage = (rows: readonly ConversationSummary[], loadedTo: number, size: number): number =>
  Math.floor(rows.filter((row) => isRecent(row) && usedAt(row) >= loadedTo).length / size) + 1;

/** When a workflow was last used, in ms: its newest run, or its newest change when that is later. */
export const workflowUsedAt = (workflow: Workflow): number =>
  Math.max(
    ...[workflow.lastRun?.startedAt, workflow.updatedAt, workflow.createdAt].map(
      (time) => (time && Date.parse(time)) || 0,
    ),
  );
