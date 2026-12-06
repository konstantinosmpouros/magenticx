// Built from scratch: the welcome's last chapter as a constellation around the
// pet (the approved mock-up) — five stars, each joined to the pet by a thin
// gradient line, falling into place one after another. No prebuilt graph fits
// a decorative layout that rides on an animating pet.
import { motion, useReducedMotion } from "framer-motion";

import { landAt, LINE_DRAW_S } from "@/features/auth/lib/welcome";
import { STAR_RADIUS, type HubLayout, type HubPoint } from "@/features/auth/lib/welcomeHub";
import type { WelcomeArea } from "@/shared/lib/types";

import { TeamStar } from "./TeamStar";

type HubProps = {
  areas: WelcomeArea[];
  layout: HubLayout;
  petSize: number;
  open: string | null;
  onToggle: (id: string) => void;
};

/** The line's gap from the pet's edge, and from the star's. */
const LINE_OFF_PET = 10;
const LINE_OFF_STAR = 5;

/** A line from the pet's edge (never across its face) to just short of a star. */
function lineTo(star: HubPoint, petRadius: number) {
  const d = Math.hypot(star.x, star.y) || 1;
  const [ux, uy] = [star.x / d, star.y / d];
  const from = petRadius + LINE_OFF_PET;
  const to = d - STAR_RADIUS - LINE_OFF_STAR;
  return { x1: ux * from, y1: uy * from, x2: ux * to, y2: uy * to };
}

/** Where a star's shooting star comes from: high above, leaning the way it lands. */
const fallFrom = (star: HubPoint) => ({ x: star.x < 0 ? -320 : star.x > 0 ? 320 : 280, y: -360 });

/**
 * The chapter from 640px wide, drawn around the pet's centre (so it rides
 * wherever the pet is). A faint dotted ring fades in around the pet; then
 * the stars arrive one after another as shooting stars, each becoming its
 * star where it lands, and its line to the pet draws in. Lines run violet to
 * cyan, brighter to the stars picked for you. Under reduced motion it all
 * fades in, with nothing moving.
 */
export function TeamHub({ areas, layout, petSize, open, onToggle }: HubProps) {
  const reduce = useReducedMotion();
  return (
    <div className="absolute left-1/2 top-1/2 size-0">
      <svg className="pointer-events-none absolute overflow-visible" width="1" height="1" aria-hidden="true">
        <defs>
          {areas.map((area, i) => {
            const { x1, y1, x2, y2 } = lineTo(layout.nodes[i], petSize / 2);
            return (
              <linearGradient key={area.id} id={`welcome-line-${i}`} gradientUnits="userSpaceOnUse" x1={x1} y1={y1} x2={x2} y2={y2}>
                <stop offset="0" className="[stop-color:hsl(var(--primary))]" />
                <stop offset="1" className="[stop-color:hsl(var(--welcome-for-you))]" />
              </linearGradient>
            );
          })}
        </defs>

        <motion.circle
          r={layout.orbit}
          fill="none"
          className="stroke-white/[0.09]"
          strokeWidth={1}
          strokeDasharray="2 6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: reduce ? 0 : 0.5, duration: 0.8 }}
        />

        {areas.map((area, i) => {
          const { x1, y1, x2, y2 } = lineTo(layout.nodes[i], petSize / 2);
          const shown = area.forYou ? 0.95 : 0.55;
          return (
            <motion.line
              key={area.id}
              x1={x1}
              y1={y1}
              x2={x2}
              y2={y2}
              stroke={`url(#welcome-line-${i})`}
              strokeWidth={1.4}
              strokeLinecap="round"
              initial={reduce ? { opacity: 0 } : { pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: shown }}
              transition={{
                delay: reduce ? 0 : landAt(i),
                duration: reduce ? 0.3 : LINE_DRAW_S,
                ease: "easeOut",
              }}
            />
          );
        })}
      </svg>

      {areas.map((area, i) => {
        const node = layout.nodes[i];
        return (
          <div
            key={area.id}
            className="absolute"
            style={{ left: node.x - node.width / 2, top: node.y - STAR_RADIUS, width: node.width }}
          >
            <TeamStar
              area={area}
              index={i}
              from={fallFrom(node)}
              open={open === area.id}
              onToggle={() => onToggle(area.id)}
              className="w-full"
            />
          </div>
        );
      })}
    </div>
  );
}
