import * as React from "react";
import {
  Archive,
  ArrowRight,
  ChevronDown,
  Flag,
  Mail,
  MailOpen,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type { ConversationGroup, ConversationSummary } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Loader } from "@/shared/ui/shadcn-io/loader";
import { SidebarMenuAction, SidebarMenuItem } from "@/shared/ui/sidebar";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/shared/ui/context-menu";
import { DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/shared/ui/dropdown-menu";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import { rowMotion } from "@/features/chat/lib/sidebarMotion";
import {
  ROW_MENU_CONTENT,
  ROW_MENU_ICON,
  ROW_MENU_ITEM,
  ROW_MENU_ITEM_DESTRUCTIVE,
  ROW_MENU_SEPARATOR,
} from "@/features/chat/lib/rowMenu";
import { MoveToGroupMenu, type MoveToGroup, type RowMenuParts } from "@/features/chat/components/MoveToGroupMenu";
import {
  MotionMenuItem,
  SidebarListRow,
  SidebarListRowTitle,
} from "@/features/chat/components/SidebarListRow";

/**
 * One conversation in the sidebar (Pinned, a group and Recent): its title, the rename
 * field in place, the "⋯" menu, the right-click menu with the same actions,
 * and the spinner while it runs. A conversation with others nested under it
 * (`/btw`) has a chevron after its title that folds them; a nested one is
 * indented, on a curved line from its parent.
 *
 * Split out of ChatSidebar and memoized for plan 45 (Phase 6): with hundreds
 * of chats a section's list is virtualized, and every scroll that moves the
 * window re-renders the list — a row whose props did not change (all
 * primitives or stable callbacks) now skips it. The props say which row is
 * active, being renamed or has a menu open as booleans, and only the row
 * being renamed receives the rename draft, so a keystroke re-renders one row.
 */

/** Which part of a row held focus when it unmounted, to give it back on remount. */
export type RowFocusHandoff = { id: string; part: string };

const DROPDOWN_PARTS: RowMenuParts = {
  Item: DropdownMenu.Item,
  Separator: DropdownMenu.Separator,
  Sub: DropdownMenu.Sub,
  SubTrigger: DropdownMenuSubTrigger,
  SubContent: DropdownMenuSubContent,
};
const CONTEXT_MENU_PARTS: RowMenuParts = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
  Sub: ContextMenuSub,
  SubTrigger: ContextMenuSubTrigger,
  SubContent: ContextMenuSubContent,
};

/**
 * A conversation's actions, rendered by both its row's "⋯" menu and its
 * right-click menu so the two never drift apart. Each menu passes its own
 * Radix parts (a dropdown item cannot live in a context menu).
 */
function ConversationActionItems({
  isPinned,
  isUnread,
  isReported,
  parts,
  onRename,
  onTogglePin,
  moveToGroup,
  onToggleUnread,
  onArchive,
  onReport,
  onDelete,
}: {
  isPinned: boolean;
  isUnread: boolean;
  isReported: boolean;
  parts: RowMenuParts;
  onRename: () => void;
  /** Absent on a nested conversation: it sits under its parent, wherever that is. */
  onTogglePin?: () => void;
  /** Absent on a nested conversation, for the same reason. */
  moveToGroup?: MoveToGroup;
  onToggleUnread: () => void;
  onArchive: () => void;
  onReport: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation(["common", "chat"]);
  const { Item, Separator } = parts;
  return (
    <>
      <Item onSelect={onRename} className={ROW_MENU_ITEM}>
        <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
          <Pencil size={16} />
        </div>
        <span>{t("actions.rename")}</span>
      </Item>
      {onTogglePin && (
        <Item onSelect={onTogglePin} className={ROW_MENU_ITEM}>
          <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
            {isPinned ? <PinOff size={16} /> : <Pin size={16} />}
          </div>
          <span>{isPinned ? t("actions.unpin") : t("actions.pin")}</span>
        </Item>
      )}
      {moveToGroup && <MoveToGroupMenu parts={parts} {...moveToGroup} />}
      <Item onSelect={onToggleUnread} className={ROW_MENU_ITEM}>
        <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
          {isUnread ? <MailOpen size={16} /> : <Mail size={16} />}
        </div>
        <span>{isUnread ? t("chat:conversationRow.markRead") : t("chat:conversationRow.markUnread")}</span>
      </Item>
      <Item onSelect={onArchive} className={ROW_MENU_ITEM}>
        <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
          <Archive size={16} />
        </div>
        <span>{t("actions.archive")}</span>
      </Item>
      {!isReported && (
        <Item onSelect={onReport} className={ROW_MENU_ITEM}>
          <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
            <Flag size={16} />
          </div>
          <span>{t("actions.report")}</span>
        </Item>
      )}
      <Separator className={ROW_MENU_SEPARATOR} />
      <Item onSelect={onDelete} className={ROW_MENU_ITEM_DESTRUCTIVE}>
        <div className={cn(ROW_MENU_ICON, "text-destructive")}>
          <Trash2 size={16} />
        </div>
        <span>{t("actions.delete")}</span>
      </Item>
    </>
  );
}

/**
 * The line from the parent to a nested row: down the side and round into it, and
 * on down when another nested row follows. In the row's own box, so it needs no
 * measuring and works in the virtualized list.
 */
function NestedLine({ isLast }: { isLast: boolean }) {
  return (
    <span aria-hidden data-nested-line={isLast ? "last" : "middle"} className="pointer-events-none absolute inset-y-0 left-[14px] w-3">
      <span className="absolute left-0 top-0 h-1/2 w-full rounded-bl-lg border-b-[1.5px] border-l-[1.5px] border-border" />
      {!isLast && <span className="absolute inset-y-0 left-0 border-l-[1.5px] border-border" />}
    </span>
  );
}

type ConversationRowProps = {
  conversation: ConversationSummary;
  /** The user's own groups, for "Move to group". */
  groups: ConversationGroup[];
  /** Whether its nested conversations show; absent when it has none. */
  nestedOpen?: boolean;
  /** One of its folded-away nested conversations is unread: the row wears the mark for it. */
  hasUnreadNested?: boolean;
  onToggleNested: (conversationId: string) => void;
  /** Its place under its parent, for a nested conversation. */
  nestedPlace?: "middle" | "last";
  /** Its place in its list: the entrance stagger, and `data-index` when virtualized. */
  index: number;
  isActive: boolean;
  isRenaming: boolean;
  isActionMenuOpen: boolean;
  isContextMenuOpen: boolean;
  /** Bumped by the sidebar to remount (and so close) every right-click menu. */
  contextMenuEpoch: number;
  /** The rename field's text: "" on every row but the one being renamed. */
  renameDraft: string;
  isSubmittingRename: boolean;
  /**
   * Set on a virtualized list: the row's offset in px. The row is then placed
   * absolutely and does not animate (no entrance, slide or exit), since its
   * mount and unmount follow the scroll.
   */
  virtualOffset?: number;
  /** The virtualizer's measuring ref (virtualized list only). */
  measureRef?: (element: Element | null) => void;
  renameInputRef: React.MutableRefObject<HTMLTextAreaElement | null>;
  renameContainerRef: React.MutableRefObject<HTMLDivElement | null>;
  /** Shared by every row: hands focus to the same chat's row when it remounts. */
  focusHandoffRef: React.MutableRefObject<RowFocusHandoff | null>;
  onSelect: (conversation: ConversationSummary) => void;
  onStartRename: (conversationId: string, currentTitle: string) => void;
  onRenameDraftChange: (value: string) => void;
  onSubmitRename: () => void | Promise<void>;
  onCancelRename: () => void;
  onActionMenuOpenChange: (conversationId: string, open: boolean) => void;
  onActionMenuToggle: (conversationId: string) => void;
  onContextMenuOpenChange: (conversationId: string, open: boolean) => void;
  onTogglePin?: (conversation: ConversationSummary) => void;
  /** Put it in a group, or (null) back in Recent. */
  onMoveToGroup?: (conversation: ConversationSummary, groupId: string | null) => void;
  /** Name a new group with it in. */
  onNewGroup: (conversation: ConversationSummary) => void;
  onToggleUnread?: (conversation: ConversationSummary) => void;
  onArchive?: (conversationId: string) => void;
  onReport?: (conversationId: string) => void;
  onDelete: (conversationId: string) => void;
  /** Warm the conversation's data on hover or focus (plan 45, Phase 5). */
  onPrefetch?: (conversationId: string) => void;
};

function ConversationRowImpl({
  conversation,
  groups,
  nestedOpen,
  hasUnreadNested = false,
  onToggleNested,
  nestedPlace,
  index,
  isActive,
  isRenaming,
  isActionMenuOpen,
  isContextMenuOpen,
  contextMenuEpoch,
  renameDraft,
  isSubmittingRename,
  virtualOffset,
  measureRef,
  renameInputRef,
  renameContainerRef,
  focusHandoffRef,
  onSelect,
  onStartRename,
  onRenameDraftChange,
  onSubmitRename,
  onCancelRename,
  onActionMenuOpenChange,
  onActionMenuToggle,
  onContextMenuOpenChange,
  onTogglePin,
  onMoveToGroup,
  onNewGroup,
  onToggleUnread,
  onArchive,
  onReport,
  onDelete,
  onPrefetch,
}: ConversationRowProps) {
  const reduceMotion = useReducedMotion();
  const { t } = useTranslation("chat");
  // A finger opens the "⋯" menu on the tap's click (see the hook).
  const touchMenuTrigger = useTouchMenuTrigger();
  // Set when Rename or New group is picked from the right-click menu: its close
  // must not hand focus back, or it would pull focus out of the name's field.
  const contextFieldRef = React.useRef(false);
  const itemRef = React.useRef<HTMLLIElement | null>(null);
  const setItemRef = React.useCallback(
    (element: HTMLLIElement | null) => {
      itemRef.current = element;
      measureRef?.(element);
    },
    [measureRef],
  );

  // Focus survives a remount of the row: a section's list switching between its
  // animated and virtualized forms (plan 45) mounts every row afresh. A layout
  // cleanup runs before React removes the row's DOM, so the focused part is
  // still known here; the remounted row takes it back in the same commit.
  React.useLayoutEffect(() => {
    const item = itemRef.current;
    const handoff = focusHandoffRef.current;
    if (item && handoff?.id === conversation.id) {
      focusHandoffRef.current = null;
      const target =
        handoff.part === "rename"
          ? item.querySelector<HTMLElement>("textarea")
          : item.querySelector<HTMLElement>(`[data-sidebar="${handoff.part}"]`);
      target?.focus({ preventScroll: true });
    }
    return () => {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (!item || !active || !item.contains(active)) return;
      const part =
        active.tagName === "TEXTAREA"
          ? "rename"
          : (active.closest("[data-sidebar]")?.getAttribute("data-sidebar") ?? "menu-button");
      const record = { id: conversation.id, part };
      focusHandoffRef.current = record;
      // Only good for the commit that unmounted the row: a mount later on
      // (the chat scrolled back into view, say) must not grab focus.
      requestAnimationFrame(() => {
        if (focusHandoffRef.current === record) focusHandoffRef.current = null;
      });
    };
  }, [conversation.id, focusHandoffRef]);

  const agent = conversation.agent;
  const rawTitle = typeof conversation.title === "string" ? conversation.title.trim() : "";
  const lastMessage = (conversation.lastMessage ?? "").trim();
  const fallbackTitle = lastMessage || agent?.name || t("conversationRow.untitled");
  const resolvedTitle = rawTitle || fallbackTitle;
  const canSubmitRename = renameDraft.trim().length > 0;
  // A busy row shows a spinner instead of its "⋯" menu; the right-click menu
  // follows it, so a running chat cannot be deleted or archived from either.
  const isBusy = Boolean(conversation.isStreaming || conversation.hasActiveTasks);
  // A busy row has its spinner; the mark comes when the answer is there.
  const showsUnread = !isBusy && (Boolean(conversation.isUnread) || hasUnreadNested);
  const actionItemProps = {
    isPinned: Boolean(conversation.isPinned),
    isUnread: Boolean(conversation.isUnread),
    isReported: Boolean(conversation.isReported),
    onRename: () => onStartRename(conversation.id, resolvedTitle),
    onTogglePin: nestedPlace ? undefined : () => onTogglePin?.(conversation),
    moveToGroup: nestedPlace
      ? undefined
      : {
          groups,
          groupId: conversation.groupId ?? null,
          onMove: (groupId: string | null) => onMoveToGroup?.(conversation, groupId),
          onNew: () => onNewGroup(conversation),
        },
    onToggleUnread: () => onToggleUnread?.(conversation),
    onArchive: () => onArchive?.(conversation.id),
    onReport: () => onReport?.(conversation.id),
    onDelete: () => onDelete(conversation.id),
  };
  const prefetch = onPrefetch ? () => onPrefetch(conversation.id) : undefined;
  const toggleNested = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onToggleNested(conversation.id);
  };

  const content = (
    <ContextMenu
      key={contextMenuEpoch}
      onOpenChange={(isOpen) => onContextMenuOpenChange(conversation.id, isOpen)}
    >
      {/* `contents`: the wrapper adds no box, so the row and its "⋯" stay
          siblings (the action is placed by `peer-*` on the row). Disabled
          while renaming, so the rename field keeps the browser's own menu. */}
      <ContextMenuTrigger asChild disabled={isRenaming || isBusy}>
        <div className="contents">
          <SidebarListRow
            isActive={isActive}
            className={cn(
              isContextMenuOpen && "bg-[hsl(var(--hover-surface))] text-foreground",
              showsUnread && "font-medium text-foreground",
            )}
            onClick={(event) => {
              if (isRenaming) {
                event.stopPropagation();
                return;
              }
              onSelect(conversation);
            }}
            tooltip={{
              children: (
                <div className="flex max-w-xs flex-col gap-0.5">
                  <span className="text-sm font-medium">{resolvedTitle}</span>
                  {lastMessage && (
                    <span
                      className="text-xs text-muted-foreground leading-snug"
                      style={{
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {lastMessage}
                    </span>
                  )}
                </div>
              ),
            }}
          >
            {isRenaming ? (
              <div
                ref={renameContainerRef}
                className="relative z-[1] flex w-full items-center gap-2 rounded-xl border border-border/60 bg-background/80 px-2 py-1"
                onClick={(event) => event.stopPropagation()}
              >
                <textarea
                  ref={renameInputRef}
                  rows={1}
                  value={renameDraft}
                  onChange={(event) => onRenameDraftChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void onSubmitRename();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      onCancelRename();
                    }
                  }}
                  className="h-5 min-h-[1.25rem] w-full resize-none overflow-hidden border-none bg-transparent px-1 py-0 text-sm font-medium leading-5 text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-0"
                  placeholder={t("conversationRow.renamePlaceholder")}
                  spellCheck={false}
                />
                <button
                  type="button"
                  aria-label={t("conversationRow.confirmRename")}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    void onSubmitRename();
                  }}
                  disabled={!canSubmitRename || isSubmittingRename}
                  className="grid size-7 flex-shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-md transition hover:opacity-90 focus-ring disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSubmittingRename ? (
                    <Loader size={14} className="text-primary-foreground" />
                  ) : (
                    <ArrowRight className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            ) : (
              <>
                {/* A pinned chat (the Pinned section) wears the pin in front. */}
                {conversation.isPinned ? (
                  <Pin aria-hidden className="relative z-[1] !size-3 shrink-0 text-muted-foreground/80" />
                ) : null}
                <SidebarListRowTitle>{resolvedTitle}</SidebarListRowTitle>
                {/* A span: the row is itself a button, and one cannot hold another. */}
                {nestedOpen !== undefined && (
                  <span
                    role="button"
                    tabIndex={0}
                    data-sidebar="nested-toggle"
                    aria-expanded={nestedOpen}
                    aria-label={nestedOpen ? t("conversationRow.hideNested") : t("conversationRow.showNested")}
                    onClick={toggleNested}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") toggleNested(event);
                    }}
                    className="touch-hit relative z-[1] [--touch-hit-w:32px] -my-1 -ml-2.5 flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-ring"
                  >
                    <ChevronDown
                      aria-hidden
                      className={cn("size-3.5 transition-transform duration-200 ease-out", !nestedOpen && "-rotate-90")}
                    />
                  </span>
                )}
                {showsUnread && (
                  <span
                    data-unread
                    className="relative z-[1] ml-auto size-2 shrink-0 rounded-full bg-primary motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-50 motion-safe:duration-200"
                  >
                    <span className="sr-only">{t("conversationRow.unread")}</span>
                  </span>
                )}
              </>
            )}
          </SidebarListRow>
          {!isRenaming &&
            (isBusy ? (
              <SidebarMenuAction
                aria-label={
                  conversation.isStreaming
                    ? t("conversationRow.streaming")
                    : t("conversationRow.background")
                }
                onClick={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:!bg-transparent hover:!text-muted-foreground active:!bg-transparent focus-visible:!bg-transparent focus-visible:text-foreground peer-data-[size=lg]/menu-button:!top-1/2 peer-data-[size=lg]/menu-button:-translate-y-1/2"
              >
                <Loader size={14} />
              </SidebarMenuAction>
            ) : (
              <DropdownMenu.Root
                open={isActionMenuOpen}
                onOpenChange={(isOpen) => onActionMenuOpenChange(conversation.id, isOpen)}
              >
                <DropdownMenu.Trigger
                  asChild
                  {...touchMenuTrigger(() => onActionMenuToggle(conversation.id))}
                >
                  <SidebarMenuAction
                    aria-label={t("conversationRow.actions")}
                    onClick={(event) => event.stopPropagation()}
                    onMouseDown={(event) => event.stopPropagation()}
                    onPointerDown={(event) => event.stopPropagation()}
                    showOnHover
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:!bg-transparent hover:!text-muted-foreground active:!bg-transparent focus-visible:!bg-transparent focus-visible:text-foreground peer-data-[size=lg]/menu-button:!top-1/2 peer-data-[size=lg]/menu-button:-translate-y-1/2"
                  >
                    <MoreHorizontal size={14} />
                  </SidebarMenuAction>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    side="right"
                    sideOffset={8}
                    align="end"
                    className={`${ROW_MENU_CONTENT} origin-[--radix-dropdown-menu-content-transform-origin] ${RADIX_MOTION.popover}`}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                  >
                    <ConversationActionItems {...actionItemProps} parts={DROPDOWN_PARTS} />
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            ))}
        </div>
      </ContextMenuTrigger>
      {/* The same actions on right-click, opened at the pointer. */}
      <ContextMenuContent
        className={ROW_MENU_CONTENT}
        aria-label={t("conversationRow.actionsFor", { title: resolvedTitle })}
        onCloseAutoFocus={(event) => {
          // After Rename or New group the field takes focus; otherwise focus goes back
          // where it was, which keeps the menu usable from the keyboard.
          if (contextFieldRef.current) {
            contextFieldRef.current = false;
            event.preventDefault();
          }
        }}
      >
        <ConversationActionItems
          {...actionItemProps}
          onRename={() => {
            contextFieldRef.current = true;
            actionItemProps.onRename();
          }}
          moveToGroup={
            actionItemProps.moveToGroup && {
              ...actionItemProps.moveToGroup,
              onNew: () => {
                contextFieldRef.current = true;
                onNewGroup(conversation);
              },
            }
          }
          parts={CONTEXT_MENU_PARTS}
        />
      </ContextMenuContent>
    </ContextMenu>
  );

  const line = nestedPlace && <NestedLine isLast={nestedPlace === "last"} />;
  const indent = nestedPlace && "pl-[26px]";
  if (virtualOffset !== undefined) {
    return (
      <SidebarMenuItem
        ref={setItemRef}
        className={indent}
        data-index={index}
        data-conversation-id={conversation.id}
        onPointerEnter={prefetch}
        onFocus={prefetch}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          transform: `translateY(${virtualOffset}px)`,
        }}
      >
        {line}
        {content}
      </SidebarMenuItem>
    );
  }
  return (
    <MotionMenuItem
      ref={setItemRef}
      className={indent}
      data-motion="row"
      data-conversation-id={conversation.id}
      onPointerEnter={prefetch}
      onFocus={prefetch}
      {...rowMotion(reduceMotion, index)}
    >
      {line}
      {content}
    </MotionMenuItem>
  );
}

export const ConversationRow = React.memo(ConversationRowImpl);
