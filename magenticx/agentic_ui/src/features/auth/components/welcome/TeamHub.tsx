// Built from scratch: the team as a constellation around the pet, drawn like
// the app's agent map (the pet the hub, a line to every agent) but on the
// welcome's sky, each star falling into place. No prebuilt graph fits a
// five-point decorative layout that rides on an animating pet.
import { motion, useReducedMotion } from "framer-motion";

import { landAt, launchAt } from "@/features/auth/lib/welcome";
import type { WelcomeTeamMember } from "@/shared/lib/types";

import { Landing, AfterLanding } from "./ShootingStar";
import { TeamLabel, TeamStar } from "./TeamStar";

type TeamProps = {
  team: WelcomeTeamMember[];
  open: string | null;
  onToggle: (id: string) => void;
};

/** Distance from the pet's centre where a line starts, and short of the star where it ends. */
const LINE_FROM_PET = 74;
const LINE_SHORT_OF_STAR = 30;

/**
 * The team around the pet (desktop): the pet is the hub, a line from it to
 * every agent. Lines to the agents picked for you glow and carry a spark
 * outwards; your own agent is an empty, dashed star. Drawn around the pet's
 * centre, so it rides wherever the pet is.
 */
export function TeamHub({ team, open, onToggle, viewportWidth }: TeamProps & { viewportWidth: number }) {
  const reduce = useReducedMotion();
  const sx = Math.min(310, (viewportWidth - 280) / 2);
  const spots = [
    { x: -sx, y: -130 },
    { x: sx, y: -130 },
    { x: -sx - 20, y: 75 },
    { x: sx + 20, y: 75 },
    { x: 0, y: 175 },
  ];
  // The own-agent star always takes the bottom spot, whatever the team's size.
  const spotOf = (i: number) => (team[i]?.own ? spots[4] : spots[i]);
  return (
    <div className="absolute left-1/2 top-1/2">
      <svg className="pointer-events-none absolute overflow-visible" width="1" height="1" aria-hidden="true">
        {team.map((m, i) => {
          const { x, y } = spotOf(i);
          const d = Math.hypot(x, y);
          const [ux, uy] = [x / d, y / d];
          const [x1, y1] = [ux * LINE_FROM_PET, uy * LINE_FROM_PET];
          const [x2, y2] = [x - ux * LINE_SHORT_OF_STAR, y - uy * LINE_SHORT_OF_STAR];
          return (
            <g key={m.id}>
              {m.own ? (
                <motion.line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  className="stroke-white/30"
                  strokeWidth={1.1}
                  strokeDasharray="4 5"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ delay: reduce ? 0 : landAt(i), duration: 0.6 }}
                />
              ) : (
                <motion.line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  className={m.forYou ? "stroke-[hsl(var(--primary-glow)/0.75)]" : "stroke-white/20"}
                  strokeWidth={m.forYou ? 1.6 : 1.1}
                  initial={reduce ? { opacity: 0 } : { pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: 1, opacity: 1 }}
                  transition={{ delay: reduce ? 0 : landAt(i), duration: 0.6, ease: "easeOut" }}
                />
              )}
              {m.forYou && !reduce ? (
                <motion.circle
                  r={2.5}
                  cx={x1}
                  cy={y1}
                  className="fill-white"
                  // Start values for cx/cy too: without them framer writes an empty attribute first.
                  initial={{ opacity: 0, cx: x1, cy: y1 }}
                  animate={{ cx: [x1, x2], cy: [y1, y2], opacity: [0, 1, 0] }}
                  transition={{
                    delay: landAt(i) + 0.8,
                    duration: 1.3,
                    repeat: Infinity,
                    repeatDelay: 1.6,
                    ease: "easeInOut",
                  }}
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      {team.map((m, i) => {
        const spot = spotOf(i);
        return (
          <div
            key={m.id}
            className="absolute flex w-[200px] flex-col items-center"
            style={{ left: spot.x - 100, top: spot.y - 24 }}
          >
            {/* Falling in from above, leaning the way it lands: left stars from the upper left. */}
            <Landing delay={launchAt(i)} from={{ x: spot.x < 0 ? -340 : spot.x > 0 ? 340 : 280, y: -360 }}>
              <TeamStar member={m} open={open === m.id} onToggle={() => onToggle(m.id)} />
            </Landing>
            <AfterLanding i={i} className="mt-2.5 w-full">
              <TeamLabel member={m} open={open === m.id} center />
            </AfterLanding>
          </div>
        );
      })}
    </div>
  );
}
