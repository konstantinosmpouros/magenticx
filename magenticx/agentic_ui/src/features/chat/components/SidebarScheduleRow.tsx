import * as React from "react";
import { CalendarClock } from "lucide-react";
import { useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type { ScheduleActions, ScheduledTask } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/shared/ui/context-menu";
import { SidebarMenuItem } from "@/shared/ui/sidebar";
import { scheduleCadence, scheduleName, scheduleNextLine } from "@/features/automations/lib/rows";
import { isRunningTask } from "@/features/automations/lib/schedule";
import { scheduleMenu } from "@/features/automations/lib/scheduleMenu";
import { rowMotion } from "@/features/chat/lib/sidebarMotion";
import {
  ROW_MENU_CONTENT,
  ROW_MENU_ICON,
  ROW_MENU_ITEM,
  ROW_MENU_ITEM_DESTRUCTIVE,
  ROW_MENU_SEPARATOR,
} from "@/features/chat/lib/rowMenu";
import { CONTEXT_MENU_PARTS, DROPDOWN_PARTS } from "@/features/chat/lib/rowMenuParts";
import type { RowMenuParts } from "@/features/chat/components/MoveToGroupMenu";
import { MotionMenuItem, SidebarListRow, SidebarListRowTitle } from "@/features/chat/components/SidebarListRow";
import {
  NestedToggle,
  RowActionsMenu,
  RowSpinner,
  UnreadMark,
} from "@/features/chat/components/SidebarRowParts";

/** What the sidebar can do with a schedule, whichever row asks. */
export type SidebarScheduleActions = ScheduleActions & { open: (task: ScheduledTask) => void };

function ScheduleActionItems({
  task,
  actions,
  parts: { Item, Separator },
}: {
  task: ScheduledTask;
  actions: ScheduleActions;
  parts: RowMenuParts;
}) {
  return scheduleMenu(task, actions).map(({ id, label, icon: Icon, danger, onSelect }) => (
    <React.Fragment key={id}>
      {danger && <Separator className={ROW_MENU_SEPARATOR} />}
      <Item onSelect={onSelect} className={danger ? ROW_MENU_ITEM_DESTRUCTIVE : ROW_MENU_ITEM}>
        <div className={cn(ROW_MENU_ICON, danger ? "text-destructive" : "text-muted-foreground")}>
          <Icon size={16} />
        </div>
        <span>{label}</span>
      </Item>
    </React.Fragment>
  ));
}

/**
 * A schedule in the sidebar: a conversation's row (`ConversationRow`), which
 * leads to the chat of its latest run. A clock says what it is, at the right,
 * where the "⋯" takes its place while the row is pointed at or focused, or its
 * menu is open; on a touch screen the "⋯" is always there, as on every row.
 */
function SidebarScheduleRowImpl({
  task,
  rowId,
  isActive,
  isUnread,
  nestedOpen,
  onToggleNested,
  index,
  isActionMenuOpen,
  isContextMenuOpen,
  contextMenuEpoch,
  onActionMenuOpenChange,
  onActionMenuToggle,
  onContextMenuOpenChange,
  actions,
  virtualOffset,
  measureRef,
}: {
  task: ScheduledTask;
  /** Its id among the sidebar's rows. */
  rowId: string;
  isActive: boolean;
  /** Its latest chat has news, or a nested one that is folded away. */
  isUnread: boolean;
  /** Whether its nested conversations show; absent when it has none. */
  nestedOpen?: boolean;
  onToggleNested: (rowId: string) => void;
  index: number;
  isActionMenuOpen: boolean;
  isContextMenuOpen: boolean;
  contextMenuEpoch: number;
  onActionMenuOpenChange: (rowId: string, open: boolean) => void;
  onActionMenuToggle: (rowId: string) => void;
  onContextMenuOpenChange: (rowId: string, open: boolean) => void;
  actions: SidebarScheduleActions;
  virtualOffset?: number;
  measureRef?: (element: Element | null) => void;
}) {
  const reduceMotion = useReducedMotion();
  const { t } = useTranslation("chat");
  const name = scheduleName(task);
  // As on a conversation: no menu while an answer is on its way, and the mark comes with the answer.
  const isBusy = isRunningTask(task);
  const showsUnread = isUnread && !isBusy;
  const content = (
    <ContextMenu key={contextMenuEpoch} onOpenChange={(isOpen) => onContextMenuOpenChange(rowId, isOpen)}>
      <ContextMenuTrigger asChild disabled={isBusy}>
        <div className="contents">
          <SidebarListRow
            isActive={isActive}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              isContextMenuOpen && "bg-[hsl(var(--hover-surface))] text-foreground",
              showsUnread && "font-medium text-foreground",
            )}
            onClick={() => actions.open(task)}
            tooltip={{
              children: (
                <div className="flex max-w-xs flex-col gap-0.5">
                  <span className="line-clamp-2 text-sm font-medium">{name}</span>
                  <span className="text-xs leading-snug text-muted-foreground">
                    {`${scheduleCadence(task)} · ${scheduleNextLine(task, new Date())}`}
                  </span>
                </div>
              ),
            }}
          >
            <SidebarListRowTitle>{name}</SidebarListRowTitle>
            <span className="sr-only">
              {t(task.status === "paused" ? "sidebar.schedulePaused" : "sidebar.schedule")}
            </span>
            {nestedOpen !== undefined && <NestedToggle open={nestedOpen} onToggle={() => onToggleNested(rowId)} />}
            {showsUnread && <UnreadMark />}
          </SidebarListRow>
          {isBusy ? (
            <RowSpinner label={t("conversationRow.streaming")} />
          ) : (
            <>
              <span
                aria-hidden
                data-testid="sidebar-schedule-icon"
                className={cn(
                  "pointer-events-none absolute right-1 top-1/2 z-[1] flex size-7 -translate-y-1/2 items-center justify-center text-muted-foreground/70 opacity-0 transition-opacity duration-150 motion-reduce:transition-none",
                  // Shown exactly where the "⋯" hides (SidebarMenuAction's `showOnHover`).
                  !isActionMenuOpen &&
                    "group-focus-within/menu-item:opacity-0 group-hover/menu-item:opacity-0 md:[@media(hover:hover)]:opacity-100",
                )}
              >
                <CalendarClock className="size-3.5" />
              </span>
              <RowActionsMenu
                open={isActionMenuOpen}
                onOpenChange={(isOpen) => onActionMenuOpenChange(rowId, isOpen)}
                onToggle={() => onActionMenuToggle(rowId)}
              >
                <ScheduleActionItems task={task} actions={actions} parts={DROPDOWN_PARTS} />
              </RowActionsMenu>
            </>
          )}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={ROW_MENU_CONTENT} aria-label={t("conversationRow.actionsFor", { title: name })}>
        <ScheduleActionItems task={task} actions={actions} parts={CONTEXT_MENU_PARTS} />
      </ContextMenuContent>
    </ContextMenu>
  );
  if (virtualOffset !== undefined) {
    return (
      <SidebarMenuItem
        ref={measureRef}
        data-index={index}
        data-schedule-id={task.id}
        style={{ position: "absolute", top: 0, left: 0, width: "100%", transform: `translateY(${virtualOffset}px)` }}
      >
        {content}
      </SidebarMenuItem>
    );
  }
  return (
    <MotionMenuItem data-motion="row" data-schedule-id={task.id} {...rowMotion(reduceMotion, index)}>
      {content}
    </MotionMenuItem>
  );
}

export const SidebarScheduleRow = React.memo(SidebarScheduleRowImpl);
