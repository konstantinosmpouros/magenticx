import * as React from "react";
import { createPortal } from "react-dom";
import { MessageSquare, Plus } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type { ConversationGroup, ConversationSummary, ScheduledTask, Workflow } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { useSidebar } from "@/shared/ui/sidebar";
import { Skeleton } from "@/shared/ui/skeleton";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import {
  loadFoldedChats,
  loadFoldedGroups,
  loadSidebarSectionOpen,
  saveFoldedChats,
  saveFoldedGroups,
  saveSidebarSectionOpen,
} from "@/shared/lib/sidebarStorage";
import { groupMotion, sectionListMotion } from "@/features/chat/lib/sidebarMotion";
import { scheduleRowId, sidebarSections } from "@/features/chat/lib/sidebarSections";
import {
  useSidebarDrag,
  type SidebarDragItem,
  type SidebarDragOver,
} from "@/features/chat/hooks/useSidebarDrag";
import { ConversationRow, type RowFocusHandoff } from "@/features/chat/components/ConversationRow";
import { GroupNameField } from "@/features/chat/components/GroupNameField";
import { EmptyGroupHint, SidebarGroupSection } from "@/features/chat/components/SidebarGroupSection";
import { SidebarRows, type RenderSidebarRow } from "@/features/chat/components/SidebarRows";
import {
  SectionAction,
  SectionBox,
  SidebarSection,
} from "@/features/chat/components/SidebarSection";
import { SidebarScheduleRow, type SidebarScheduleActions } from "@/features/chat/components/SidebarScheduleRow";
import { SidebarWorkflowRow } from "@/features/chat/components/SidebarWorkflowRow";

/** What the shell gives the sidebar for its lists; `ChatSidebar` hands it on. */
export type SidebarHistoryData = {
  conversations: ConversationSummary[];
  currentConversationId: string | null;
  onSelectConversation: (conversation: ConversationSummary) => void;
  onDeleteConversation: (id: string, e?: React.MouseEvent) => void;
  onRenameConversation?: (id: string, newTitle: string) => Promise<void> | void;
  onArchiveConversation?: (id: string) => void;
  /** Pin an unpinned conversation, or unpin a pinned one. */
  onTogglePinConversation?: (conversation: ConversationSummary) => void;
  onToggleUnreadConversation?: (conversation: ConversationSummary) => void;
  onReportConversation?: (id: string) => void;
  /** Warm a conversation's data when its row is hovered or focused (plan 45). */
  onPrefetchConversation?: (conversationId: string) => void;
  onLoadMore: () => void;
  isLoadingMore: boolean;
  isInitialLoading: boolean;
  hasMore: boolean;
  /** How far back Recent is loaded, in ms (`lib/recentRows.ts`); 0: all of it. */
  loadedTo?: number;
  /** The user's workflows, listed among the conversations by when they were last used. */
  workflows?: Workflow[];
  /** The workflow whose view is open, if any — its row is highlighted. */
  activeWorkflowId?: string | null;
  /** Open a workflow's view ("/workflows/:id"). */
  onOpenWorkflow?: (workflowId: string) => void;
  /** The user's schedules, one row each in Recent. */
  schedules?: ScheduledTask[];
  /** The schedule whose page or chat is open, if any. */
  activeScheduleId?: string | null;
  scheduleActions?: SidebarScheduleActions;
  /** The user's own groups, in order; null until they are read. */
  groups?: ConversationGroup[] | null;
  /** Make a group, with a conversation in it when one is given; false when it could not be made. */
  onCreateGroup?: (name: string, conversation?: ConversationSummary) => Promise<boolean>;
  onRenameGroup?: (group: ConversationGroup, name: string) => void;
  /** Rejects when it failed. */
  onDeleteGroup?: (groupId: string, withConversations?: boolean) => Promise<void>;
  onOrderGroups?: (groupIds: string[]) => void;
  /** Put a conversation in a group, or (null) back in Recent. */
  onMoveConversationToGroup?: (conversation: ConversationSummary, groupId: string | null) => void;
  onMoveWorkflowToGroup?: (workflowId: string, groupId: string | null) => void;
};

/** Recent, as a place to drop something; a group's is its id. */
const RECENT = "recent";
const NO_GROUPS: ConversationGroup[] = [];
/** From a group's top to the middle of its heading: the box's padding and half the heading. */
const GROUP_HEADING_MIDDLE_PX = 24;
const NO_WORKFLOWS: Workflow[] = [];
const NO_SCHEDULES: ScheduledTask[] = [];

const ConversationLoadingSkeleton = ({ count = 3 }: { count?: number }) => (
  <div className="space-y-2 pt-2" aria-hidden="true">
    {Array.from({ length: count }).map((_, index) => (
      <div key={`conversation-skeleton-${index}`} className="rounded-lg px-3 py-3">
        <div className="flex items-center gap-3">
          <Skeleton className="h-9 w-9 rounded-full" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-full" />
          </div>
        </div>
      </div>
    ))}
  </div>
);

/** Whether a section is open, remembered per browser. */
function useSectionOpen(section: Parameters<typeof loadSidebarSectionOpen>[0]) {
  const [open, setOpen] = React.useState(() => loadSidebarSectionOpen(section));
  React.useEffect(() => saveSidebarSectionOpen(section, open), [section, open]);
  return [open, React.useCallback(() => setOpen((was) => !was), [])] as const;
}

const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id]);

/**
 * The open sidebar's lists, in one scroll: Pinned, the user's own groups and
 * Recent (conversations, workflows and schedules together). Everything a row or a heading
 * does is held here: menus, names being typed, folding, dragging.
 */
export function SidebarHistory({
  conversations,
  currentConversationId,
  onSelectConversation,
  onDeleteConversation,
  onRenameConversation,
  onArchiveConversation,
  onTogglePinConversation,
  onToggleUnreadConversation,
  onReportConversation,
  onPrefetchConversation,
  onLoadMore,
  isLoadingMore,
  isInitialLoading,
  hasMore,
  loadedTo = 0,
  workflows = NO_WORKFLOWS,
  activeWorkflowId = null,
  onOpenWorkflow,
  schedules = NO_SCHEDULES,
  activeScheduleId = null,
  scheduleActions,
  groups = NO_GROUPS,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onOrderGroups,
  onMoveConversationToGroup,
  onMoveWorkflowToGroup,
  dismissFloatingUiSignal,
  onFloatingUiChange,
  className,
}: SidebarHistoryData & {
  /** Changes when the shell wants every menu and name field closed. */
  dismissFloatingUiSignal: number;
  /** Whether a menu or a name field is open. */
  onFloatingUiChange: (open: boolean) => void;
  className?: string;
}) {
  const { t } = useTranslation("chat");
  const { isMobile, setOpenMobile } = useSidebar();
  const reduceMotion = useReducedMotion();
  const scrollBoxRef = React.useRef<HTMLDivElement | null>(null);
  const groupListRef = React.useRef<HTMLDivElement | null>(null);
  // Counts the groups' slides that ended: a long list in one measures where it starts again (`offsetKey`).
  const [groupsSettled, noteGroupsSettled] = React.useReducer((count: number) => count + 1, 0);
  const newGroupButtonRef = React.useRef<HTMLButtonElement | null>(null);

  // Folding, remembered per browser.
  const [pinnedOpen, togglePinned] = useSectionOpen("pinned");
  const [recentOpen, toggleRecent] = useSectionOpen("chats");
  const [foldedGroups, setFoldedGroups] = React.useState(loadFoldedGroups);
  React.useEffect(() => saveFoldedGroups(foldedGroups), [foldedGroups]);
  const [foldedChats, setFoldedChats] = React.useState(loadFoldedChats);
  React.useEffect(() => saveFoldedChats(foldedChats), [foldedChats]);

  // The rows' menus and the field that renames a conversation.
  const [openActionMenuId, setOpenActionMenuId] = React.useState<string | null>(null);
  // The row whose right-click menu is open: it keeps the hover surface so the
  // pointer-anchored menu still shows which chat it acts on.
  const [contextMenuId, setContextMenuId] = React.useState<string | null>(null);
  // Radix's context menu cannot be closed from outside (it has no `open`
  // prop), so a dismissal from the shell remounts the menus by bumping this key.
  const [contextMenuEpoch, setContextMenuEpoch] = React.useState(0);
  const [renamingConversationId, setRenamingConversationId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState("");
  const [isSubmittingRename, setIsSubmittingRename] = React.useState(false);
  const renameInputRef = React.useRef<HTMLTextAreaElement | null>(null);
  const renameContainerRef = React.useRef<HTMLDivElement | null>(null);
  // Hands focus to a chat's row when the row remounts (see ConversationRow).
  const rowFocusHandoffRef = React.useRef<RowFocusHandoff | null>(null);

  // The groups' menus, names and the question before one is deleted.
  const [openGroupMenuId, setOpenGroupMenuId] = React.useState<string | null>(null);
  const [renamingGroupId, setRenamingGroupId] = React.useState<string | null>(null);
  const [groupToDelete, setGroupToDelete] = React.useState<ConversationGroup | null>(null);
  /** A new group being named, and the conversation that goes into it. */
  const [newGroup, setNewGroup] = React.useState<{ conversation?: ConversationSummary } | null>(null);

  const handleConversationSelect = React.useCallback(
    (conversation: ConversationSummary) => {
      setOpenActionMenuId(null);
      onSelectConversation(conversation);
      if (isMobile) setOpenMobile(false);
    },
    [onSelectConversation, isMobile, setOpenMobile],
  );
  const handleWorkflowOpen = React.useCallback(
    (workflowId: string) => {
      setOpenActionMenuId(null);
      onOpenWorkflow?.(workflowId);
      if (isMobile) setOpenMobile(false);
    },
    [onOpenWorkflow, isMobile, setOpenMobile],
  );

  // What opens over the page, or another page, closes a phone's sidebar. One object, for the memoized rows.
  const leavingSidebar = (action?: (task: ScheduledTask) => void) => (task: ScheduledTask) => {
    setOpenActionMenuId(null);
    action?.(task);
    if (isMobile) setOpenMobile(false);
  };
  const stableScheduleActions = useStableHandlers({
    open: leavingSidebar(scheduleActions?.open),
    runNow: async (task: ScheduledTask) => scheduleActions?.runNow(task),
    togglePaused: async (task: ScheduledTask) => scheduleActions?.togglePaused(task),
    edit: leavingSidebar(scheduleActions?.edit),
    askDelete: leavingSidebar(scheduleActions?.askDelete),
  });
  const rowScheduleActions = React.useRef(stableScheduleActions).current;

  const handleStartRename = React.useCallback(
    (conversationId: string, currentTitle: string) => {
      if (!onRenameConversation) return;
      setOpenActionMenuId(null);
      setRenamingConversationId(conversationId);
      setRenameDraft(currentTitle);
      setIsSubmittingRename(false);
    },
    [onRenameConversation],
  );

  const handleCancelRename = React.useCallback(() => {
    setRenamingConversationId(null);
    setRenameDraft("");
    setIsSubmittingRename(false);
  }, []);

  const handleSubmitRename = React.useCallback(async () => {
    if (!renamingConversationId || !onRenameConversation) return;
    const trimmed = renameDraft.trim();
    if (isSubmittingRename) return;
    if (!trimmed) return;
    setIsSubmittingRename(true);
    try {
      await onRenameConversation(renamingConversationId, trimmed);
      setRenamingConversationId(null);
      setRenameDraft("");
    } catch (error) {
      console.error("Failed to rename conversation:", error);
    } finally {
      setIsSubmittingRename(false);
    }
  }, [isSubmittingRename, onRenameConversation, renameDraft, renamingConversationId]);

  React.useEffect(() => {
    if (!renamingConversationId) return;
    const raf = requestAnimationFrame(() => {
      if (renameInputRef.current) {
        renameInputRef.current.focus();
        renameInputRef.current.select();
      }
    });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        handleCancelRename();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (renameContainerRef.current && target && renameContainerRef.current.contains(target)) {
        return;
      }
      handleCancelRename();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [handleCancelRename, renamingConversationId]);

  const isFloatingUiOpen = Boolean(
    openActionMenuId || contextMenuId || renamingConversationId || openGroupMenuId || renamingGroupId || newGroup,
  );
  React.useEffect(() => {
    onFloatingUiChange(isFloatingUiOpen);
  }, [isFloatingUiOpen, onFloatingUiChange]);
  // The lists leave with the rail's collapse, and what was open in them with it.
  React.useEffect(() => () => onFloatingUiChange(false), [onFloatingUiChange]);

  const lastDismissSignalRef = React.useRef(dismissFloatingUiSignal);
  React.useEffect(() => {
    if (dismissFloatingUiSignal === lastDismissSignalRef.current) return;
    lastDismissSignalRef.current = dismissFloatingUiSignal;
    setOpenActionMenuId(null);
    setOpenGroupMenuId(null);
    setRenamingGroupId(null);
    setNewGroup(null);
    // Only remount when a right-click menu is actually open: the remount
    // reaches every conversation row.
    if (contextMenuId) {
      setContextMenuId(null);
      setContextMenuEpoch((epoch) => epoch + 1);
    }
    handleCancelRename();
  }, [contextMenuId, dismissFloatingUiSignal, handleCancelRename]);

  // The rows' callbacks: stable, so a memoized row re-renders only when its
  // own props change (plan 45) — never on a rename keystroke in another row.
  const rowHandlers = useStableHandlers({
    onSelect: handleConversationSelect,
    onOpenWorkflow: handleWorkflowOpen,
    onStartRename: handleStartRename,
    onSubmitRename: handleSubmitRename,
    onTogglePin: onTogglePinConversation,
    onMoveToGroup: onMoveConversationToGroup,
    onNewGroup: (conversation: ConversationSummary) => setNewGroup({ conversation }),
    onToggleUnread: onToggleUnreadConversation,
    onArchive: onArchiveConversation,
    onReport: onReportConversation,
    onDelete: onDeleteConversation,
    onPrefetch: onPrefetchConversation,
  });
  const handleActionMenuOpenChange = React.useCallback(
    (conversationId: string, isOpen: boolean) => setOpenActionMenuId(isOpen ? conversationId : null),
    [],
  );
  const handleActionMenuToggle = React.useCallback(
    (conversationId: string) =>
      setOpenActionMenuId((current) => (current === conversationId ? null : conversationId)),
    [],
  );
  const handleContextMenuOpenChange = React.useCallback(
    (conversationId: string, isOpen: boolean) =>
      setContextMenuId((current) =>
        isOpen ? conversationId : current === conversationId ? null : current,
      ),
    [],
  );

  // The conversations nested under others (`/btw`), oldest first. They are in the
  // same list as the rest and show under their parent, whose chevron folds them.
  const nestedByParent = React.useMemo(() => {
    const byParent = new Map<string, ConversationSummary[]>();
    for (const conversation of conversations) {
      const parentId = conversation.nestedParentId;
      if (parentId) byParent.set(parentId, [...(byParent.get(parentId) ?? []), conversation]);
    }
    for (const nested of byParent.values())
      nested.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    return byParent;
  }, [conversations]);
  const handleToggleNested = React.useCallback(
    (parentId: string) => setFoldedChats((folded) => toggled(folded, parentId)),
    [],
  );
  // Opening a nested conversation shows it, also when its parent was folded.
  const openUnder = schedules.find((task) => task.nested.some((row) => row.id === currentConversationId));
  const openParentId = openUnder
    ? scheduleRowId(openUnder.id)
    : conversations.find((row) => row.id === currentConversationId)?.nestedParentId;
  React.useEffect(() => {
    if (openParentId) setFoldedChats((folded) => folded.filter((id) => id !== openParentId));
  }, [currentConversationId, openParentId]);

  const showInitialSkeleton = isInitialLoading || (isLoadingMore && conversations.length === 0);
  const sections = React.useMemo(
    () =>
      sidebarSections({
        conversations,
        workflows,
        schedules,
        // An empty group would say so while its conversations are on their way.
        groups: showInitialSkeleton ? null : groups,
        loadedTo,
        withNested: (row) =>
          foldedChats.includes(row.id) ? [row] : [row, ...(nestedByParent.get(row.id) ?? [])],
        isFolded: (rowId) => foldedChats.includes(rowId),
      }),
    [conversations, workflows, schedules, showInitialSkeleton, groups, loadedTo, foldedChats, nestedByParent],
  );
  const showEmptyState =
    !showInitialSkeleton &&
    !isLoadingMore &&
    conversations.length === 0 &&
    sections.recent.length === 0 &&
    sections.groups.length === 0 &&
    !newGroup;
  // Everything loaded is pinned or in a group: say where the rest goes.
  const showRecentHint =
    !showInitialSkeleton && !showEmptyState && !isLoadingMore && sections.recent.length === 0;

  const handleScroll = (event: React.UIEvent<HTMLDivElement>) => {
    // Recent is the last section, so the end of the scroll is its end.
    if (!recentOpen || isLoadingMore || !hasMore) return;
    const box = event.currentTarget;
    if (box.scrollTop + box.clientHeight >= box.scrollHeight - 16) onLoadMore();
  };
  // Fill a short list until it scrolls. Not while Recent is folded: the empty
  // area would always look "unfilled" and page through every chat.
  React.useEffect(() => {
    const box = scrollBoxRef.current;
    if (!box || !recentOpen || isLoadingMore || !hasMore) return;
    if (box.scrollHeight <= box.clientHeight + 4) onLoadMore();
  }, [recentOpen, sections, hasMore, isLoadingMore, onLoadMore]);

  // --- Groups ---------------------------------------------------------------
  const groupIds = (groups ?? NO_GROUPS).map((group) => group.id);
  /** The groups' order with this one at another place. */
  const withGroupAt = (groupId: string, place: number) => {
    const ids = groupIds.filter((id) => id !== groupId);
    ids.splice(place, 0, groupId);
    return ids;
  };
  const orderGroups = (ids: string[]) => {
    if (ids.join() !== groupIds.join()) onOrderGroups?.(ids);
  };
  const stepGroup = (groupId: string, by: -1 | 1) => {
    const to = groupIds.indexOf(groupId) + by;
    if (to < 0 || to >= groupIds.length) return;
    orderGroups(withGroupAt(groupId, to));
  };

  /** The chats deleting the group with its chats would delete, without counting the ones nested under them. */
  const chatsToDelete = conversations.filter(
    (row) => groupToDelete && row.groupId === groupToDelete.id && !row.isPinned && !row.nestedParentId,
  ).length;

  // --- Dragging -------------------------------------------------------------
  const groupIdOf = (item: SidebarDragItem): string | null =>
    item.kind === "workflow"
      ? (groups?.find((group) => group.workflowIds.includes(item.id))?.id ?? null)
      : (conversations.find((row) => row.id === item.id)?.groupId ?? null);

  const itemAt = (element: Element): SidebarDragItem | null => {
    const heading = element.closest("[data-group-heading]")?.getAttribute("data-group-heading");
    if (heading) {
      const group = groups?.find((one) => one.id === heading);
      return group ? { kind: "group", id: group.id, label: group.name } : null;
    }
    const workflowId = element.closest("[data-workflow-id]")?.getAttribute("data-workflow-id");
    if (workflowId) {
      const workflow = workflows.find((one) => one.id === workflowId);
      return workflow ? { kind: "workflow", id: workflow.id, label: workflow.name } : null;
    }
    const conversationId = element.closest("[data-conversation-id]")?.getAttribute("data-conversation-id");
    const row = conversations.find((one) => one.id === conversationId);
    // A pinned one shows under Pinned whatever its group, and a nested one is where its parent is.
    if (!row || row.isPinned || row.nestedParentId || row.id === renamingConversationId) return null;
    const label = row.title?.trim() || row.lastMessage?.trim() || row.agent?.name || t("conversationRow.untitled");
    return { kind: "conversation", id: row.id, label };
  };

  // The place where the group's heading would be nearest to the pointer. From the
  // boxes' heights, not from where they are on screen: they may still be sliding.
  const placeAt = (groupId: string, y: number) => {
    const list = groupListRef.current;
    if (!list) return groupIds.indexOf(groupId);
    let headingY = list.getBoundingClientRect().top + GROUP_HEADING_MIDDLE_PX;
    let nearest = { place: 0, distance: Math.abs(y - headingY) };
    ([...list.children] as HTMLElement[])
      .filter((box) => box.dataset.groupBox !== groupId)
      .forEach((box, index) => {
        headingY += box.offsetHeight;
        const distance = Math.abs(y - headingY);
        if (distance < nearest.distance) nearest = { place: index + 1, distance };
      });
    return nearest.place;
  };

  const handleDrop = (item: SidebarDragItem, over: SidebarDragOver) => {
    if (typeof over === "number") {
      orderGroups(withGroupAt(item.id, over));
      return;
    }
    const target = over === RECENT ? null : over;
    if (item.kind === "workflow") {
      onMoveWorkflowToGroup?.(item.id, target);
      return;
    }
    const conversation = conversations.find((row) => row.id === item.id);
    if (conversation) onMoveConversationToGroup?.(conversation, target);
  };

  const { drag, ghostRef, onPointerDown } = useSidebarDrag({ scrollBoxRef, itemAt, placeAt, onDrop: handleDrop });
  const isDropTarget = (section: string) =>
    drag?.over === section && (groupIdOf(drag.item) ?? RECENT) !== section;
  // While a group is dragged the others make room for it: the order a drop would give.
  const liftedGroupId = drag?.item.kind === "group" ? drag.item.id : null;
  const shownGroupIds =
    liftedGroupId && typeof drag?.over === "number" ? withGroupAt(liftedGroupId, drag.over) : groupIds;
  const groupOrder = shownGroupIds.join();
  const shownGroups = [...sections.groups].sort(
    (a, b) => shownGroupIds.indexOf(a.group.id) - shownGroupIds.indexOf(b.group.id),
  );

  // One row renderer for every section: they are views over the same lists, so
  // rename, delete and the streaming spinner behave identically.
  const renderRow: RenderSidebarRow = (item, index, virtualOffset, measureRef) => {
    if (item.kind === "workflow") {
      return (
        <SidebarWorkflowRow
          key={item.id}
          workflow={item.workflow}
          isActive={item.workflow.id === activeWorkflowId}
          index={index}
          onOpen={rowHandlers.onOpenWorkflow}
          virtualOffset={virtualOffset}
          measureRef={measureRef}
        />
      );
    }
    if (item.kind === "schedule") {
      const isFolded = foldedChats.includes(item.id);
      return (
        <SidebarScheduleRow
          key={item.id}
          task={item.task}
          rowId={item.id}
          isActive={item.task.id === activeScheduleId}
          // The open chat is being read, whatever its last frame said.
          isUnread={
            (item.task.isUnread && item.task.lastRunConversationId !== currentConversationId) ||
            (isFolded && item.nested.some((nested) => nested.isUnread))
          }
          nestedOpen={item.nested.length ? !isFolded : undefined}
          onToggleNested={handleToggleNested}
          index={index}
          isActionMenuOpen={openActionMenuId === item.id}
          isContextMenuOpen={contextMenuId === item.id}
          contextMenuEpoch={contextMenuEpoch}
          onActionMenuOpenChange={handleActionMenuOpenChange}
          onActionMenuToggle={handleActionMenuToggle}
          onContextMenuOpenChange={handleContextMenuOpenChange}
          actions={rowScheduleActions}
          virtualOffset={virtualOffset}
          measureRef={measureRef}
        />
      );
    }
    const { conversation } = item;
    const isRenaming = renamingConversationId === conversation.id;
    const siblings = conversation.nestedParentId ? nestedByParent.get(conversation.nestedParentId) : undefined;
    return (
      <ConversationRow
        key={item.id}
        conversation={conversation}
        groups={groups ?? NO_GROUPS}
        nestedOpen={nestedByParent.has(conversation.id) ? !foldedChats.includes(conversation.id) : undefined}
        hasUnreadNested={
          foldedChats.includes(conversation.id) &&
          (nestedByParent.get(conversation.id) ?? []).some((nested) => nested.isUnread)
        }
        onToggleNested={handleToggleNested}
        nestedPlace={
          item.nestedPlace ?? (siblings && (siblings[siblings.length - 1] === conversation ? "last" : "middle"))
        }
        index={index}
        isActive={conversation.id === currentConversationId}
        isRenaming={isRenaming}
        isActionMenuOpen={openActionMenuId === conversation.id}
        isContextMenuOpen={contextMenuId === conversation.id}
        contextMenuEpoch={contextMenuEpoch}
        renameDraft={isRenaming ? renameDraft : ""}
        isSubmittingRename={isRenaming && isSubmittingRename}
        virtualOffset={virtualOffset}
        measureRef={measureRef}
        renameInputRef={renameInputRef}
        renameContainerRef={renameContainerRef}
        focusHandoffRef={rowFocusHandoffRef}
        onSelect={rowHandlers.onSelect}
        onStartRename={rowHandlers.onStartRename}
        onRenameDraftChange={setRenameDraft}
        onSubmitRename={rowHandlers.onSubmitRename}
        onCancelRename={handleCancelRename}
        onActionMenuOpenChange={handleActionMenuOpenChange}
        onActionMenuToggle={handleActionMenuToggle}
        onContextMenuOpenChange={handleContextMenuOpenChange}
        onTogglePin={rowHandlers.onTogglePin}
        onMoveToGroup={rowHandlers.onMoveToGroup}
        onNewGroup={rowHandlers.onNewGroup}
        onToggleUnread={rowHandlers.onToggleUnread}
        onArchive={rowHandlers.onArchive}
        onReport={rowHandlers.onReport}
        onDelete={rowHandlers.onDelete}
        onPrefetch={rowHandlers.onPrefetch}
      />
    );
  };
  const rows = { renderRow, keepMountedId: renamingConversationId, offsetKey: `${groupOrder}:${groupsSettled}` };

  return (
    // `layoutScroll`: the rows' layout animations account for the scroll.
    <motion.div
      ref={scrollBoxRef}
      // The lists' scrollbar styling (scrollbars.css). Flush with the sidebar's
      // right edge so the scrollbar sits there; the content leaves it its room.
      data-sidebar="chats-list"
      layoutScroll
      onScroll={handleScroll}
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overflow-x-hidden",
        // Groups changing places must not make the browser move the scroll.
        liftedGroupId && "[overflow-anchor:none]",
        className,
      )}
    >
      <div
        data-dragging={drag?.item.kind}
        onPointerDown={onPointerDown}
        className={cn(
          "flex min-h-full flex-col pb-4 pr-2",
          drag && "cursor-grabbing select-none [&_*]:!cursor-grabbing",
          // The rows a group passes over must not light up under the pointer.
          liftedGroupId && "[&_*]:pointer-events-none",
        )}
      >
        {/* No pins, no section: it appears with the first pin and leaves with the last. */}
        <AnimatePresence initial={false}>
          {sections.pinned.length > 0 && (
            <motion.div key="pinned-section" {...sectionListMotion(reduceMotion)}>
              <SidebarSection label={t("sidebar.sections.pinned")} open={pinnedOpen} onToggle={togglePinned}>
                <SidebarRows items={sections.pinned} {...rows} />
              </SidebarSection>
            </motion.div>
          )}
        </AnimatePresence>

        {newGroup && (
          <SectionBox>
            <GroupNameField
              onSave={(name) => onCreateGroup?.(name, newGroup.conversation)}
              onClose={(byKeyboard) => {
                setNewGroup(null);
                if (byKeyboard) newGroupButtonRef.current?.focus({ preventScroll: true });
              }}
            />
            <div className="ml-3.5 border-l border-[hsl(var(--sidebar-border))] pl-1.5">
              <EmptyGroupHint />
            </div>
          </SectionBox>
        )}

        <div ref={groupListRef}>
          {shownGroups.map(({ group, items }) => (
            <motion.div
              key={group.id}
              data-group-box={group.id}
              {...groupMotion(reduceMotion, groupOrder)}
              onLayoutAnimationComplete={noteGroupsSettled}
              className={cn("relative", group.id === liftedGroupId && "z-10")}
            >
              <SidebarGroupSection
                group={group}
                open={!foldedGroups.includes(group.id)}
                isMenuOpen={openGroupMenuId === group.id}
                isRenaming={renamingGroupId === group.id}
                isDropTarget={isDropTarget(group.id)}
                isLifted={group.id === liftedGroupId}
                onToggle={() => setFoldedGroups((folded) => toggled(folded, group.id))}
                onMenuOpenChange={(open) => setOpenGroupMenuId(open ? group.id : null)}
                onStartRename={() => setRenamingGroupId(group.id)}
                onRename={(name) => onRenameGroup?.(group, name)}
                onEndRename={() => setRenamingGroupId(null)}
                onDelete={() => setGroupToDelete(group)}
                onStep={(by) => stepGroup(group.id, by)}
              >
                {items.length > 0 && <SidebarRows items={items} {...rows} />}
              </SidebarGroupSection>
            </motion.div>
          ))}
        </div>

        <SidebarSection
          label={t("sidebar.sections.recent")}
          open={recentOpen}
          onToggle={toggleRecent}
          sectionId={RECENT}
          isDropTarget={isDropTarget(RECENT)}
          action={
            <SectionAction
              ref={newGroupButtonRef}
              aria-label={t("groups.new")}
              title={t("groups.new")}
              onClick={() => setNewGroup({})}
            >
              <Plus size={16} aria-hidden />
            </SectionAction>
          }
          className="flex-1"
          contentClassName="space-y-2"
        >
          {showInitialSkeleton ? (
            <ConversationLoadingSkeleton />
          ) : showEmptyState ? (
            <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg bg-muted/10 py-10 text-center text-muted-foreground">
              <MessageSquare size={28} className="mb-3 text-muted-foreground/60" />
              <p className="text-sm">{t("sidebar.empty")}</p>
            </div>
          ) : (
            <SidebarRows items={sections.recent} {...rows} />
          )}
          {showRecentHint && (
            <p className="px-2 py-2 text-xs text-muted-foreground">{t("sidebar.recentEmpty")}</p>
          )}
          {!showInitialSkeleton && isLoadingMore && <ConversationLoadingSkeleton />}
        </SidebarSection>
      </div>

      {/* A chat or a workflow stays where it is and its name follows the pointer; a group moves itself. */}
      {drag &&
        !liftedGroupId &&
        createPortal(
          <div
            ref={ghostRef}
            aria-hidden
            className="pointer-events-none fixed left-0 top-0 z-[100] max-w-56 truncate rounded-lg border border-border bg-popover px-2.5 py-1.5 text-[13px] text-popover-foreground shadow-lg"
          >
            {drag.item.label}
          </div>,
          document.body,
        )}
      <ConfirmDialog
        open={groupToDelete !== null}
        onOpenChange={(open) => !open && setGroupToDelete(null)}
        title={t("groups.deleteTitle", { name: groupToDelete?.name ?? "" })}
        description={
          chatsToDelete ? t("groups.deleteBodyWithChats", { count: chatsToDelete }) : t("groups.deleteBody")
        }
        confirmLabel={t("groups.delete")}
        onConfirm={() => (groupToDelete ? onDeleteGroup?.(groupToDelete.id) : undefined)}
        // Offered only for what the group shows: with no chats in it both would do the same.
        alternative={
          chatsToDelete
            ? {
                label: t("groups.deleteWithChats"),
                onConfirm: () => (groupToDelete ? onDeleteGroup?.(groupToDelete.id, true) : undefined),
              }
            : undefined
        }
      />
    </motion.div>
  );
}
