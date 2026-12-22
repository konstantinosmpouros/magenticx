import { useEffect, useRef, useState, type RefObject } from "react";
import { Check, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { returnFocusOnlyForKeyboard } from "@/shared/lib/focus-return";
import type { ComposerMenuItem } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

/**
 * The composer's "+" menu, as in Claude in the browser: a compact rounded
 * popover above the button, one row per item — its Lucide icon, the label,
 * and on the right a shortcut hint, a check (a toggle that is on) or a
 * chevron (a submenu). Built on the shared Radix dropdown menu, so arrow
 * keys, Home/End, typeahead, Enter and Esc come from Radix; a finger opens it
 * on the tap's click (`useTouchMenuTrigger`) and it stays modal (see that
 * hook for why). The rows are data (`ComposerMenuItem`,
 * `features/chat/lib/composerMenu.ts`): this component only draws them.
 */
export function ComposerPlusMenu({
  items,
  composerRef,
  onOpenChange,
}: {
  items: ComposerMenuItem[];
  /** Where focus goes after a row that hands over to the text (Workflow, Commands). */
  composerRef: RefObject<HTMLTextAreaElement>;
  /** The menu opened or closed (the composer stays in two rows while it is open). */
  onOpenChange?: (open: boolean) => void;
}) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => onOpenChangeRef.current?.(open), [open]);
  const touchMenuTrigger = useTouchMenuTrigger();
  // Set by a row that hands focus to the composer, read when the menu closes.
  const focusComposerRef = useRef(false);

  const choose = (item: ComposerMenuItem) => {
    // A dimmed row that leads to its fix (Deep research → Plugins) leaves the chat: no composer focus.
    if (item.disabledReason && item.onFix) {
      item.onFix();
      return;
    }
    focusComposerRef.current = Boolean(item.focusComposer);
    item.onSelect();
  };

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setOpen((value) => !value))}>
            <button
              type="button"
              aria-label={t("composer.plus.trigger")}
              className="w-10 h-10 shrink-0 rounded-full hover:bg-[hsl(var(--hover-surface))] transition-smooth cursor-pointer flex items-center justify-center active:bg-[hsl(var(--hover-surface-strong))] active:scale-110 focus-visible:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:bg-[hsl(var(--hover-surface))] focus-ring"
            >
              <Plus
                // A plus is two thin strokes: 24px gives it the weight of the 20px icons beside it.
                size={24}
                aria-hidden
                className="text-muted-foreground active:text-foreground"
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" hidden={open}>
          <p>{t("composer.plus.trigger")}</p>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        aria-label={t("composer.plus.menu")}
        className="w-60 max-w-[calc(100vw-1.5rem)]"
        onCloseAutoFocus={(event) => {
          if (focusComposerRef.current) {
            focusComposerRef.current = false;
            event.preventDefault();
            // A textarea keeps its caret through a focus(), so a "/" just put
            // in by Commands stays where the caret is.
            composerRef.current?.focus({ preventScroll: true });
            return;
          }
          returnFocusOnlyForKeyboard(event);
        }}
      >
        {items.map((item) => (
          <MenuRow key={item.id} item={item} onChoose={choose} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Every row the same height on every screen (mobile keeps desktop density).
const ROW = "min-h-9 gap-2.5 rounded-lg px-2.5 py-1.5";

function RowBody({ item }: { item: ComposerMenuItem }) {
  const on = item.kind === "toggle" && item.checked;
  return (
    <>
      <item.icon
        aria-hidden
        className={cn("h-4 w-4 shrink-0", on ? "text-primary" : "text-muted-foreground")}
      />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", on && "font-medium text-primary")}>{item.label}</span>
        {item.disabledReason ? (
          <span
            className={cn(
              "block text-xs",
              // Its fix is a click away (Plugins): the reason reads as the way there.
              item.onFix ? "line-clamp-2 font-medium text-primary" : "truncate text-muted-foreground",
            )}
          >
            {item.disabledReason}
          </span>
        ) : null}
      </span>
    </>
  );
}

function MenuRow({
  item,
  onChoose,
}: {
  item: ComposerMenuItem;
  onChoose: (item: ComposerMenuItem) => void;
}) {
  const { t } = useTranslation("chat");
  const fixable = Boolean(item.disabledReason && item.onFix);
  const disabled = Boolean(item.disabledReason) && !fixable;
  const ariaLabel = fixable
    ? (item.fixAriaLabel ?? item.ariaLabel)
    : item.disabledReason
      ? t("composer.plus.unavailable", { label: item.ariaLabel, reason: item.disabledReason })
      : item.ariaLabel;

  if (item.kind === "submenu") {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger className={ROW} disabled={disabled} aria-label={ariaLabel}>
          <RowBody item={item} />
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="w-56">
          {(item.items ?? []).map((child) => (
            <MenuRow key={child.id} item={child} onChoose={onChoose} />
          ))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  // A row that leads to its fix is a link-like action, not a checkbox.
  const toggle = item.kind === "toggle" && !fixable;
  return (
    <DropdownMenuItem
      className={ROW}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-keyshortcuts={item.keyShortcuts}
      // A toggle is a checkbox row for assistive tech (Radix's own
      // CheckboxItem draws its check on the left, away from our icons).
      // Spread only for a toggle: an explicit `role={undefined}` would wipe
      // Radix's "menuitem".
      {...(toggle ? { role: "menuitemcheckbox", "aria-checked": Boolean(item.checked) } : {})}
      data-menu-item={item.id}
      onSelect={() => onChoose(item)}
    >
      <RowBody item={item} />
      {toggle ? (
        item.checked ? (
          <Check aria-hidden className="ml-auto h-4 w-4 shrink-0 text-primary" />
        ) : null
      ) : item.hint ? (
        <span
          aria-hidden
          className={cn(
            "ml-auto shrink-0 pl-3 text-xs text-muted-foreground",
            // A key combo means nothing on a touch screen without a keyboard.
            item.keyShortcuts && "[@media(pointer:coarse)]:hidden",
          )}
        >
          {item.hint}
        </span>
      ) : null}
    </DropdownMenuItem>
  );
}
