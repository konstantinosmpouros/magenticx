import { motion, useReducedMotion, type HTMLMotionProps } from "framer-motion";

import { cn } from "@/shared/lib/utils";

/**
 * The selected item's highlight — a tab's fill or underline, a segmented
 * control's thumb, the sidebar's open page or row. It appears **in place** on
 * the chosen item with a short fade and never slides over from the previous
 * one: a background gliding between buttons read as busy, so every such
 * control now uses this one component and selection looks and moves the same
 * everywhere. Written here rather than taken from shadcn because shadcn's
 * Tabs has no animated indicator to adapt.
 *
 * Absolutely positioned by the caller's `className`; the parent must be
 * `relative`, and its label `relative` too so it paints above the fill.
 */
export function SelectedIndicator({ className, children, ...rest }: HTMLMotionProps<"span">) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.span
      aria-hidden
      initial={reduceMotion ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.15, ease: "easeOut" }}
      className={cn("pointer-events-none", className)}
      {...rest}
    >
      {children}
    </motion.span>
  );
}
