/**
 * Content that grows out of the row above it and folds back into it: the
 * height animates between 0 and the content's own height (framer-motion
 * measures `auto`), so nothing below jumps, and a click mid-way reverses from
 * where it is. Reduced motion: a plain fade.
 *
 * Written for this app because neither shadcn nor Radix animates `height:
 * auto` interruptibly — Radix Collapsible only exposes a CSS variable for
 * keyframes, which restart instead of reversing when the user clicks again.
 * `Collapsible`'s content (`./collapsible`) is built on it, so every
 * expanding row in the chat moves the same way.
 */
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { EASE_ENTER, EASE_EXIT, REVEAL_TIMING } from "@/shared/lib/motion/panels";

export function Reveal({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  /** On the box whose height animates. */
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="reveal"
          initial={reduce ? { opacity: 0 } : { height: 0, opacity: 0, overflow: "hidden" }}
          animate={
            reduce
              ? { opacity: 1, transition: { duration: 0.15 } }
              : {
                  height: "auto",
                  opacity: 1,
                  overflow: "hidden",
                  // Clipped only while it moves: a running card's glow, or a
                  // focus ring, spreads outside the content's own box.
                  transitionEnd: { overflow: "visible" },
                  transition: {
                    height: { duration: REVEAL_TIMING.open, ease: EASE_ENTER },
                    opacity: { duration: REVEAL_TIMING.open * 0.7, ease: "easeOut" },
                  },
                }
          }
          exit={
            reduce
              ? { opacity: 0, transition: { duration: 0.1 } }
              : { height: 0, opacity: 0, overflow: "hidden", transition: { duration: REVEAL_TIMING.close, ease: EASE_EXIT } }
          }
          className={className}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
