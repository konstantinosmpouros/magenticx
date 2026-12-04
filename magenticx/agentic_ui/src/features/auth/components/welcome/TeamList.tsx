// Built from scratch: the phone form of the welcome's constellation — a column
// of stars joined by one drawn line, measured from the stars themselves.
import { useLayoutEffect, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { landAt, launchAt } from "@/features/auth/lib/welcome";
import type { WelcomeTeamMember } from "@/shared/lib/types";

import { AfterLanding, Landing } from "./ShootingStar";
import { TeamLabel, TeamStar } from "./TeamStar";

type TeamProps = {
  team: WelcomeTeamMember[];
  open: string | null;
  onToggle: (id: string) => void;
};

/** The team on a phone: a column of stars under the pet, joined by one line. */
export function TeamList({ team, open, onToggle }: TeamProps) {
  const reduce = useReducedMotion();
  const box = useRef<HTMLDivElement>(null);
  const [points, setPoints] = useState("");
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // The line runs through the stars' centres, read from their own boxes
    // (inside this list only), so it follows the labels' real heights.
    const read = () => {
      const base = el.getBoundingClientRect();
      const centres = [...el.querySelectorAll<HTMLElement>("[data-team-star]")].map((star) => {
        const r = star.getBoundingClientRect();
        return `${r.left + r.width / 2 - base.left},${r.top + r.height / 2 - base.top}`;
      });
      setPoints(centres.join(" "));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [team.length]);
  return (
    <div ref={box} className="relative mx-auto w-full max-w-xs">
      <svg className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
        {points ? (
          <motion.polyline
            points={points}
            fill="none"
            className="stroke-white/25"
            strokeWidth={1.25}
            initial={reduce ? { opacity: 0 } : { pathLength: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ delay: reduce ? 0 : landAt(team.length - 1), duration: reduce ? 0.3 : 1, ease: "easeInOut" }}
          />
        ) : null}
      </svg>
      <ul className="relative flex flex-col gap-5">
        {team.map((m, i) => (
          <li key={m.id} className="flex items-start gap-4 text-left">
            <Landing delay={launchAt(i)} from={{ x: 240, y: -280 }}>
              <TeamStar member={m} open={open === m.id} onToggle={() => onToggle(m.id)} />
            </Landing>
            <AfterLanding i={i} className="pt-1">
              <TeamLabel member={m} open={open === m.id} />
            </AfterLanding>
          </li>
        ))}
      </ul>
    </div>
  );
}
