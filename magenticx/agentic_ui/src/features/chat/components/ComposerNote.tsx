import { useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { X } from "lucide-react";

import type { CompanionState } from "@/shared/lib/types";
import { Companion } from "@/shared/ui/companion";

/** How long the companion talks when its words arrive, before it rests. */
const SPEAKING_MS = 2600;

/** The look of the note's small round buttons, with a finger-sized target. */
export const NOTE_BUTTON =
  "relative flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-150 after:absolute after:-inset-2 after:content-[''] hover:bg-primary/10 hover:text-foreground focus-ring";

type ComposerNoteProps = {
  /** The note's name for screen readers. */
  label: string;
  /** The quiet line over the words: what they are about. */
  heading: ReactNode;
  /** `thinking` until the words are there, `speaking` when they come, `sad` when they could not. */
  mood: Extract<CompanionState, "thinking" | "speaking" | "sad">;
  /** More buttons, before the ✕. */
  actions?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  children: ReactNode;
};

/**
 * The agent saying something beside the conversation: its companion and its
 * words on a tray that comes out from behind the composer, like the queue's
 * (ComposerTaskNotices): narrower than the composer, no bottom border, running
 * on under it. Built here because no ready-made component is a tray of the
 * composer. Rendered by ComposerNotes, one at a time.
 */
export function ComposerNote({ label, heading, mood, actions, closeLabel, onClose, children }: ComposerNoteProps) {
  const reduceMotion = useReducedMotion();
  const hidden = { opacity: 0, y: reduceMotion ? 0 : 28 };
  const [rested, setRested] = useState(false);
  useEffect(() => {
    setRested(false);
    if (mood !== "speaking") return;
    const timer = window.setTimeout(() => setRested(true), SPEAKING_MS);
    return () => window.clearTimeout(timer);
  }, [mood]);

  // Escape closes it, wherever the focus is, unless something nearer took the
  // key: an open menu, or the composer stopping an answer. On the document, so
  // before the workspace's own Escape, which listens on the window.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <motion.section
      aria-label={label}
      initial={hidden}
      animate={{ opacity: 1, y: 0, transition: { duration: 0.28, ease: "easeOut" } }}
      exit={{ ...hidden, transition: { duration: 0.18, ease: "easeIn" } }}
      className="relative z-10 mx-3 -mb-6 min-w-0 rounded-t-[1.25rem] border border-b-0 border-primary/20 bg-background shadow-[inset_0_1px_0_hsl(var(--primary)/0.12)] sm:mx-5"
    >
      <div className="flex min-w-0 items-start gap-3 rounded-t-[1.25rem] bg-gradient-to-b from-primary/[0.09] to-muted/70 px-3 pb-9 pt-2.5 sm:px-3.5">
        <Companion compact size={34} state={rested ? "idle" : mood} className="mt-0.5 flex-shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start gap-1">
            <div className="min-w-0 flex-1 pt-1 text-xs leading-5 text-muted-foreground">{heading}</div>
            {actions}
            <button type="button" onClick={onClose} aria-label={closeLabel} className={NOTE_BUTTON}>
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>
          <div className="pr-1" role="status">
            {children}
          </div>
        </div>
      </div>
    </motion.section>
  );
}
