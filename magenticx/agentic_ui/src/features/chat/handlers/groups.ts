import {
  createConversationGroup,
  deleteConversationGroup,
  orderConversationGroups,
  renameConversationGroup,
  setConversationGroup,
  setWorkflowGroup,
} from "@/shared/lib/api";
import { patchRowById } from "@/features/inference/runState";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import type { ConversationGroup, ConversationSummary } from "@/shared/lib/types";

/**
 * What the user does with their own groups in the sidebar. A change shows at once
 * and is put back if the bridge refuses it, as a pin is; only making and deleting
 * a group wait for its answer.
 */
export function createGroupHandlers({
  userId,
  toast,
  dropDeletedConversation,
}: {
  userId: string | null;
  toast: Parameters<typeof toastError>[0];
  /** Take a conversation that was deleted off the screen. */
  dropDeletedConversation: (conversationId: string) => void;
}) {
  const { setConversations, setConversationGroups } = useWorkspaceStore.getState();
  const editGroups = (edit: (groups: ConversationGroup[]) => ConversationGroup[]) =>
    setConversationGroups((groups) => groups && edit(groups));
  const patchGroup = (groupId: string, patch: Partial<ConversationGroup>) =>
    editGroups((groups) => patchRowById(groups, groupId, patch));
  const failed = (title: string, error: unknown) => toastError(toast, title, error, { duration: 3500 });

  /** Pinned, it stays under Pinned and shows in the group once it is unpinned. */
  const handleMoveConversationToGroup = async (conversation: ConversationSummary, groupId: string | null) => {
    const before = conversation.groupId ?? null;
    if (!userId || before === groupId) return;
    const setGroup = (id: string | null) =>
      setConversations((rows) => patchRowById(rows, conversation.id, { groupId: id }));
    setGroup(groupId);
    try {
      await setConversationGroup(userId, conversation.id, groupId);
    } catch (error) {
      setGroup(before);
      failed(i18n.t("chat:groups.toasts.moveChatFailed"), error);
    }
  };

  const handleMoveWorkflowToGroup = async (workflowId: string, groupId: string | null) => {
    const groups = useWorkspaceStore.getState().conversationGroups;
    const before = groups?.find((group) => group.workflowIds.includes(workflowId))?.id ?? null;
    if (!userId || before === groupId) return;
    const setGroup = (id: string | null) =>
      editGroups((held) =>
        held.map((group) => {
          const others = group.workflowIds.filter((one) => one !== workflowId);
          return { ...group, workflowIds: group.id === id ? [...others, workflowId] : others };
        }),
      );
    setGroup(groupId);
    try {
      await setWorkflowGroup(userId, workflowId, groupId);
    } catch (error) {
      setGroup(before);
      failed(i18n.t("chat:groups.toasts.moveWorkflowFailed"), error);
    }
  };

  /** Make a group at the top, with a conversation in it when one is given. Resolves true once it is there. */
  const handleCreateGroup = async (name: string, conversation?: ConversationSummary): Promise<boolean> => {
    if (!userId) return false;
    try {
      const group = await createConversationGroup(userId, name);
      // The live list may have brought it already.
      setConversationGroups((groups) => [group, ...(groups ?? []).filter((one) => one.id !== group.id)]);
      if (conversation) void handleMoveConversationToGroup(conversation, group.id);
      return true;
    } catch (error) {
      failed(i18n.t("chat:groups.toasts.createFailed"), error);
      return false;
    }
  };

  const handleRenameGroup = async (group: ConversationGroup, name: string) => {
    if (!userId || name === group.name) return;
    patchGroup(group.id, { name });
    try {
      await renameConversationGroup(userId, group.id, name);
    } catch (error) {
      patchGroup(group.id, { name: group.name });
      failed(i18n.t("chat:groups.toasts.renameFailed"), error);
    }
  };

  /**
   * With `withConversations`, the ones that show in it are deleted too.
   * Rejects when it failed, so the question stays open for another try.
   */
  const handleDeleteGroup = async (groupId: string, withConversations = false) => {
    if (!userId) return;
    // As the bridge does: a pinned or archived one is not in what the group shows.
    // Read before the request: the live list takes the rows away before it is answered.
    const shown = useWorkspaceStore
      .getState()
      .conversations.filter((row) => row.groupId === groupId && !row.isPinned && !row.isArchived);
    try {
      await deleteConversationGroup(userId, groupId, withConversations);
    } catch (error) {
      failed(i18n.t("chat:groups.toasts.deleteFailed"), error);
      throw error;
    }
    if (withConversations) shown.forEach((row) => dropDeletedConversation(row.id));
    // Its conversations go back to Recent with it (the store's setter).
    editGroups((groups) => groups.filter((group) => group.id !== groupId));
  };

  const handleOrderGroups = async (groupIds: string[]) => {
    const before = useWorkspaceStore.getState().conversationGroups;
    if (!userId || !before) return;
    const inOrder = (ids: string[]) =>
      editGroups((groups) => [...groups].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)));
    inOrder(groupIds);
    try {
      await orderConversationGroups(userId, groupIds);
    } catch (error) {
      inOrder(before.map((group) => group.id));
      failed(i18n.t("chat:groups.toasts.orderFailed"), error);
    }
  };

  return {
    handleMoveConversationToGroup,
    handleMoveWorkflowToGroup,
    handleCreateGroup,
    handleRenameGroup,
    handleDeleteGroup,
    handleOrderGroups,
  };
}
