// The reasoning effort of the agent the next message goes to, as a slider
// snapping to the levels its model takes. It sits in the agent picker, beside
// the agent it belongs to. Our own control because the app has no slider
// primitive and a browser range input would look native.
import * as React from "react";
import { useTranslation } from "react-i18next";

import { EFFORT_HINTS, EFFORT_LABELS, EFFORT_SHORT_LABELS } from "@/shared/lib/consts";
import type { EffortLevel } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

/**
 * The effort as a slider snapping to the levels the agent's model takes: drag
 * the knob (or anywhere on the track), click a level's name, or use the arrow
 * keys, Home and End. It changes as it passes each level.
 */
export function EffortScale({
  efforts,
  effort,
  onChange,
  className,
}: {
  efforts: readonly EffortLevel[];
  effort: EffortLevel;
  onChange: (level: EffortLevel) => void;
  className?: string;
}) {
  const { t } = useTranslation("chat");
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
    <div className={className}>
      <div className="flex items-baseline gap-2 pb-2">
        <p id={headingId} className="shrink-0 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          {t("agentPicker.effort")}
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
