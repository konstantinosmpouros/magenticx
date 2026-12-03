/*
 * Built from scratch: no ready-made component (shadcn, Radix, AI Elements,
 * shadcn.io) draws a costume on a character. These are the building blocks
 * of the private personas' disguises (see PersonaOverlay.tsx): an animated
 * SVG group and the fills the pieces share. All drawn in the Companion body's
 * 100x100 space, in the app's tokens (features/chat/lib/privatePetArt.ts).
 */
import type { ReactNode } from "react";
import { motion, type Variants } from "framer-motion";

import { CALM, GLINT, HAT_LOW, HAT_TOP, LENS_LOW, LENS_TOP, STRIPE, TWEED, TWEED_LINE, glintVariants, partVariants } from "@/features/chat/lib/privatePetArt";

type DisguisePartProps = {
  /** hidden / shown / gone plus the acts this piece plays in (privatePetArt.ts factories). */
  variants: Variants;
  /** The act playing: the piece moves if it has a variant of that name, else rests. */
  act: string | null;
  reduce: boolean;
  /** The transform origin, in % of the piece's own box. */
  origin?: string;
  children: ReactNode;
};

/**
 * One animated piece of a disguise (a hat, a collar, a pair of glasses): it
 * arrives (hidden → shown), plays the acts it has a variant for and leaves
 * with its exit (gone) when its persona's AnimatePresence lets it go.
 */
export function DisguisePart({ variants, act, reduce, origin = "50% 50%", children }: DisguisePartProps) {
  const ready = partVariants(variants, reduce);
  return (
    <motion.g
      variants={ready}
      initial={reduce ? false : "hidden"}
      animate={act && ready[act] ? act : "shown"}
      exit="gone"
      style={{ transformOrigin: origin }}
    >
      {children}
    </motion.g>
  );
}

/** A hat's felt: lighter at the crown, the pet's deep ink at the brim. */
export function HatGradient({ id }: { id: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" style={{ stopColor: HAT_TOP }} />
      <stop offset="100%" style={{ stopColor: HAT_LOW }} />
    </linearGradient>
  );
}

/** Tinted lenses: the eyes still glow through them. */
export function LensGradient({ id }: { id: string }) {
  return (
    <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" style={{ stopColor: LENS_TOP }} />
      <stop offset="100%" style={{ stopColor: LENS_LOW }} />
    </linearGradient>
  );
}

/** Pinstripes on the deep ink (a hat band, a bow tie). */
export function PinstripePattern({ id }: { id: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="2.2" height="6" patternTransform="rotate(10)">
      <rect width="2.2" height="6" style={{ fill: CALM }} />
      <rect x="0.95" width="0.32" height="6" style={{ fill: STRIPE }} />
    </pattern>
  );
}

/** A tweed weave (a newsboy cap). */
export function TweedPattern({ id }: { id: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="3" height="3" patternTransform="rotate(35)">
      <rect width="3" height="3" style={{ fill: TWEED }} />
      <rect width="1.5" height="0.45" style={{ fill: TWEED_LINE, opacity: 0.55 }} />
      <rect x="1.5" y="1.5" width="1.5" height="0.45" style={{ fill: TWEED_LINE, opacity: 0.35 }} />
    </pattern>
  );
}

/** The light that sweeps across a pair of lenses, clipped to them (`clip`: their clipPath id). */
export function LensGlint({ clip, act, reduce }: { clip: string; act: string | null; reduce: boolean }) {
  return (
    <g clipPath={`url(#${clip})`}>
      <DisguisePart variants={glintVariants} act={act} reduce={reduce}>
        <path d="M 22 32 L 28 32 L 19 62 L 13 62 Z M 30 32 L 32 32 L 23 62 L 21 62 Z" style={{ fill: GLINT }} />
      </DisguisePart>
    </g>
  );
}
