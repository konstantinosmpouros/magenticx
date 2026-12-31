import type { ConversationGroup, ConversationSummary, ScheduledTask, Workflow } from "@/shared/lib/types";
import { isRecent, usedAt, workflowUsedAt } from "@/features/chat/lib/recentRows";

/**
 * What the sidebar shows in each section, from the one list of conversations,
 * the one of workflows and the one of schedules. The sections never overlap:
 * pinned, then the group it is in, then Recent, where the schedules are.
 */

/** One row of a section. `id` is unique in the whole sidebar. */
export type SidebarItem =
  | {
      kind: "conversation";
      id: string;
      conversation: ConversationSummary;
      /** Its place under a schedule; one nested under a conversation finds its own. */
      nestedPlace?: "middle" | "last";
    }
  | { kind: "workflow"; id: string; workflow: Workflow }
  | { kind: "schedule"; id: string; task: ScheduledTask; nested: ConversationSummary[] };

/** A schedule's row among the sidebar's. */
export const scheduleRowId = (taskId: string): string => `schedule:${taskId}`;

export type SidebarSections = {
  pinned: SidebarItem[];
  groups: { group: ConversationGroup; items: SidebarItem[] }[];
  recent: SidebarItem[];
};

const pinnedTime = (row: ConversationSummary) => (row.pinnedAt ? new Date(row.pinnedAt).getTime() : 0);

export function sidebarSections({
  conversations,
  workflows,
  schedules,
  groups,
  loadedTo,
  withNested,
  isFolded,
}: {
  /** Newest first. */
  conversations: ConversationSummary[];
  workflows: Workflow[];
  schedules: ScheduledTask[];
  /** Null until they are read: what is in one shows nowhere, rather than in Recent for a moment. */
  groups: ConversationGroup[] | null;
  /** How far back Recent is loaded (`recentRows.ts`). */
  loadedTo: number;
  /** A row and the ones nested under it that show. */
  withNested: (row: ConversationSummary) => ConversationSummary[];
  /** Whether the nested ones under a row are folded away. */
  isFolded: (rowId: string) => boolean;
}): SidebarSections {
  const conversationItems = (row: ConversationSummary): SidebarItem[] =>
    withNested(row).map((conversation) => ({ kind: "conversation", id: conversation.id, conversation }));
  type Placed = { time: number; items: SidebarItem[] };
  const workflowRows = (isHere: (workflow: Workflow, time: number) => boolean): Placed[] =>
    workflows
      .map((workflow) => ({ workflow, time: workflowUsedAt(workflow) }))
      .filter(({ workflow, time }) => isHere(workflow, time))
      .map(({ workflow, time }) => ({ time, items: [{ kind: "workflow", id: `workflow:${workflow.id}`, workflow }] }));

  // A chat of a schedule that the user pinned or put in a group shows there, and its nested ones with it.
  const shownElsewhere = new Set(
    conversations.filter((row) => row.scheduledTaskId && (row.isPinned || row.groupId)).map((row) => row.id),
  );
  const scheduleRow = (task: ScheduledTask): Placed => {
    const id = scheduleRowId(task.id);
    const nested = task.nested.filter((row) => !shownElsewhere.has(row.nestedParentId ?? ""));
    const shown = isFolded(id) ? [] : nested;
    return {
      time: task.usedAt.getTime(),
      items: [
        { kind: "schedule", id, task, nested },
        ...shown.map((conversation, index): SidebarItem => ({
          kind: "conversation",
          id: conversation.id,
          conversation,
          nestedPlace: index === shown.length - 1 ? "last" : "middle",
        })),
      ],
    };
  };

  /** Conversations in their order, each of the others before the first one last used earlier than it. */
  const mixed = (rows: ConversationSummary[], others: Placed[]) => {
    const waiting = [...others].sort((a, b) => b.time - a.time);
    const items: SidebarItem[] = [];
    const addOthersAfter = (time: number) => {
      while (waiting.length && waiting[0].time > time) items.push(...waiting.shift()!.items);
    };
    for (const row of rows) {
      addOthersAfter(usedAt(row));
      items.push(...conversationItems(row));
    }
    addOthersAfter(-1);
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
        workflowRows((workflow) => group.workflowIds.includes(workflow.id)),
      ),
    })),
    recent: mixed(
      conversations.filter((row) => isRecent(row) && usedAt(row) >= loadedTo),
      [
        ...workflowRows((workflow, time) => groups !== null && !grouped.has(workflow.id) && time >= loadedTo),
        ...schedules.map(scheduleRow).filter(({ time }) => time >= loadedTo),
      ],
    ),
  };
}
