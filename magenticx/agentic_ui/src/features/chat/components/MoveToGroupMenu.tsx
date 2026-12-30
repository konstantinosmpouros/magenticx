import * as React from "react";
import { Check, ChevronDown, Folder, FolderInput, FolderMinus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ConversationGroup } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useSidebar } from "@/shared/ui/sidebar";
import { ROW_MENU_CONTENT, ROW_MENU_ICON, ROW_MENU_ITEM, ROW_MENU_SEPARATOR } from "@/features/chat/lib/rowMenu";

/** A Radix menu's parts: the row's "⋯" and right-click menus pass their own (one cannot live in the other). */
export type RowMenuParts = {
  // Optional props, as Radix declares them, so both menus' parts fit.
  Item: React.ComponentType<{
    onSelect?: (event: Event) => void;
    className?: string;
    children?: React.ReactNode;
    role?: React.AriaRole;
    "aria-checked"?: React.AriaAttributes["aria-checked"];
    "aria-expanded"?: React.AriaAttributes["aria-expanded"];
  }>;
  Separator: React.ComponentType<{ className?: string }>;
  Sub: React.ComponentType<{ children?: React.ReactNode }>;
  SubTrigger: React.ComponentType<{ className?: string; children?: React.ReactNode }>;
  SubContent: React.ComponentType<{ className?: string; children?: React.ReactNode }>;
};

export type MoveToGroup = {
  groups: ConversationGroup[];
  /** The one it is in. */
  groupId: string | null;
  onMove: (groupId: string | null) => void;
  /** Name a new group, with this conversation in it. */
  onNew: () => void;
};

/**
 * "Move to group" in a conversation's menu: the user's groups with its own one
 * marked, the way out of it, and a new group. A submenu; on a phone, where one
 * has no room beside the menu, the same choices open in place.
 */
export function MoveToGroupMenu({
  parts: { Item, Separator, Sub, SubTrigger, SubContent },
  groups,
  groupId,
  onMove,
  onNew,
}: MoveToGroup & { parts: RowMenuParts }) {
  const { t } = useTranslation("chat");
  const { isMobile } = useSidebar();
  const [isOpen, setIsOpen] = React.useState(false);
  const icon = (glyph: React.ReactNode) => <div className={cn(ROW_MENU_ICON, "text-muted-foreground")}>{glyph}</div>;
  const isInOne = groups.some((group) => group.id === groupId);

  const label = (
    <>
      {icon(<FolderInput size={16} />)}
      <span>{t("groups.moveTo")}</span>
    </>
  );
  const choices = (
    <>
      {groups.map((group) => (
        <Item
          key={group.id}
          role="menuitemradio"
          aria-checked={group.id === groupId}
          onSelect={() => onMove(group.id)}
          className={ROW_MENU_ITEM}
        >
          {icon(<Folder size={16} />)}
          <span className="max-w-56 truncate">{group.name}</span>
          {group.id === groupId && <Check size={14} aria-hidden className="ml-auto shrink-0 text-primary" />}
        </Item>
      ))}
      {isInOne && (
        <Item onSelect={() => onMove(null)} className={ROW_MENU_ITEM}>
          {icon(<FolderMinus size={16} />)}
          <span>{t("groups.removeFrom")}</span>
        </Item>
      )}
      {groups.length > 0 && <Separator className={ROW_MENU_SEPARATOR} />}
      <Item onSelect={onNew} className={ROW_MENU_ITEM}>
        {icon(<Plus size={16} />)}
        <span>{t("groups.newFromMenu")}</span>
      </Item>
    </>
  );

  if (isMobile) {
    return (
      <>
        <Item
          aria-expanded={isOpen}
          onSelect={(event) => {
            event.preventDefault();
            setIsOpen((open) => !open);
          }}
          className={ROW_MENU_ITEM}
        >
          {label}
          <ChevronDown
            size={16}
            aria-hidden
            className={cn("ml-auto text-muted-foreground transition-transform duration-200", isOpen && "rotate-180")}
          />
        </Item>
        {isOpen && (
          <div className="ml-3 max-h-[40dvh] overflow-y-auto border-l border-border/60 pl-1.5">{choices}</div>
        )}
      </>
    );
  }
  return (
    <Sub>
      <SubTrigger className={cn(ROW_MENU_ITEM, "data-[state=open]:bg-muted")}>{label}</SubTrigger>
      <SubContent className={cn(ROW_MENU_CONTENT, "max-h-[60dvh] overflow-y-auto")}>{choices}</SubContent>
    </Sub>
  );
}
