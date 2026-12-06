import * as React from "react";

import { cn } from "@/shared/lib/utils";

type ProgressRingProps = {
  completed: number;
  total: number;
  /** Edge length in px. */
  size: number;
  strokeWidth?: number;
  className?: string;
  /** Drawn in the middle (an icon). */
  children?: React.ReactNode;
  /**
   * Fill the arc with the brand gradient (primary into the theme's glow)
   * instead of the flat brand colour: the Get started ring around the pet.
   */
  gradient?: boolean;
};

/**
 * How much of something is done (a run's plan, the Get started checklist), as
 * a ring that fills clockwise from the top — the composer's context ring's
 * shape, in the brand colour. Decorative: the button or heading around it says
 * the numbers. Shared since its second consumer (onboarding).
 */
export function ProgressRing({
  completed,
  total,
  size,
  strokeWidth = 2.5,
  className,
  children,
  gradient = false,
}: ProgressRingProps) {
  // Unique per ring: two rings on screen must not share one gradient by id.
  const gradientId = React.useId();
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const fraction = total > 0 ? Math.min(Math.max(completed / total, 0), 1) : 0;
  return (
    <span
      aria-hidden
      className={cn("relative inline-flex flex-shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
    >
      <svg
        viewBox={`0 0 ${size} ${size}`}
        width={size}
        height={size}
        className="absolute inset-0 -rotate-90"
      >
        {gradient ? (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" className="[stop-color:hsl(var(--primary))]" />
              <stop offset="1" className="[stop-color:hsl(var(--primary-glow))]" />
            </linearGradient>
          </defs>
        ) : null}
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          className="stroke-primary/15"
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          // A round cap on an empty arc would still draw a dot.
          strokeLinecap={fraction > 0 ? "round" : "butt"}
          stroke={gradient ? `url(#${gradientId})` : undefined}
          className={cn(
            "transition-[stroke-dashoffset] duration-500 ease-out motion-reduce:transition-none",
            !gradient && "stroke-primary",
          )}
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
        />
      </svg>
      {children}
    </span>
  );
}
