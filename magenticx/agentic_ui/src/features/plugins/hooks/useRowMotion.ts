import { useCallback } from "react";
import { useReducedMotion, type MotionProps } from "framer-motion";

/** The settle curve the Plugins page's rows rise on (fast out, soft landing). */
const SETTLE = [0.23, 1, 0.32, 1] as const;

/**
 * The staggered entrance every row on the Plugins page shares: your skills,
 * the built-in ones, catalogue results, MCP servers and their tools.
 *
 * Each row fades in and rises 6px, one after the other. Transform and opacity
 * only; the stagger is capped so a long list does not drip in for seconds.
 * With reduced motion a row simply appears. There is no exit: a row that
 * leaves (filtered out, removed) goes at once, and a page switching away does
 * not wait on every row's fade. Returns a factory because one hook serves
 * every row of a list (hooks cannot be called inside a map).
 */
export function useRowMotion(step = 0.045) {
  const reduceMotion = useReducedMotion();
  return useCallback(
    (index: number): MotionProps =>
      reduceMotion
        ? { initial: false }
        : {
            initial: { opacity: 0, y: 6 },
            animate: {
              opacity: 1,
              y: 0,
              transition: { duration: 0.3, ease: SETTLE, delay: Math.min(index, 8) * step },
            },
          },
    [reduceMotion, step],
  );
}
