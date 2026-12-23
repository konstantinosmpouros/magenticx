/*
 * Built from scratch: a speech bubble this small, anchored to the pet and
 * never interactive, is not worth a popover primitive (Radix Popover/Tooltip
 * would add focus and dismiss behaviour it must not have).
 */
import { AnimatePresence, motion } from "framer-motion";

/** Pops a little past its size and settles. */
const POP = [0.34, 1.56, 0.64, 1] as const;

type PetBubbleProps = {
  /** What it says (null: nothing). A new line replaces the old one. */
  line: string | null;
  reduce: boolean;
};

/**
 * What a pet says: one short line that pops in beside its head (above-right;
 * at phone width a long one wraps onto two lines so it stays on screen) and
 * fades out. The box around the pet must be `relative`. Decorative: screen
 * readers skip it.
 */
export function PetBubble({ line, reduce }: PetBubbleProps) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute left-[78%] top-0 w-[9.5rem] text-left md:left-[84%] md:w-max">
      <AnimatePresence>
        {line ? (
          <motion.span
            key={line}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.85, y: -4 }}
            transition={{ duration: reduce ? 0 : 0.28, ease: POP }}
            style={{ transformOrigin: "0% 100%" }}
            className="absolute left-0 top-0 inline-block rounded-2xl rounded-bl-sm border border-primary/30 bg-card px-2.5 py-1 text-xs font-medium italic text-primary shadow-soft md:whitespace-nowrap"
          >
            {line}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
