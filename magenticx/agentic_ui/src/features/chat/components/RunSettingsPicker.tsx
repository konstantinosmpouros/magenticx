// The composer's approval-mode button (plan 39). The reasoning effort lives in
// the agent picker (EffortScale), next to the agent it belongs to.
import { useTranslation } from "react-i18next";
import * as React from "react";
import { Hand, ListChecks, PenLine, SlidersHorizontal, Zap, type LucideIcon } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_HINTS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODE_SHORT_LABELS,
} from "@/shared/lib/consts";
import type { ApprovalMode } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

const MODE_ICONS: Record<ApprovalMode, LucideIcon> = {
  always_ask: Hand,
  ask_changes: PenLine,
  ask_selected: ListChecks,
  autopilot: Zap,
};

type RunSettingsPickerProps = {
  mode: ApprovalMode;
  onModeChange: (mode: ApprovalMode) => void;
};

/**
 * The composer's approval mode, just before dictation: a quiet button reading
 * "⚙ Auto" (the icon alone on a phone), amber while nothing asks. It opens a
 * small panel with the four modes as icon tabs and the chosen one's line under
 * them. A change applies from the agent's next step; Shift+Tab in the composer
 * still cycles the mode without opening it.
 */
export function RunSettingsPicker({ mode, onModeChange }: RunSettingsPickerProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = React.useState(false);
  const autopilot = mode === "autopilot";
  const label = t("runSettings.label", { mode: APPROVAL_MODE_LABELS[mode] });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              data-tour="approval"
              aria-label={label}
              className={cn(
                "flex h-10 min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-[hsl(var(--hover-surface))] hover:text-foreground active:scale-[0.94] focus-visible:bg-[hsl(var(--hover-surface-strong))] focus-ring data-[state=open]:bg-[hsl(var(--hover-surface))] motion-reduce:active:scale-100",
              )}
            >
              <SlidersHorizontal aria-hidden className={cn("h-3.5 w-3.5 shrink-0", autopilot && "text-warning")} />
              {/* Words only where there is room; a phone shows the icon alone. */}
              <span className={cn("hidden sm:inline", autopilot && "text-warning")}>
                {APPROVAL_MODE_SHORT_LABELS[mode]}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" hidden={open}>
          <p>{t("runSettings.tooltip")}</p>
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" sideOffset={10} collisionPadding={16} className="w-[min(20rem,calc(100vw-2rem))] rounded-2xl p-3">
        <ApprovalTabs mode={mode} onChange={onModeChange} />
      </PopoverContent>
    </Popover>
  );
}

/** The four approval modes as icon tabs, most careful first; the chosen one's line sits under them. */
function ApprovalTabs({ mode, onChange }: { mode: ApprovalMode; onChange: (mode: ApprovalMode) => void }) {
  const { t } = useTranslation("chat");
  const headingId = React.useId();
  return (
    <div>
      <p id={headingId} className="px-1 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {t("runSettings.approvals")}
      </p>
      <div
        role="radiogroup"
        aria-labelledby={headingId}
        className="grid grid-cols-4 gap-1 rounded-xl bg-muted/60 p-1"
        onKeyDown={(event) => stepWithArrows(event, APPROVAL_MODES, mode, onChange)}
      >
        {APPROVAL_MODES.map((option) => {
          const Icon = MODE_ICONS[option];
          const selected = option === mode;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={APPROVAL_MODE_LABELS[option]}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(option)}
              className={cn(
                "flex flex-col items-center gap-1 rounded-lg py-2 text-[11px] font-medium transition-[background-color,color,box-shadow] duration-150 focus-ring",
                selected
                  ? cn("bg-background shadow-sm", option === "autopilot" ? "text-warning" : "text-foreground")
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon aria-hidden className="h-4 w-4" />
              {APPROVAL_MODE_SHORT_LABELS[option]}
            </button>
          );
        })}
      </div>
      <p className={cn("px-1 pt-2 text-xs", mode === "autopilot" ? "text-warning" : "text-muted-foreground")}>
        {APPROVAL_MODE_HINTS[mode]}
      </p>
    </div>
  );
}

/** Arrow keys move a radio group's choice, as a native radio group does. */
function stepWithArrows<T>(
  event: React.KeyboardEvent<HTMLElement>,
  options: readonly T[],
  current: T,
  onChange: (option: T) => void,
) {
  const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  event.preventDefault();
  // Read now: React clears currentTarget once the handler returns.
  const group = event.currentTarget;
  const at = options.indexOf(current);
  const next = options[(at + step + options.length) % options.length];
  onChange(next);
  // Focus follows the choice, so the next arrow keeps going from it.
  requestAnimationFrame(() => {
    group.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
  });
}
