// Built from scratch: the sign-in card's dissolve into stardust is a one-off
// particle burst over a measured box; no prebuilt component draws that.
import { useState } from "react";
import { motion } from "framer-motion";

import type { ScreenRect } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

/** How many motes rise out of the card. */
const MOTES = 170;

/**
 * The sign-in card turning to stars: motes rise out of the card's box while
 * the card itself is wiped away left to right (styles/welcome.css). Each mote
 * leaves where the wipe has just passed. Never rendered under reduced motion.
 */
export function Stardust({ rect }: { rect: ScreenRect }) {
  const [motes] = useState(() =>
    Array.from({ length: MOTES }, () => {
      const fx = Math.random();
      return {
        left: rect.left + fx * rect.width,
        top: rect.top + Math.random() * rect.height,
        size: 1 + Math.random() * 2.4,
        glow: Math.random() < 0.35,
        dx: (Math.random() - 0.5) * 70,
        dy: -(60 + Math.random() * 200),
        // Follows the wipe: dust leaves the card where it has just been erased.
        delay: fx * 0.55 + Math.random() * 0.12,
        duration: 0.9 + Math.random() * 0.6,
      };
    }),
  );
  return (
    <div data-welcome-dust="" className="pointer-events-none fixed inset-0" aria-hidden="true">
      {motes.map((m, i) => (
        <motion.span
          key={i}
          className={cn(
            "absolute rounded-full",
            m.glow ? "bg-[hsl(var(--primary-glow))] shadow-[0_0_6px_1px_hsl(var(--primary-glow)/0.8)]" : "bg-white",
          )}
          style={{ left: m.left, top: m.top, width: m.size, height: m.size }}
          initial={{ opacity: 0, x: 0, y: 0, scale: 0.6 }}
          animate={{ opacity: [0, 1, 0.9, 0], x: m.dx, y: m.dy, scale: [0.6, 1.3, 0.9, 0.3] }}
          transition={{ delay: m.delay, duration: m.duration, ease: "easeOut", times: [0, 0.15, 0.6, 1] }}
        />
      ))}
    </div>
  );
}
