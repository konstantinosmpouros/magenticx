/*
 * Built from scratch: no ready-made component draws a costume change. The
 * beat between two personas: a quick puff of clouds and sparkles around the
 * pet while it ducks, so one disguise leaving and the next arriving read as
 * one move. Transform and opacity only, 400 ms.
 */
import { motion } from "framer-motion";

import { EASE_OUT, SPARK } from "@/features/chat/lib/privatePetArt";

/** The clouds: where each one drifts to (from near the centre) and its radius. */
const CLOUDS = [
  [-30, -6, 13],
  [28, -10, 12],
  [-18, -26, 10],
  [16, -28, 11],
  [-34, 16, 10],
  [32, 14, 11],
  [0, 26, 12],
  [0, -34, 9],
];
const SPARKLES = [
  [-40, -30],
  [42, -24],
  [36, 34],
];

/** One puff; mount it with a new key for each change, unmount it after ~450 ms. */
export function PersonaPuff() {
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-[-25%] size-[150%] overflow-visible" viewBox="-60 -60 120 120">
      {CLOUDS.map(([x, y, r], i) => (
        <motion.circle
          key={i}
          r={r}
          initial={{ x: x * 0.25, y: y * 0.25, scale: 0.3, opacity: 0.95 }}
          animate={{ x, y, scale: 1, opacity: 0 }}
          transition={{ duration: 0.4, ease: EASE_OUT }}
          style={{ fill: i % 2 ? "hsl(var(--foreground) / 0.8)" : "hsl(var(--primary) / 0.55)" }}
        />
      ))}
      {SPARKLES.map(([x, y], i) => (
        <motion.path
          key={`s${i}`}
          d={SPARK}
          initial={{ x: x * 0.4, y: y * 0.4, scale: 0, opacity: 1 }}
          animate={{ x, y, scale: [0, 1.3, 0], opacity: [1, 1, 0] }}
          transition={{ duration: 0.4, delay: 0.05 }}
          style={{ fill: "hsl(var(--primary-glow))" }}
        />
      ))}
    </svg>
  );
}
