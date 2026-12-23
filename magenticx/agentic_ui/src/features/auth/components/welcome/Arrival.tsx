// Built from scratch: the pet's first appearance, a falling star that lands,
// flashes and is the pet — the welcome's own moment, around the shared Companion.
import { useEffect, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import type { CompanionState } from "@/shared/lib/types";
import { PET_NAME } from "@/shared/lib/consts";
import { Companion } from "@/shared/ui/companion";

/** How long the arriving star falls before the pet appears. */
const FALL_MS = 900;

/**
 * The pet's arrival: a falling star that lands, flashes, and is the pet.
 * Under reduced motion the pet is simply there. The Companion wears the
 * active theme's orb (it reads next-themes), so a theme picked later in the
 * story dresses it at once.
 */
export function Arrival({ size, state }: { size: number; state: CompanionState }) {
  const { t } = useTranslation("auth");
  const reduce = useReducedMotion();
  const [landed, setLanded] = useState(Boolean(reduce));
  useEffect(() => {
    if (landed) return;
    const t = window.setTimeout(() => setLanded(true), FALL_MS);
    return () => window.clearTimeout(t);
  }, [landed]);
  return (
    <div className="relative" style={{ width: size, height: size }}>
      {!landed && !reduce ? (
        <motion.div
          data-welcome-star=""
          className="pointer-events-none absolute left-1/2 top-1/2"
          initial={{ x: 460, y: -330, opacity: 0 }}
          animate={{ x: 0, y: 0, opacity: [0, 1, 1] }}
          transition={{ duration: FALL_MS / 1000, ease: [0.55, 0, 0.9, 0.5] }}
        >
          {/* The head at the origin, the tail trailing back up-right along the path. */}
          <div className="absolute left-0 top-0 h-[2px] w-44 origin-left -translate-y-1/2 rotate-[-35.6deg] rounded-full bg-gradient-to-r from-white via-white/50 to-transparent" />
          <div className="absolute -left-1.5 -top-1.5 size-3 rounded-full bg-white shadow-[0_0_18px_6px_hsl(var(--primary-glow)/0.8)]" />
        </motion.div>
      ) : null}
      {landed && !reduce ? (
        <motion.div
          className="pointer-events-none absolute inset-0 rounded-full bg-white/70 blur-2xl"
          initial={{ scale: 0.2, opacity: 0.9 }}
          animate={{ scale: 1.8, opacity: 0 }}
          transition={{ duration: 0.8, ease: "easeOut" }}
        />
      ) : null}
      <motion.div
        initial={false}
        animate={landed ? { scale: 1, opacity: 1 } : { scale: 0.15, opacity: 0 }}
        transition={{ type: "spring", stiffness: 220, damping: 14 }}
      >
        <Companion state={landed ? state : "waking"} size={size} glow reactive label={t("welcome.companion", { pet: PET_NAME })} />
      </motion.div>
    </div>
  );
}
