import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";

/** How long the fold takes to close; the ellipsis comes back after it. */
const CLOSE_MS = 200;

/**
 * A row's description: one line with an ellipsis while the row is closed, the
 * whole text in the same place once it opens — never a second copy below.
 *
 * Switching `truncate` off alone would make the row jump to its full height.
 * Instead the text sits in a one-row grid whose track grows from one line
 * (`minmax(1.25rem, 0fr)`) to the text's height (`minmax(1.25rem, 1fr)`),
 * the same grid-rows trick and timing as ExpandPanel, so the row and those
 * below it glide. The ellipsis is dropped as the row opens and put back only
 * after it has closed; done at once, the text would shrink to one line and
 * the track would snap shut. The line height is fixed (20px) in both states
 * so nothing else moves.
 */
export function UnfoldText({
  open,
  className,
  children,
}: {
  open: boolean;
  className?: string;
  children: string;
}) {
  const reduceMotion = useReducedMotion();
  // Opening drops the ellipsis on the same frame; closing brings it back
  // once the fold has shut.
  const [closedDone, setClosedDone] = useState(!open);
  const clamped = !open && closedDone;

  useEffect(() => {
    if (open) {
      setClosedDone(false);
      return;
    }
    if (reduceMotion) {
      setClosedDone(true);
      return;
    }
    const timer = window.setTimeout(() => setClosedDone(true), CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, reduceMotion]);

  return (
    <span
      className={cn(
        "grid transition-[grid-template-rows] motion-reduce:transition-none",
        open
          ? "grid-rows-[minmax(1.25rem,1fr)] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]"
          : "grid-rows-[minmax(1.25rem,0fr)] duration-200 ease-in",
        className,
      )}
    >
      <span
        className={cn(
          "min-h-0 overflow-hidden text-[13px] leading-5 text-muted-foreground",
          clamped ? "truncate" : "[overflow-wrap:anywhere]",
        )}
      >
        {children}
      </span>
    </span>
  );
}
