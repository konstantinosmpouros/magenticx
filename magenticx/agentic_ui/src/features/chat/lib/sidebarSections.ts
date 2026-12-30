import type { ConversationGroup, ConversationSummary, Workflow } from "@/shared/lib/types";
import { isRecent, usedAt, workflowUsedAt } from "@/features/chat/lib/recentRows";

/**
 * What the sidebar shows in each section, from the one list of conversations
 * and the one list of workflows. The sections never overlap: pinned, then the
 * group it is in, then Recent.
 */

/** One row of a section. `id` is unique in the whole sidebar. */
export type SidebarItem =
  | { kind: "conversation"; id: string; conversation: ConversationSummary }
  | { kind: "workflow"; id: string; workflow: Workflow };

export type SidebarSections = {
  pinned: SidebarItem[];
  groups: { group: ConversationGroup; items: SidebarItem[] }[];
  recent: SidebarItem[];
};

const pinnedTime = (row: ConversationSummary) => (row.pinnedAt ? new Date(row.pinnedAt).getTime() : 0);

export function sidebarSections({
  conversations,
  workflows,
  groups,
  loadedTo,
  withNested,
}: {
  /** Newest first. */
  conversations: ConversationSummary[];
  workflows: Workflow[];
  /** Null until they are read: what is in one shows nowhere, rather than in Recent for a moment. */
  groups: ConversationGroup[] | null;
  /** How far back Recent is loaded (`recentRows.ts`). */
  loadedTo: number;
  /** A row and the ones nested under it that show. */
  withNested: (row: ConversationSummary) => ConversationSummary[];
}): SidebarSections {
  const conversationItems = (row: ConversationSummary): SidebarItem[] =>
    withNested(row).map((conversation) => ({ kind: "conversation", id: conversation.id, conversation }));
  const byTime = workflows
    .map((workflow) => ({ workflow, time: workflowUsedAt(workflow) }))
    .sort((a, b) => b.time - a.time);

  /** Conversations in their order, each workflow before the first one last used earlier than it. */
  const mixed = (rows: ConversationSummary[], isHere: (workflow: Workflow, time: number) => boolean) => {
    const waiting = byTime.filter(({ workflow, time }) => isHere(workflow, time));
    const items: SidebarItem[] = [];
    const addWorkflowsAfter = (time: number) => {
      while (waiting.length && waiting[0].time > time) {
        const { workflow } = waiting.shift()!;
        items.push({ kind: "workflow", id: `workflow:${workflow.id}`, workflow });
      }
    };
    for (const row of rows) {
      addWorkflowsAfter(usedAt(row));
      items.push(...conversationItems(row));
    }
    addWorkflowsAfter(-1);
    return items;
  };

  const grouped = new Set(groups?.flatMap((group) => group.workflowIds));
  return {
    pinned: conversations
      .filter((row) => row.isPinned)
      .sort((a, b) => pinnedTime(b) - pinnedTime(a))
      .flatMap(conversationItems),
    groups: (groups ?? []).map((group) => ({
      group,
      items: mixed(
        conversations.filter((row) => row.groupId === group.id && !row.isPinned && !row.nestedParentId),
        (workflow) => group.workflowIds.includes(workflow.id),
      ),
    })),
    recent: mixed(
      conversations.filter((row) => isRecent(row) && usedAt(row) >= loadedTo),
      (workflow, time) => groups !== null && !grouped.has(workflow.id) && time >= loadedTo,
    ),
  };
}
