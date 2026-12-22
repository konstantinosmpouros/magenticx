import { useLayoutEffect } from "react";
import { animate, useMotionValue, useTransform, type MotionValue } from "framer-motion";

import { EASE_ENTER } from "@/shared/lib/motion/panels";

/** Seconds: the card grows in ~200 ms and shrinks a little faster, on the same ease-out. */
const GROW_S = 0.2;
const SHRINK_S = 0.16;

/**
 * The composer card's height, following its content on one smooth clock.
 *
 * The content (text, "+", Edits, mic, send) is laid out at its natural height
 * at once and sits on the card's bottom edge, so the controls never move; the
 * card's own height then eases from where it is to the content's height. It is
 * ONE box — fill, hairline, halo and shadow are all `inset: 0` children — and
 * the conversation above it (and the new chat's greeting) follow it through
 * layout, so everything moves together, on this one clock, with no seam.
 *
 * Why a height animation, against the project rule (transform/opacity only):
 * the card's height IS layout — the conversation above must move with it.
 * Growing the card with transforms (the previous version: two clipped copies
 * slid over each other) left the layout to change in one step, so the
 * messages jumped while the card caught up, on two clocks, and the copies'
 * seam showed the halo through. Recorded frame by frame, this small,
 * 160–200 ms height change was the smooth one.
 *
 * Watches `content` with a ResizeObserver (its callbacks run after layout and
 * before paint, so the first frame still shows the old height). A change
 * mid-way continues from the current height. Reduced motion: no animation.
 * `-1` means "not measured yet": the card is `auto` until then.
 */
export function useComposerHeight(content: HTMLElement | null, reduce: boolean) {
  const height = useMotionValue(-1);
  // The content's natural height (where `height` is heading).
  const target = useMotionValue(-1);

  useLayoutEffect(() => {
    if (!content) return undefined;
    let controls: ReturnType<typeof animate> | null = null;
    const apply = (next: number) => {
      const current = height.get();
      target.set(next);
      controls?.stop();
      if (current < 0 || reduce || Math.abs(next - current) < 0.5) {
        height.set(next);
        return;
      }
      controls = animate(height, next, {
        duration: next > current ? GROW_S : SHRINK_S,
        ease: EASE_ENTER,
      });
    };
    // A new content element (the chat bar back from voice mode) starts at rest.
    height.set(-1);
    apply(content.offsetHeight);
    if (typeof ResizeObserver === "undefined") return () => controls?.stop();
    const observer = new ResizeObserver(([entry]) => {
      apply(entry.borderBoxSize?.[0]?.blockSize ?? content.offsetHeight);
    });
    observer.observe(content);
    return () => {
      observer.disconnect();
      controls?.stop();
    };
  }, [content, reduce, height, target]);

  const cardHeight = useTransform(height, (h) => (h < 0 ? "auto" : `${h}px`));
  // While the card is shorter than its content (growing), the content's top
  // is cut along the card's rounded edge; at rest nothing is clipped (focus
  // rings and the press scale keep their room).
  const contentClip = useTransform([height, target], ([h, t]: number[]) =>
    h >= 0 && Math.abs(h - t) >= 0.5 ? "inset(0 round 1.75rem)" : "none",
  );
  return { height: height as MotionValue<number>, target: target as MotionValue<number>, cardHeight, contentClip };
}
