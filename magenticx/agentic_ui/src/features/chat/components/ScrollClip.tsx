/**
 * Something long (a file, a diff, a command, a text) inside a card or a tool's
 * row: a preview that fades out, opened by the caller's own button up to a
 * point (`openPaneHeight`), and from there scrolled inside. So the button that
 * closes it, and the card around it, never leave the screen.
 *
 * Without `collapsed` there is no preview and no button: shown whole while it
 * fits, scrolled inside when it does not. The scroll area takes the keyboard
 * (a named group) only while there is something to scroll, and hands the
 * scrolling on to the chat at its ends.
 *
 * Written here because no ready-made part does this: shadcn's ScrollArea has
 * one fixed height and draws its own bars, its Collapsible has no preview.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { CLIP_CARD_SELECTOR, openPaneHeight } from "@/features/chat/lib/paneHeight";
import { EASE_ENTER, REVEAL_TIMING } from "@/shared/lib/motion/panels";
import { cn } from "@/shared/lib/utils";

/** A preview that is barely taller than the cut is shown whole. */
const SPARE_PX = 32;
const FADE = "linear-gradient(to bottom, black 55%, transparent)";

type ScrollClipProps = {
  /** What is in it, for a screen reader ("style.css"). */
  label: string;
  /** The preview's height in px while it is closed. Left out: no preview. */
  collapsed?: number;
  /** Whether it needs a preview, where the caller knows; else it is measured. */
  long?: boolean;
  /** Opening and closing moves instead of switching. */
  animated?: boolean;
  /** The button under it, drawn only when there is something to open. */
  toggle?: (state: { open: boolean; onToggle: () => void; fullHeight: number }) => ReactNode;
  children: ReactNode;
};

export function ScrollClip({ label, collapsed, long, animated = false, toggle, children }: ScrollClipProps) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState(0);
  const [most, setMost] = useState(() => openPaneHeight({ width: window.innerWidth, height: window.innerHeight }, null));

  useLayoutEffect(() => {
    const pane = outer.current;
    const content = inner.current;
    if (!pane || !content) return;
    const card = pane.closest<HTMLElement>(CLIP_CARD_SELECTOR);
    const measure = () => {
      setFull(content.scrollHeight);
      // The card's height without the pane does not change with the pane's, so this settles at once.
      const around = card ? card.offsetHeight - pane.offsetHeight : null;
      setMost(openPaneHeight({ width: window.innerWidth, height: window.innerHeight }, around));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    if (card) observer.observe(card);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const clips = collapsed !== undefined && (long ?? full > collapsed + SPARE_PX);
  const shut = clips && !open;
  const scrolls = !shut && full > most + 1;
  const limit = shut ? Math.min(collapsed, most) : most;
  // Measured, the height to move to is the content's own: a motion past it would end in a wait.
  const maxHeight = full ? Math.min(limit, full) : limit;
  const onToggle = () => {
    // Closed again, it shows its beginning.
    if (open) outer.current?.scrollTo({ top: 0 });
    setOpen(!open);
  };

  return (
    <>
      <motion.div
        ref={outer}
        initial={false}
        animate={animated ? { maxHeight } : undefined}
        transition={{ duration: reduce ? 0 : REVEAL_TIMING.open, ease: EASE_ENTER }}
        style={{
          ...(animated ? {} : { maxHeight }),
          ...(shut ? { maskImage: FADE, WebkitMaskImage: FADE } : { maskImage: "none", WebkitMaskImage: "none" }),
        }}
        // A group, not a landmark: a long chat holds many of them.
        role={scrolls ? "group" : undefined}
        aria-label={scrolls ? label : undefined}
        tabIndex={scrolls ? 0 : undefined}
        className={cn(
          scrolls
            ? "scrollbar-muted overflow-y-auto overflow-x-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            : "overflow-hidden",
        )}
      >
        <div ref={inner}>{children}</div>
      </motion.div>
      {clips && toggle ? toggle({ open, onToggle, fullHeight: full }) : null}
    </>
  );
}
