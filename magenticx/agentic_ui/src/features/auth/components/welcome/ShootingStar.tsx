// Built from scratch: a shooting star that falls onto a spot and becomes what
// lands there is the welcome's own motif (the sign-in sky's falling stars,
// NightSky, are canvas-drawn and cannot land on an element).
import { useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { landAt, STAR_FALL_S } from "@/features/auth/lib/welcome";

type Offset = { x: number; y: number };

/** A shooting star from `from` (px, relative to where it lands) to its spot; the tail trails back along the path. */
export function ShootingStar({ from, delay }: { from: Offset; delay: number }) {
  const angle = (Math.atan2(from.y, from.x) * 180) / Math.PI;
  return (
    <motion.div
      data-welcome-star=""
      className="pointer-events-none absolute left-1/2 top-1/2 z-10"
      initial={{ x: from.x, y: from.y, opacity: 0 }}
      animate={{ x: 0, y: 0, opacity: [0, 1, 1] }}
      transition={{ delay, duration: STAR_FALL_S, ease: [0.55, 0, 0.9, 0.5] }}
    >
      <div
        className="absolute left-0 top-0 h-[2px] w-32 origin-left -translate-y-1/2 rounded-full bg-gradient-to-r from-white via-white/50 to-transparent"
        style={{ rotate: `${angle}deg` }}
      />
      <div className="absolute -left-1 -top-1 size-2 rounded-full bg-white shadow-[0_0_14px_5px_hsl(var(--primary-glow)/0.8)]" />
    </motion.div>
  );
}

/**
 * Holds its child back until a shooting star has landed on its spot, then
 * pops it in with a flash. Under reduced motion there is no star: the child
 * is simply there.
 */
export function Landing({ delay, from, children }: { delay: number; from: Offset; children: ReactNode }) {
  const reduce = useReducedMotion();
  const [landed, setLanded] = useState(Boolean(reduce));
  useEffect(() => {
    if (landed) return;
    const t = window.setTimeout(() => setLanded(true), (delay + STAR_FALL_S) * 1000);
    return () => window.clearTimeout(t);
  }, [landed, delay]);
  return (
    <div className="relative">
      {landed || reduce ? null : <ShootingStar from={from} delay={delay} />}
      {landed && !reduce ? (
        <motion.span
          className="pointer-events-none absolute inset-0 rounded-full bg-white/80 blur-lg"
          initial={{ scale: 0.3, opacity: 0.9 }}
          animate={{ scale: 2.2, opacity: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
        />
      ) : null}
      <motion.div
        initial={false}
        animate={landed ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.3 }}
        transition={{ type: "spring", stiffness: 260, damping: 15 }}
      >
        {children}
      </motion.div>
    </div>
  );
}

/** Appears just after the i-th star lands. */
export function AfterLanding({ i, children, className }: { i: number; children: ReactNode; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduce ? 0 : landAt(i) + 0.1, duration: 0.35, ease: "easeOut" }}
    >
      {children}
    </motion.div>
  );
}
