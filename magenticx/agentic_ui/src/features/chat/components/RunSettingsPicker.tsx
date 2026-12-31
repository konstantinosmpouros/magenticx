// The composer's approval-mode button (plan 39). The reasoning effort lives in
// the agent picker (EffortScale), next to the agent it belongs to.
import { useTranslation } from "react-i18next";
import * as React from "react";
import { Hand, ListChecks, PenLine, Zap, type LucideIcon } from "lucide-react";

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
import { AllowedToolsList } from "@/features/chat/components/AllowedToolsList";
import type { AllowedTools } from "@/features/chat/hooks/useAllowedTools";
import { FOOTER_BUTTON } from "@/features/chat/lib/footerButton";

const MODE_ICONS: Record<ApprovalMode, LucideIcon> = {
  always_ask: Hand,
  ask_changes: PenLine,
  ask_selected: ListChecks,
  autopilot: Zap,
};

type RunSettingsPickerProps = {
  mode: ApprovalMode;
  onModeChange: (mode: ApprovalMode) => void;
  /** What no longer asks in this chat, whatever the mode. */
  allowed?: AllowedTools;
};

/**
 * The composer's approval mode, in the row under it: the mode's own icon, amber
 * while nothing asks, and its word where there is room (a narrow chat shows the
 * icon alone; the tooltip names the mode). It opens a
 * small panel with the four modes as icon tabs and the chosen one's line under
 * them, then the tools allowed for this chat, when there are any. A change applies from the agent's next step; Shift+Tab in the composer
 * still cycles the mode without opening it.
 */
export function RunSettingsPicker({ mode, onModeChange, allowed }: RunSettingsPickerProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = React.useState(false);
  const autopilot = mode === "autopilot";
  const ModeIcon = MODE_ICONS[mode];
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
              className={cn(FOOTER_BUTTON, "shrink-0 gap-1.5 whitespace-nowrap px-2")}
            >
              <ModeIcon aria-hidden className={cn("size-4 shrink-0", autopilot && "text-warning")} />
              <span className={cn("composer-footer-word", autopilot && "text-warning")}>
                {APPROVAL_MODE_SHORT_LABELS[mode]}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" hidden={open}>
          <p className="font-medium">{APPROVAL_MODE_LABELS[mode]}</p>
          <p className="text-muted-foreground">{t("runSettings.tooltip")}</p>
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" sideOffset={10} collisionPadding={16} className="w-[min(20rem,calc(100vw-2rem))] rounded-2xl p-3">
        <ApprovalTabs mode={mode} onChange={onModeChange} />
        {allowed ? <AllowedToolsList {...allowed} /> : null}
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
