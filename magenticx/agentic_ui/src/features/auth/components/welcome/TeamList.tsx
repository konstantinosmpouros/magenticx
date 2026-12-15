// Built from scratch: the welcome's last chapter on a phone — the same five
// stars as the constellation, as a column under the pet: one branch line runs
// down from the pet through the stars, each star a row with its name and
// line. A tapped star unfolds what it can do right under its own line.
import { motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { CONSTELLATION_DRAWN_S, detailIdOf, launchAt } from "@/features/auth/lib/welcome";
import type { WelcomeArea } from "@/shared/lib/types";

import { AfterLanding, Landing } from "./ShootingStar";
import { AreaDetail, AreaLabel, StarOrb } from "./TeamStar";

type ListProps = {
  areas: WelcomeArea[];
  open: string | null;
  onToggle: (id: string) => void;
};

/**
 * The column: the branch line draws down from the pet, then each star falls
 * onto it in turn, its label fading in beside it. Under reduced motion it
 * all fades in.
 */
export function TeamList({ areas, open, onToggle }: ListProps) {
  const { t } = useTranslation("auth");
  const reduce = useReducedMotion();
  return (
    <div className="relative mx-auto w-full max-w-md text-left">
      {/* The branch line, through the stars' centres (a star is 44px wide, its row padded 4px). */}
      <motion.span
        aria-hidden
        className="pointer-events-none absolute bottom-8 left-[26px] top-0 w-px origin-top bg-gradient-to-b from-[hsl(var(--primary)/0.7)] to-[hsl(var(--welcome-for-you)/0.5)]"
        initial={reduce ? { opacity: 0 } : { scaleY: 0, opacity: 0 }}
        animate={{ scaleY: 1, opacity: 1 }}
        transition={{ delay: reduce ? 0 : launchAt(0), duration: reduce ? 0.3 : CONSTELLATION_DRAWN_S - launchAt(0), ease: "easeOut" }}
      />
      <ul className="space-y-2">
        {areas.map((area, i) => {
          const isOpen = open === area.id;
          return (
            <li key={area.id}>
              <button
                type="button"
                data-team-star=""
                aria-expanded={isOpen}
                aria-controls={detailIdOf(area)}
                aria-label={t("welcome.starDetail", { name: area.name })}
                onClick={() => onToggle(area.id)}
                className="group flex w-full items-center gap-3.5 rounded-2xl p-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                <Landing delay={launchAt(i)} from={{ x: 200, y: -260 }}>
                  <StarOrb area={area} open={isOpen} size="sm" />
                </Landing>
                <AfterLanding i={i} className="min-w-0 flex-1">
                  <AreaLabel area={area} align="left" />
                </AfterLanding>
              </button>
              <div className="pl-[62px]">
                <AreaDetail area={area} open={isOpen} id={detailIdOf(area)} align="left" />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
