// One button for how the agent runs: the approval mode (plan 39) and the
// reasoning effort, which used to be two pickers at either end of the
// composer's toolbar. Built on the app's Popover; the effort scale is our own
// (a slider snapping to the model's levels) because the app has no slider
// primitive and a browser range input would look native.
import * as React from "react";
import { Hand, ListChecks, PenLine, SlidersHorizontal, Zap, type LucideIcon } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  APPROVAL_MODES,
  APPROVAL_MODE_HINTS,
  APPROVAL_MODE_LABELS,
  APPROVAL_MODE_SHORT_LABELS,
  EFFORT_HINTS,
  EFFORT_LABELS,
  EFFORT_SHORT_LABELS,
} from "@/shared/lib/consts";
import type { ApprovalMode, EffortLevel } from "@/shared/lib/types";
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
  /** The levels the agent's model takes, in order; empty hides the effort part. */
  efforts: readonly EffortLevel[];
  /** The level in use; null hides the effort part. */
  effort: EffortLevel | null;
  onEffortChange: (level: EffortLevel) => void;
};

/**
 * The composer's run settings, just before dictation: a quiet button reading
 * "⚙ Auto · Med" (the icon alone on a phone), amber while nothing asks. It
 * opens one small panel: the four approval modes as icon tabs, with the
 * chosen one's line under them, and the effort the agent's model takes as
 * a draggable slider snapping to its levels. Both apply from the agent's next step; Shift+Tab in the
 * composer still cycles the mode without opening it.
 */
export function RunSettingsPicker({
  mode,
  onModeChange,
  efforts,
  effort,
  onEffortChange,
}: RunSettingsPickerProps) {
  const [open, setOpen] = React.useState(false);
  const autopilot = mode === "autopilot";
  const withEffort = efforts.length > 0 && effort !== null;
  const label = `Run settings: ${APPROVAL_MODE_LABELS[mode]}${withEffort && effort ? `, ${EFFORT_LABELS[effort]} effort` : ""}`;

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
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <span className={cn(autopilot && "text-warning")}>{APPROVAL_MODE_SHORT_LABELS[mode]}</span>
                {withEffort && effort ? (
                  <>
                    <span aria-hidden className="text-muted-foreground/50">·</span>
                    <span>{EFFORT_SHORT_LABELS[effort]}</span>
                  </>
                ) : null}
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" align="center" hidden={open}>
          <p>Approvals and effort · Shift+Tab cycles approvals</p>
        </TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="end" sideOffset={10} collisionPadding={16} className="w-[min(22rem,calc(100vw-2rem))] rounded-2xl p-3">
        <ApprovalTabs mode={mode} onChange={onModeChange} />
        {withEffort && effort ? (
          <EffortScale efforts={efforts} effort={effort} onChange={onEffortChange} />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

/** The four approval modes as icon tabs, most careful first; the chosen one's line sits under them. */
function ApprovalTabs({ mode, onChange }: { mode: ApprovalMode; onChange: (mode: ApprovalMode) => void }) {
  const headingId = React.useId();
  return (
    <div>
      <p id={headingId} className="px-1 pb-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        Approvals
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

/**
 * The effort as a slider snapping to the levels the agent's model takes: drag
 * the knob (or anywhere on the track), click a level's name, or use the arrow
 * keys, Home and End. It changes as it passes each level.
 */
function EffortScale({
  efforts,
  effort,
  onChange,
}: {
  efforts: readonly EffortLevel[];
  effort: EffortLevel;
  onChange: (level: EffortLevel) => void;
}) {
  const headingId = React.useId();
  const trackRef = React.useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = React.useState(false);
  const index = Math.max(0, efforts.indexOf(effort));
  const last = Math.max(1, efforts.length - 1);
  const share = `${(index / last) * 100}%`;

  const choose = (next: number) => {
    const level = efforts[Math.min(efforts.length - 1, Math.max(0, next))];
    if (level && level !== effort) onChange(level);
  };
  /** The level nearest a pointer's x on the track. */
  const fromPointer = (clientX: number) => {
    const box = trackRef.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    choose(Math.round(((clientX - box.left) / box.width) * last));
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      ArrowLeft: index - 1,
      ArrowDown: index - 1,
      Home: 0,
      End: efforts.length - 1,
    };
    if (!(event.key in keys)) return;
    event.preventDefault();
    choose(keys[event.key]);
  };

  return (
    <div className="mt-4">
      <div className="flex items-baseline px-1 pb-2">
        <p id={headingId} className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
          Effort
        </p>
        <p className="ml-auto truncate text-xs text-foreground/80">
          {EFFORT_LABELS[effort]} <span className="text-muted-foreground">· {EFFORT_HINTS[effort]}</span>
        </p>
      </div>
      {/* The track runs between the first and the last level's centres, so
          the knob sits right above each name. */}
      <div className="px-[calc(50%/var(--stops))]" style={{ "--stops": efforts.length } as React.CSSProperties}>
        <div
          ref={trackRef}
          role="slider"
          tabIndex={0}
          aria-labelledby={headingId}
          aria-valuemin={0}
          aria-valuemax={efforts.length - 1}
          aria-valuenow={index}
          aria-valuetext={EFFORT_LABELS[effort]}
          onKeyDown={onKeyDown}
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            event.currentTarget.focus();
            setDragging(true);
            fromPointer(event.clientX);
          }}
          onPointerMove={(event) => {
            if (dragging) fromPointer(event.clientX);
          }}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
          // A finger dragging sideways moves the knob, not the page.
          className="group/track relative h-6 cursor-pointer touch-none rounded-full focus-ring"
        >
          <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-muted" />
          <div
            className={cn(
              "absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-primary motion-reduce:transition-none",
              !dragging && "transition-[width] duration-200 ease-out",
            )}
            style={{ width: share }}
          />
          <div
            aria-hidden
            className={cn(
              "absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-border bg-background shadow transition-transform motion-reduce:transition-none group-hover/track:scale-110",
              dragging ? "scale-110 cursor-grabbing" : "cursor-grab transition-[left,transform] duration-200 ease-out",
            )}
            style={{ left: share }}
          />
        </div>
      </div>
      {/* Each level's name: a click jumps there (the slider carries it for assistive tech). */}
      <div aria-hidden className="mt-1 grid" style={{ gridTemplateColumns: `repeat(${efforts.length}, minmax(0, 1fr))` }}>
        {efforts.map((level, at) => (
          <button
            key={level}
            type="button"
            tabIndex={-1}
            onClick={() => choose(at)}
            className={cn(
              "rounded-md py-1 text-center text-[11px] transition-colors",
              level === effort ? "font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {EFFORT_SHORT_LABELS[level]}
          </button>
        ))}
      </div>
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
