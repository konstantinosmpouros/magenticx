/**
 * The private personas' art kit (features/chat/components/private_pet_parts/):
 * the colours they are drawn in and the motion every disguise part shares.
 *
 * Colours are the app's tokens only: the pet's own (`--companion-ink`,
 * `--companion-calm`, `--companion-eye`) and the theme's (primary, the status
 * colours, foreground), mixed where a material needs a shade of its own. The
 * disguise only shows inside the incognito card (styles/private.css), so they
 * resolve against its fixed violet palette.
 *
 * Motion is transform and opacity only. Every part has `hidden` (before it
 * arrives), `shown` (at rest), `gone` (its exit) and the variants of the acts
 * it plays a role in; single moves last 250–400 ms.
 */
import type { TargetAndTransition, Variants } from "framer-motion";

// ---- Colours ----------------------------------------------------------------

export const INK = "hsl(var(--companion-ink))";
export const CALM = "hsl(var(--companion-calm))";
export const EYE = "hsl(var(--companion-eye))";
export const FG = "hsl(var(--foreground))";
export const HAT_TOP = "color-mix(in oklab, hsl(var(--companion-ink)), hsl(var(--foreground)) 16%)";
export const HAT_LOW = "hsl(var(--companion-calm))";
export const RIM = "hsl(var(--primary) / 0.5)";
export const SHEEN = "hsl(var(--foreground) / 0.2)";
export const LENS_TOP = "hsl(var(--companion-ink) / 0.6)";
export const LENS_LOW = "hsl(var(--companion-calm) / 0.74)";
export const GLINT = "hsl(var(--companion-eye) / 0.85)";
export const STRIPE = "hsl(var(--foreground) / 0.55)";
export const BAND = "hsl(var(--primary))";
export const BAND_EDGE = "hsl(var(--primary-glow) / 0.7)";
export const ROSE = "hsl(var(--destructive))";
export const ROSE_DEEP = "color-mix(in oklab, hsl(var(--destructive)) 62%, hsl(var(--companion-calm)))";
export const ROSE_LIGHT = "color-mix(in oklab, hsl(var(--destructive)) 70%, hsl(var(--foreground)))";
export const LEAF = "color-mix(in oklab, hsl(var(--success)) 80%, hsl(var(--companion-calm)))";
export const GOLD = "hsl(var(--warning))";
export const GOLD_DEEP = "color-mix(in oklab, hsl(var(--warning)) 70%, hsl(var(--companion-calm)))";
export const TRENCH_TOP = "color-mix(in oklab, hsl(var(--warning)) 58%, hsl(var(--companion-ink)))";
export const TRENCH_LOW = "color-mix(in oklab, hsl(var(--warning)) 36%, hsl(var(--companion-calm)))";
export const TRENCH_FOLD = "color-mix(in oklab, hsl(var(--warning)) 24%, hsl(var(--companion-calm)))";
export const STITCH = "color-mix(in oklab, hsl(var(--warning)) 70%, hsl(var(--foreground)))";
export const TWEED = "color-mix(in oklab, hsl(var(--warning)) 26%, hsl(var(--companion-ink)))";
export const TWEED_LINE = "color-mix(in oklab, hsl(var(--warning)) 45%, hsl(var(--foreground)) 10%)";
export const PAPER = "color-mix(in oklab, hsl(var(--foreground)) 92%, hsl(var(--warning)))";
export const PAPER_SHADE = "color-mix(in oklab, hsl(var(--foreground)) 70%, hsl(var(--companion-calm)))";
export const PRINT = "hsl(var(--companion-calm) / 0.5)";
export const WHITE_HAT = "hsl(var(--foreground))";
export const WHITE_HAT_LOW = "color-mix(in oklab, hsl(var(--foreground)) 78%, hsl(var(--primary)))";

// ---- Shapes -----------------------------------------------------------------

/** Mirrors a left-side piece onto the right (the body space is 100 wide). */
export const MIRROR = "translate(100 0) scale(-1 1)";

/** A four-point sparkle (the gold tooth, the change's puff). */
export const SPARK =
  "M0 -5 C0.8 -0.8 0.8 -0.8 5 0 C0.8 0.8 0.8 0.8 0 5 C-0.8 0.8 -0.8 0.8 -5 0 C-0.8 -0.8 -0.8 -0.8 0 -5 Z";

// ---- Motion -----------------------------------------------------------------

export const EASE_OUT = [0.22, 1, 0.36, 1] as const;
export const EASE_BOUNCE = [0.34, 1.56, 0.64, 1] as const;
export const EASE_IN_OUT = [0.45, 0, 0.55, 1] as const;

const REST_STATES = new Set(["hidden", "shown", "gone"]);

/**
 * A part's variants, ready to play. Every act variant also holds the rest
 * pose for the values it does not move: framer-motion sends a value an act
 * leaves out back to its `initial` ("hidden") value, so a hat tip that named
 * only y and rotate would fade the hat out for the length of the act.
 * Under reduced motion every variant lands at once (an instant swap).
 */
export function partVariants(variants: Variants, reduce: boolean): Variants {
  // The parts' variants are plain targets (no resolver functions).
  const rest: TargetAndTransition = { ...(variants.shown as TargetAndTransition | undefined) };
  delete rest.transition;
  const out: Variants = {};
  for (const [name, value] of Object.entries(variants)) {
    const target = value as TargetAndTransition;
    const full: TargetAndTransition = REST_STATES.has(name) ? target : { ...rest, ...target };
    out[name] = reduce ? { ...full, transition: { duration: 0 } } : full;
  }
  return out;
}

/** A hat that drops onto the head with a little bounce and, leaving, tips then lifts off. */
export const hatVariants = (from: number, acts: Variants = {}): Variants => ({
  hidden: { y: -64, rotate: from, opacity: 0 },
  shown: {
    y: 0,
    rotate: 0,
    opacity: 1,
    transition: {
      y: { delay: 0.18, duration: 0.38, ease: EASE_BOUNCE },
      rotate: { delay: 0.18, duration: 0.38, ease: EASE_BOUNCE },
      opacity: { delay: 0.18, duration: 0.12 },
    },
  },
  gone: { y: [0, -7, -64], rotate: [0, -14, -6], opacity: [1, 1, 0], transition: { duration: 0.6, times: [0, 0.4, 1], ease: EASE_IN_OUT } },
  ...acts,
});

/** Glasses that slide down into place and, leaving, slide up and fade. */
export const shadesVariants = (acts: Variants = {}): Variants => ({
  hidden: { y: -26, opacity: 0 },
  shown: { y: 0, opacity: 1, transition: { duration: 0.32, ease: EASE_OUT, delay: 0.04 } },
  gone: { y: -22, opacity: 0, transition: { duration: 0.28, ease: EASE_OUT, delay: 0.1 } },
  ...acts,
});

/** A small accessory that pops in after the hat lands. */
export const popVariants = (delay: number, acts: Variants = {}): Variants => ({
  hidden: { scale: 0, rotate: -40, opacity: 0 },
  shown: { scale: 1, rotate: 0, opacity: 1, transition: { delay, duration: 0.32, ease: EASE_BOUNCE } },
  gone: { scale: 0, opacity: 0, transition: { duration: 0.22, ease: EASE_OUT } },
  ...acts,
});

/** Things that rise into place from below and sink away. */
export const riseVariants = (delay = 0.04, acts: Variants = {}): Variants => ({
  hidden: { y: 30, opacity: 0 },
  shown: { y: 0, opacity: 1, transition: { delay, duration: 0.34, ease: EASE_OUT } },
  gone: { y: 30, opacity: 0, transition: { duration: 0.3, ease: EASE_OUT, delay: 0.1 } },
  ...acts,
});

/** A collar that folds up from the bottom and, leaving, folds down. */
export const collarVariants = (delay: number, acts: Variants = {}): Variants => ({
  hidden: { scaleY: 0.25, opacity: 0 },
  shown: { scaleY: 1, y: 0, opacity: 1, transition: { duration: 0.34, ease: EASE_OUT, delay } },
  gone: { scaleY: 0.25, opacity: 0, transition: { duration: 0.28, ease: EASE_OUT, delay: 0.12 } },
  ...acts,
});

/** Something hidden at rest that shows only for one act (`act`: its keyframes). */
export const cameoVariants = (act: string, keyframes: Variants[string]): Variants => ({
  hidden: { opacity: 0 },
  shown: { opacity: 0, transition: { duration: 0.25 } },
  gone: { opacity: 0, transition: { duration: 0.15 } },
  [act]: keyframes,
});

/** The light sweeping across a pair of lenses (as the disguise settles, and the "glint" act). */
export const glintVariants: Variants = {
  hidden: { x: -34, opacity: 0 },
  shown: { x: -34, opacity: 0, transition: { duration: 0 } },
  gone: { opacity: 0, transition: { duration: 0.1 } },
  glint: { x: [-34, 62], opacity: [0, 1, 1, 0], transition: { duration: 0.55, ease: EASE_IN_OUT, times: [0, 0.2, 0.8, 1] } },
};
