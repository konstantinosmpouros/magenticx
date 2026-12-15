/*
 * Built from scratch: a speech bubble this small, anchored to the pet and
 * never interactive, is not worth a popover primitive (Radix Popover/Tooltip
 * would add focus and dismiss behaviour it must not have). The persona's
 * whisper: one short line beside the pet.
 */
import { AnimatePresence, motion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { EASE_BOUNCE } from "@/features/chat/lib/privatePetArt";
import type { PersonaLineKey } from "@/features/chat/lib/privatePersonas";

type PersonaWhisperProps = {
  /** The line to show, as its catalogue key (null: none). A new line replaces the old one. */
  line: string | null;
  reduce: boolean;
};

/**
 * The bubble pops in beside the pet's head (above-right; at phone width it
 * wraps onto two lines so it stays on screen) and fades out. Decorative: the
 * lines are flavour, so screen readers skip them.
 */
export function PersonaWhisper({ line, reduce }: PersonaWhisperProps) {
  const { t } = useTranslation("chat");
  return (
    <div aria-hidden="true" className="pointer-events-none absolute left-[78%] top-0 w-[9.5rem] text-left md:left-[84%] md:w-max">
      <AnimatePresence>
        {line ? (
          <motion.span
            key={line}
            initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.6, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.85, y: -4 }}
            transition={{ duration: reduce ? 0 : 0.28, ease: EASE_BOUNCE }}
            style={{ transformOrigin: "0% 100%" }}
            className="absolute left-0 top-0 inline-block rounded-2xl rounded-bl-sm border border-primary/30 bg-card px-2.5 py-1 text-xs font-medium italic text-primary shadow-soft md:whitespace-nowrap"
          >
            {t(line as PersonaLineKey)}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
