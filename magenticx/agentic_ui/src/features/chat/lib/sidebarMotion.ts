// The main sidebar's motion, in one place so every section and highlight
// moves the same way (and tests can check they do): transform and opacity
// only, instant under reduced motion.

/** A gentle spring for list rows sliding to a new place (a pin, a new chat on top). */
const ROW_SPRING = { type: "spring", stiffness: 520, damping: 42, mass: 0.8 } as const;

/** A group sliding to its new place among the groups, only when their order changes. */
export const groupMotion = (reduceMotion: boolean | null, order: string) => ({
  layout: "position" as const,
  layoutDependency: order,
  transition: { layout: reduceMotion ? { duration: 0 } : ROW_SPRING },
});

/** Fade-and-drop for a section's list (Pinned, a group, Recent). */
export const sectionListMotion = (reduceMotion: boolean | null) => ({
  initial: reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 },
  animate: { opacity: 1, y: 0 },
  exit: reduceMotion
    ? { opacity: 0, transition: { duration: 0 } }
    : { opacity: 0, y: -6, transition: { duration: 0.12, ease: "easeIn" as const } },
  transition: reduceMotion ? { duration: 0 } : { duration: 0.18, ease: "easeOut" as const },
});

/** A list row: fades and rises in on a short stagger, slides out to the left. */
export const rowMotion = (reduceMotion: boolean | null, index: number) => ({
  layout: "position" as const,
  initial: reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 },
  animate: { opacity: 1, y: 0 },
  exit: reduceMotion
    ? { opacity: 0, transition: { duration: 0 } }
    : { opacity: 0, x: -8, transition: { duration: 0.15, ease: "easeIn" as const } },
  transition: reduceMotion
    ? { duration: 0 }
    : {
        opacity: { duration: 0.22, delay: Math.min(index * 0.025, 0.3) },
        y: { duration: 0.22, delay: Math.min(index * 0.025, 0.3) },
        layout: ROW_SPRING,
      },
});
