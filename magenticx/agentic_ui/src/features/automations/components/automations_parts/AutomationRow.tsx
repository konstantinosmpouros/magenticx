/**
 * The Automations page's list chrome, one anatomy for both tabs (plan 50
 * R1): a bordered, rounded list; each row an icon tile, the name over a
 * description and one meta line, then on the right the status chip
 * (`RowStatusChip`), a quick action where the row has one and a ⋯ menu (a
 * sheet on a phone). A schedule's and a workflow's row (ScheduleRow,
 * WorkflowRow) only fill these slots.
 *
 * Written here rather than taken from shadcn: shadcn ships no list-row
 * component, and the row's pieces are already shadcn/Radix (DropdownMenu,
 * Tooltip) — this file only lays them out.
 */
import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Loader2, MoreHorizontal, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AutomationKind, AutomationMetaPart, AutomationRowAction } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { ROW_ICON_BUTTON } from "@/features/automations/lib/styles";
import { useCardLayoutDependency } from "@/features/automations/hooks/useCardLayoutWindow";
import { useRowActionSheet } from "@/features/automations/hooks/useRowActionSheet";

/** The bordered list that holds a tab's rows. Its layout animates only after a user change. */
export function AutomationList({
  label,
  reduceMotion,
  children,
}: {
  label: string;
  reduceMotion: boolean;
  children: React.ReactNode;
}) {
  const layoutDependency = useCardLayoutDependency();
  return (
    <motion.ul
      aria-label={label}
      layout={reduceMotion ? false : "position"}
      layoutDependency={layoutDependency}
      className="relative overflow-hidden rounded-[1.4rem] border border-border bg-card"
    >
      <AnimatePresence mode="popLayout" initial>
        {children}
      </AnimatePresence>
    </motion.ul>
  );
}

export type AutomationRowFrameProps = {
  kind: AutomationKind;
  index: number;
  reduceMotion: boolean;
  /** Just created: the row scrolls itself into view and pulses once. */
  highlighted?: boolean;
  children: React.ReactNode;
};

/**
 * One row's frame: the staggered entrance (a short rise and fade, 45ms
 * apart), the quick exit, the hover fill and the just-created pulse. Motion
 * is transform and opacity only; reduced motion keeps a plain fade.
 */
export const AutomationRowFrame = React.forwardRef<HTMLLIElement, AutomationRowFrameProps>(
  function AutomationRowFrame({ kind, index, reduceMotion, highlighted, children }, ref) {
    const innerRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
      if (!highlighted) return;
      // `nearest`: no jump when the row is already on screen.
      innerRef.current?.scrollIntoView?.({
        block: "nearest",
        behavior: reduceMotion ? "auto" : "smooth",
      });
    }, [highlighted, reduceMotion]);
    const delay = Math.min(index * 0.045, 0.3);
    const layoutDependency = useCardLayoutDependency();

    return (
      <motion.li
        ref={ref}
        layout={reduceMotion ? false : "position"}
        layoutDependency={layoutDependency}
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={
          reduceMotion
            ? { opacity: 0, transition: { duration: 0 } }
            : { opacity: 0, transition: { duration: 0.16, ease: "easeIn" } }
        }
        transition={
          reduceMotion
            ? { duration: 0 }
            : {
                opacity: { duration: 0.26, delay },
                y: { duration: 0.3, ease: EASE_ENTER, delay },
                layout: { type: "spring", stiffness: 520, damping: 42, mass: 0.8 },
              }
        }
        data-testid="automation-row"
        data-automation-kind={kind}
        className="border-t border-border/60 first:border-t-0"
      >
        <div
          ref={innerRef}
          className="group/row relative flex items-center gap-3 px-3.5 py-3 transition-colors duration-150 [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] sm:gap-3.5 sm:px-5"
        >
          {highlighted ? (
            // The "just created" pulse: one ring that fades in and out (opacity
            // only). Reduced motion gets no pulse; the scroll alone lands it.
            <motion.span
              aria-hidden
              data-testid="automation-row-pulse"
              className="pointer-events-none absolute inset-0 z-[2] ring-2 ring-inset ring-primary/60"
              initial={{ opacity: 0 }}
              animate={reduceMotion ? { opacity: 0 } : { opacity: [0, 1, 0] }}
              transition={reduceMotion ? { duration: 0 } : { duration: 1.1, ease: "easeOut" }}
            />
          ) : null}
          {children}
        </div>
      </motion.li>
    );
  },
);

/** The row's icon tile. Hidden on phones, where the name needs the width. */
export function RowIconTile({ icon: Icon }: { icon: React.ComponentType<{ className?: string }> }) {
  return (
    <span className="hidden h-9 w-9 flex-shrink-0 items-center justify-center rounded-[10px] bg-muted text-muted-foreground sm:flex">
      <Icon className="h-[17px] w-[17px]" aria-hidden />
    </span>
  );
}

/**
 * The name, the description, then the meta line (the status chip sits on the
 * row's right since plan 50, `RowStatusChip`). The name is the row's main button:
 * its hit area stretches over the whole row (`after:inset-0`), so a click
 * anywhere opens it while the row's own buttons, lifted above it, stay theirs.
 * `badge` sits after the name (a workflow's "Unpublished changes").
 */
export function RowBody({
  name,
  description,
  meta,
  metaTestId,
  badge,
  onOpen,
}: {
  name: string;
  description?: string | null;
  meta: AutomationMetaPart[];
  metaTestId?: string;
  badge?: React.ReactNode;
  onOpen: () => void;
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpen}
          title={name}
          className="min-w-0 truncate rounded-md text-left text-sm font-semibold text-foreground focus-ring after:absolute after:inset-0 after:content-['']"
        >
          {name}
        </button>
        {badge}
      </div>
      {description ? (
        <p className="mt-0.5 truncate text-[13px] text-foreground/80" title={description}>
          {description}
        </p>
      ) : null}
      {meta.length ? (
        <p className="mt-0.5 truncate text-xs text-muted-foreground" data-testid={metaTestId}>
          {meta.map((part, i) => (
            <React.Fragment key={`${i}-${part.text}`}>
              {i > 0 ? <span aria-hidden> · </span> : null}
              <span className={part.danger ? "text-destructive" : undefined} title={part.title}>
                {part.text}
              </span>
            </React.Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A row's quick action beside its ⋯ (a workflow's Run): a quiet icon button
 * with a tooltip, desktop only — on a phone the same action is first in the
 * ⋯ sheet, so the row keeps one label (its status). Spins while its request
 * is in flight.
 */
export function RowQuickAction({
  label,
  tooltip,
  icon: Icon,
  busy,
  disabled = false,
  onClick,
}: {
  label: string;
  tooltip: string;
  icon: LucideIcon;
  busy?: boolean;
  /** Off (e.g. a workflow not live yet): the tooltip says why. */
  disabled?: boolean;
  onClick: () => void;
}) {
  const { t } = useTranslation("automations");
  const button = (
    <button
      type="button"
      aria-label={disabled ? t("actions.disabledLabel", { label, reason: tooltip }) : label}
      onClick={onClick}
      disabled={busy || disabled}
      tabIndex={disabled ? -1 : undefined}
      className={cn(ROW_ICON_BUTTON, "relative z-10 disabled:pointer-events-none disabled:opacity-40", !disabled && "max-sm:hidden")}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Icon className="h-4 w-4" aria-hidden />}
    </button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* A disabled button takes no pointer: the span carries the tooltip. */}
        {disabled ? (
          <span tabIndex={0} className="relative z-10 flex-shrink-0 rounded-lg focus-ring max-sm:hidden">
            {button}
          </span>
        ) : (
          button
        )}
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The row's ⋯ menu with its actions; a destructive one sits last, after a
 * separator. On desktop a modal dropdown, opened on a tap's click
 * (useTouchMenuTrigger) like the app's other row menus; on a phone the page's
 * action sheet (`RowActionSheetProvider`), with its drag handle.
 */
export function RowMenu({ name, actions }: { name: string; actions: AutomationRowAction[] }) {
  const { t } = useTranslation("automations");
  const [open, setOpen] = React.useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const phone = useIsMobile();
  const openSheet = useRowActionSheet();
  if (phone && openSheet) {
    return (
      <button
        type="button"
        aria-label={t("row.more", { name })}
        aria-haspopup="dialog"
        onClick={() => openSheet({ title: name, actions })}
        className={cn(ROW_ICON_BUTTON, "relative z-10")}
      >
        <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden />
      </button>
    );
  }
  const plain = actions.filter((action) => !action.danger);
  const danger = actions.filter((action) => action.danger);
  const item = (action: AutomationRowAction) => {
    const Icon = action.icon;
    return (
      <DropdownMenuItem
        key={action.id}
        disabled={action.disabled}
        onSelect={action.onSelect}
        className={cn(
          "gap-2.5 rounded-lg px-2.5 py-2 text-[13px] [@media(pointer:coarse)]:min-h-11",
          action.danger && "text-destructive focus:bg-destructive/10 focus:text-destructive",
        )}
      >
        <Icon className="h-4 w-4" aria-hidden />
        {action.label}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setOpen((value) => !value))}>
        <button
          type="button"
          aria-label={t("row.more", { name })}
          className={cn(ROW_ICON_BUTTON, "relative z-10")}
        >
          <MoreHorizontal className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[12rem] rounded-xl p-1">
        {plain.map(item)}
        {plain.length && danger.length ? <DropdownMenuSeparator /> : null}
        {danger.map(item)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The loading placeholder: the list's frame with a few quiet rows. */
export function AutomationListSkeleton({ label }: { label: string }) {
  return (
    <div
      className="overflow-hidden rounded-[1.4rem] border border-border bg-card"
      aria-label={label}
      aria-busy="true"
    >
      {Array.from({ length: 4 }).map((_, i) => (
        <div
          key={`row-skeleton-${i}`}
          className="flex items-center gap-3.5 border-t border-border/60 px-5 py-3.5 first:border-t-0"
          aria-hidden
        >
          <div className="loading-skeleton hidden h-9 w-9 rounded-[10px] sm:block" />
          <div className="flex-1 space-y-2">
            <div className="loading-skeleton h-3.5 w-2/5 rounded-full" />
            <div className="loading-skeleton h-3 w-3/5 rounded-full" />
          </div>
          <div className="loading-skeleton h-7 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
