/**
 * The pattern's container (point 1): a panel docked on the right, 420px wide
 * and full height, sliding in from the right; on a phone a full-screen sheet
 * sliding up. Not modal, so the canvas beside it stays usable (version
 * history previews versions on it); Escape inside it closes it.
 *
 * It renders in place, absolutely positioned: the caller's box must be
 * `relative`.
 */
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { sheetMotion } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";

export function DockedPanel({
  open,
  compact,
  onClose,
  label,
  className,
  children,
}: {
  open: boolean;
  /** Phone layout: a full-screen sheet. */
  compact: boolean;
  onClose: () => void;
  label: string;
  /** Extra classes on the panel (e.g. stepping aside while something is dragged out of it). */
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  const motionSet = sheetMotion(compact ? "bottom" : "right", reduce);
  return (
    <AnimatePresence>
      {open ? (
        <motion.aside
          key={compact ? "dock-sheet" : "dock"}
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !e.defaultPrevented) {
              e.stopPropagation();
              onClose();
            }
          }}
          className={cn(
            "absolute z-40 flex flex-col bg-card",
            compact
              ? "inset-0"
              : "inset-y-0 right-0 w-[min(420px,calc(100%-2.5rem))] border-l border-border/60 shadow-[-24px_0_48px_-28px_hsl(var(--foreground)/0.5)] dark:shadow-[-24px_0_48px_-24px_hsl(0_0%_0%/0.7)]",
            className,
          )}
          {...motionSet.content}
        >
          {children}
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
