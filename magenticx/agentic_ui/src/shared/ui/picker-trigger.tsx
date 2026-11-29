/**
 * The pieces every picker shares (date, time, date and time): the trigger
 * that stands in for the native input, and the popover surface it opens.
 *
 * Built here rather than taken from a library because it is only a styled
 * Radix PopoverTrigger target and PopoverContent: the trigger matches our
 * `Input` (height, radius, border, focus ring, 44px on a coarse pointer) with
 * a leading icon and the readable value; the surface is the shared Popover,
 * lifted to z-[93] so it opens above modal dialogs (z-[92], the schedule
 * panel) and below tooltips (z-[95]), and its 150ms scale-and-fade pop turns
 * into a fade only under reduced motion.
 *
 * Everything inside the surface paints with the `picker-*` colours: the app's
 * popover tokens by default (src/styles/pickers.css), or a host's own palette
 * passed as `surface` (the charcoal Share card), so a picker always looks like
 * part of the panel that opened it.
 */
import * as React from "react";
import type { LucideIcon } from "lucide-react";

import type { PickerSurface } from "@/shared/lib/types";
import { cn, pickerSurfaceStyle } from "@/shared/lib/utils";
import { PopoverContent } from "@/shared/ui/popover";

export type PickerTriggerProps = Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** The leading icon (CalendarDays, Clock). */
  icon: LucideIcon;
  /** The value as people read it; "" shows the placeholder. */
  display: string;
  placeholder: string;
  invalid?: boolean;
};

/**
 * The picker's trigger. Its accessible name comes from the caller's label (or
 * `aria-label`); the shown value is added as its description, so a screen
 * reader hears both ("Date, button, Mon, Dec 1, 2026").
 */
export const PickerTrigger = React.forwardRef<HTMLButtonElement, PickerTriggerProps>(function PickerTrigger(
  { icon: Icon, display, placeholder, invalid, className, "aria-describedby": describedBy, ...props },
  ref,
) {
  const valueId = React.useId();
  return (
    <button
      ref={ref}
      type="button"
      aria-invalid={invalid || undefined}
      aria-describedby={[valueId, describedBy].filter(Boolean).join(" ")}
      className={cn(
        "flex h-10 w-full min-w-0 items-center gap-2 rounded-xl border border-input bg-background px-3 text-left text-sm text-foreground ring-offset-background transition-[border-color,box-shadow] duration-150 focus-ring focus-visible:ring-offset-2",
        "supports-[hover:hover]:hover:border-foreground/25 data-[state=open]:border-primary/60",
        "disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive [@media(pointer:coarse)]:min-h-11",
        className,
      )}
      {...props}
    >
      <Icon className="h-4 w-4 shrink-0 opacity-60" aria-hidden />
      <span id={valueId} className={cn("min-w-0 flex-1 truncate tabular-nums", !display && "text-muted-foreground")}>
        {display || placeholder}
      </span>
    </button>
  );
});

export type PickerContentProps = React.ComponentPropsWithoutRef<typeof PopoverContent> & {
  /** The host's palette; omitted, the app tokens apply. */
  surface?: Partial<PickerSurface>;
};

/**
 * The picker's popover surface (see the file comment for its layer, motion
 * and colours). The portal renders outside the host, so the host's palette is
 * set here, inline, as the `--picker-*` variables its contents read.
 */
export const PickerContent = React.forwardRef<React.ElementRef<typeof PopoverContent>, PickerContentProps>(
  function PickerContent({ className, surface, style, ...props }, ref) {
  return (
    <PopoverContent
      ref={ref}
      collisionPadding={12}
      style={{ ...pickerSurfaceStyle(surface), ...style }}
      className={cn(
        "z-[93] w-auto border-picker-border/60 bg-picker p-0 text-picker-foreground shadow-lg origin-[--radix-popover-content-transform-origin]",
        "motion-reduce:data-[state=closed]:zoom-out-100 motion-reduce:data-[state=open]:zoom-in-100",
        className,
      )}
      {...props}
    />
  );
  },
);
