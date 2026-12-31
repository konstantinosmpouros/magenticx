import * as React from "react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ConversationGroup } from "@/shared/lib/types";
import { returnFocusOnlyForKeyboard } from "@/shared/lib/focus-return";
import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { GroupNameField } from "@/features/chat/components/GroupNameField";
import { SectionAction, SidebarSection } from "@/features/chat/components/SidebarSection";
import { ROW_MENU_CONTENT, ROW_MENU_ICON, ROW_MENU_ITEM, ROW_MENU_ITEM_DESTRUCTIVE } from "@/features/chat/lib/rowMenu";

/** What an empty group shows in place of rows. */
export function EmptyGroupHint() {
  const { t } = useTranslation("chat");
  return (
    <p className="mr-1 rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
      {t("groups.dropHere")}
    </p>
  );
}

/**
 * One of the user's own groups: a section like Pinned, whose heading has a menu
 * to rename or delete it and is dragged (or moved with Alt and the arrows) to
 * put the groups in another order.
 */
export function SidebarGroupSection({
  group,
  open,
  isMenuOpen,
  isRenaming,
  isDropTarget,
  isLifted,
  onToggle,
  onMenuOpenChange,
  onStartRename,
  onRename,
  onEndRename,
  onDelete,
  onStep,
  children,
}: {
  group: ConversationGroup;
  open: boolean;
  isMenuOpen: boolean;
  isRenaming: boolean;
  isDropTarget: boolean;
  /** It is being dragged to another place. */
  isLifted: boolean;
  onToggle: () => void;
  onMenuOpenChange: (open: boolean) => void;
  onStartRename: () => void;
  onRename: (name: string) => void;
  onEndRename: () => void;
  /** Ask whether to delete it. */
  onDelete: () => void;
  /** Move it one place up (-1) or down (1). */
  onStep: (by: -1 | 1) => void;
  /** Its rows; nothing when it is empty. */
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["common", "chat"]);
  const touchMenuTrigger = useTouchMenuTrigger();
  const headingRef = React.useRef<HTMLButtonElement | null>(null);
  // Rename was picked: the menu's close leaves the focus to the name's field.
  const toFieldRef = React.useRef(false);
  return (
    <SidebarSection
      label={group.name}
      open={open}
      onToggle={onToggle}
      sectionId={group.id}
      isDropTarget={isDropTarget}
      className={cn(isLifted && "bg-popover shadow-lg ring-1 ring-border")}
      toggleProps={{
        ref: headingRef,
        "data-group-heading": group.id,
        "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
        onKeyDown: (event) => {
          if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          event.preventDefault();
          onStep(event.key === "ArrowUp" ? -1 : 1);
        },
      } as React.ComponentProps<"button">}
      heading={
        isRenaming ? (
          <GroupNameField
            initialName={group.name}
            onSave={onRename}
            onClose={(byKeyboard) => {
              onEndRename();
              if (byKeyboard) requestAnimationFrame(() => headingRef.current?.focus());
            }}
          />
        ) : undefined
      }
      action={
        <DropdownMenu open={isMenuOpen} onOpenChange={onMenuOpenChange}>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => onMenuOpenChange(!isMenuOpen))}>
            <SectionAction
              aria-label={t("chat:groups.options", { name: group.name })}
              className="group-focus-within/heading:opacity-100 group-hover/heading:opacity-100 data-[state=open]:opacity-100 [@media(hover:hover)]:opacity-0"
            >
              <MoreHorizontal size={14} aria-hidden />
            </SectionAction>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side="right"
            sideOffset={8}
            align="start"
            className={ROW_MENU_CONTENT}
            onCloseAutoFocus={(event) => {
              if (toFieldRef.current) event.preventDefault();
              else returnFocusOnlyForKeyboard(event);
              toFieldRef.current = false;
            }}
          >
            <DropdownMenuItem
              onSelect={() => {
                toFieldRef.current = true;
                onStartRename();
              }}
              className={ROW_MENU_ITEM}
            >
              <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>
                <Pencil size={16} />
              </div>
              <span>{t("actions.rename")}</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={onDelete} className={ROW_MENU_ITEM_DESTRUCTIVE}>
              <div className={cn(ROW_MENU_ICON, "text-destructive")}>
                <Trash2 size={16} />
              </div>
              <span>{t("chat:groups.delete")}</span>
            </DropdownMenuItem>
            <p className="px-2.5 pb-1 pl-[2.875rem] text-xs text-muted-foreground">{t("chat:groups.deleteNote")}</p>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    >
      {children || <EmptyGroupHint />}
    </SidebarSection>
  );
}
