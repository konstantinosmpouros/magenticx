import * as React from "react";
import { Check, ChevronDown, Hand, ListChecks, PenLine, Zap, type LucideIcon } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_CHIP_LABELS,
  APPROVAL_MODE_HINTS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODE_SHORT_LABELS,
} from "@/shared/lib/consts";
import type { ApprovalMode } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";

const MODE_ICONS: Record<ApprovalMode, LucideIcon> = {
  always_ask: Hand,
  ask_changes: PenLine,
  ask_selected: ListChecks,
  autopilot: Zap,
};

type ApprovalModePickerProps = {
  mode: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  /** Where the menu opens: above the composer, or below the approval card's header. */
  side?: "top" | "bottom";
  className?: string;
};

/**
 * The approval mode of the chat (plan 39): which tool calls ask first. A quiet
 * text button with the mode's icon, opening the four modes with one line each —
 * built like the effort picker beside it. Switching works while the agent is
 * working; it applies from the agent's next step. Shift+Tab in the composer
 * cycles it.
 */
export function ApprovalModePicker({ mode, onChange, side = "top", className }: ApprovalModePickerProps) {
  const [open, setOpen] = React.useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const Icon = MODE_ICONS[mode];
  const autopilot = mode === "autopilot";

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setOpen((v) => !v))}>
            <button
              type="button"
              aria-label={`Approval mode: ${APPROVAL_MODE_LABELS[mode]}`}
              className={cn(
                "group/mode flex h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full pl-3 pr-2 text-sm font-medium transition-[background-color,color,transform] duration-150 hover:bg-[hsl(var(--hover-surface))] active:scale-[0.94] focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/70 data-[state=open]:bg-[hsl(var(--hover-surface))] motion-reduce:active:scale-100 sm:pl-3.5 sm:pr-2.5",
                autopilot ? "text-warning hover:text-warning" : "text-muted-foreground hover:text-foreground",
                className,
              )}
            >
              <Icon aria-hidden className="h-4 w-4 shrink-0" />
              <span className="sm:hidden">{APPROVAL_MODE_SHORT_LABELS[mode]}</span>
              <span className="hidden sm:inline">{APPROVAL_MODE_CHIP_LABELS[mode]}</span>
              <ChevronDown
                aria-hidden
                className="h-4 w-4 shrink-0 opacity-70 transition-transform duration-200 group-data-[state=open]/mode:rotate-180 motion-reduce:transition-none"
              />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side={side} align="center">
          <p>Approval mode · Shift+Tab</p>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent side={side} align="start" className="w-72">
        <DropdownMenuLabel>Which tool calls ask first</DropdownMenuLabel>
        {APPROVAL_MODES.map((option) => {
          const selected = option === mode;
          const OptionIcon = MODE_ICONS[option];
          return (
            <DropdownMenuItem
              key={option}
              role="menuitemradio"
              aria-checked={selected}
              onSelect={() => onChange(option)}
              className="items-start gap-2.5"
            >
              <OptionIcon
                aria-hidden
                className={cn("mt-0.5 h-4 w-4 shrink-0", option === "autopilot" ? "text-warning" : "text-muted-foreground")}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{APPROVAL_MODE_LABELS[option]}</span>
                <span className="text-xs text-muted-foreground">{APPROVAL_MODE_HINTS[option]}</span>
              </span>
              <Check aria-hidden className={cn("mt-0.5 text-foreground", selected ? "opacity-100" : "opacity-0")} />
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
