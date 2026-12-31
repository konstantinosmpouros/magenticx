import * as React from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { RADIX_MOTION } from "@/shared/lib/motion/panels";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { Loader } from "@/shared/ui/shadcn-io/loader";
import { SidebarMenuAction } from "@/shared/ui/sidebar";
import { ROW_MENU_CONTENT } from "@/features/chat/lib/rowMenu";

/**
 * What a conversation's row and a schedule's have in common besides the row
 * itself (`SidebarListRow`): the unread mark, the chevron over the nested ones,
 * and at the right the "⋯" menu or the spinner.
 */

const ACTION =
  "flex h-7 w-7 items-center justify-center rounded-lg text-muted-foreground hover:!bg-transparent hover:!text-muted-foreground active:!bg-transparent focus-visible:!bg-transparent focus-visible:text-foreground peer-data-[size=lg]/menu-button:!top-1/2 peer-data-[size=lg]/menu-button:-translate-y-1/2";

const stop = (event: React.SyntheticEvent) => event.stopPropagation();

/** Folds the conversations nested under the row. A span: the row is itself a button, and one cannot hold another. */
export function NestedToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const { t } = useTranslation("chat");
  const toggle = (event: React.SyntheticEvent) => {
    event.preventDefault();
    event.stopPropagation();
    onToggle();
  };
  return (
    <span
      role="button"
      tabIndex={0}
      data-sidebar="nested-toggle"
      aria-expanded={open}
      aria-label={open ? t("conversationRow.hideNested") : t("conversationRow.showNested")}
      onClick={toggle}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") toggle(event);
      }}
      className="touch-hit relative z-[1] [--touch-hit-w:32px] -my-1 -ml-2.5 flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:text-foreground focus-ring"
    >
      <ChevronDown
        aria-hidden
        className={cn("size-3.5 transition-transform duration-200 ease-out", !open && "-rotate-90")}
      />
    </span>
  );
}

export function UnreadMark() {
  const { t } = useTranslation("chat");
  return (
    <span
      data-unread
      className="relative z-[1] ml-auto size-2 shrink-0 rounded-full bg-primary motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-50 motion-safe:duration-200"
    >
      <span className="sr-only">{t("conversationRow.unread")}</span>
    </span>
  );
}

/** In the menu's place while an answer is on its way. */
export function RowSpinner({ label }: { label: string }) {
  return (
    <SidebarMenuAction
      aria-label={label}
      onClick={stop}
      onMouseDown={stop}
      onPointerDown={stop}
      className={ACTION}
    >
      <Loader size={14} />
    </SidebarMenuAction>
  );
}

/** The "⋯" and its menu; on a pointer it shows while the row is hovered, focused or its menu is open. */
export function RowActionsMenu({
  open,
  onOpenChange,
  onToggle,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("chat");
  // A finger opens the menu on the tap's click (see the hook).
  const touchMenuTrigger = useTouchMenuTrigger();
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild {...touchMenuTrigger(onToggle)}>
        <SidebarMenuAction
          aria-label={t("conversationRow.actions")}
          onClick={stop}
          onMouseDown={stop}
          onPointerDown={stop}
          showOnHover
          className={ACTION}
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
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
