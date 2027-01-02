/**
 * The sky on the cover of a Deep research's book, at night in every theme: one
 * small star for every source it has read, and while it works a telescope turned
 * to the question it studies, in the contents beside the cover.
 *
 * Its light falls evenly: it starts at the lens, widens, and ends on the cover's
 * edge exactly as tall as that question's row and as strong as the row's own
 * light, for the first row as for the last. So nothing of it passes the row,
 * the edge or the card's corner. Each row has a light of its own, and one fades
 * into the next while the telescope turns: only opacity and a rotation move.
 *
 * On a phone the contents are under the cover, not beside it: there the
 * telescope stands still at the cover's end, without a light, and the row says by
 * itself that it is the one.
 *
 * The telescope's turn lasts 1.1 s, longer than the 0.4 s our motion keeps to:
 * a deliberate exception. A question takes minutes, a turn comes once for
 * each, and a heavy instrument that snaps round is not one.
 */
import { useId } from "react";
import { motion } from "framer-motion";

import { BOOK, MAX_ROWS, rowHeight } from "@/features/chat/lib/researchBook";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useCardTransition } from "../cardMotion";

const SLOW = { duration: 1.1, ease: [0.45, 0, 0.2, 1] as const };
const SETTLE = { duration: 0.4, ease: EASE_ENTER };

/** More small stars than this say nothing more. */
const MAX_STARS = 60;

/** A number from 0 to 1 that is always the same for the same star: it never moves, and every render agrees. */
function part(index: number, salt: number): number {
  const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

/** The cover's stars, never on its words, where one reads as an accent. */
const STARS = Array.from({ length: 400 }, (_, index) => ({
  x: 6 + part(index, 1) * 164,
  y: 8 + part(index, 2) * (BOOK.height - 14),
  r: 0.5 + part(index, 3) * 0.7,
}))
  .filter(({ x, y }) => !(y < 62 && x < 66) && !(y > 62 && y < 212 && x < 150) && !(y > BOOK.height - 66 && x < 146))
  .slice(0, MAX_STARS);

/** The telescope's joint on the cover, and its lens: how far out, and half as wide. */
const JOINT = { x: 144, y: BOOK.height - 90 };
const LENS = { at: 24, half: 6 };
/** How it stands when it looks at no row (degrees). */
const RESTING = -52;

/** The telescope at the origin, pointing right. */
const Tube = () => (
  <>
    <path d="M-15 -3.6L21 -5.8V5.8L-15 3.6Z" className="fill-[hsl(var(--night-ink))]" />
    <rect x="20" y="-7" width="5" height="14" rx="1.5" className="fill-[hsl(var(--night-star))]" />
    <rect x="-22" y="-2.2" width="8" height="4.4" rx="1" className="fill-[hsl(var(--night-ink)/0.8)]" />
    <circle r="2.6" className="fill-[hsl(var(--night-sky))]" />
  </>
);

/** Its three legs, from the joint at the origin down. */
const Legs = () => (
  <path
    d="M0 2L-13 34M0 2L13 34M0 2V33"
    className="stroke-[hsl(var(--night-ink)/0.75)]"
    strokeWidth="2"
    strokeLinecap="round"
  />
);

/** The light on one row: from the two ends of the lens to the row's two ends on the cover's edge. */
function beam(index: number, height: number) {
  const top = BOOK.top + index * height;
  const middle = top + height / 2;
  const turn = Math.atan2(middle - JOINT.y, BOOK.cover - JOINT.x);
  const lens = (side: 1 | -1) =>
    `${JOINT.x + LENS.at * Math.cos(turn) - side * LENS.half * Math.sin(turn)} ${JOINT.y + LENS.at * Math.sin(turn) + side * LENS.half * Math.cos(turn)}`;
  return {
    angle: (turn * 180) / Math.PI,
    path: `M${lens(-1)}L${BOOK.cover} ${top}V${top + height}L${lens(1)}Z`,
    from: { x: JOINT.x + LENS.at * Math.cos(turn), y: JOINT.y + LENS.at * Math.sin(turn) },
    to: { x: BOOK.cover, y: middle },
  };
}

export function BookSky({
  sources,
  rows,
  aim,
}: {
  sources: number;
  /** How many questions the contents have. */
  rows: number;
  /** The row it studies; null: it looks no more, and the telescope is gone. */
  aim: number | null;
}) {
  const transition = useCardTransition();
  const id = useId();
  const height = rowHeight(rows);
  const beams = Array.from({ length: Math.min(rows, MAX_ROWS) }, (_, index) => beam(index, height));
  const stars = STARS.slice(0, sources);
  const star = ({ r }: { r: number }) => ({
    className: "fill-[hsl(var(--night-ink))]",
    initial: { opacity: 0 },
    animate: { opacity: 0.25 + r * 0.35 },
    transition: transition(SLOW),
  });
  return (
    <>
      <svg
        aria-hidden
        className="absolute left-0 top-0 hidden [@container(min-width:25rem)]:block"
        width={BOOK.cover}
        height={BOOK.height}
        fill="none"
        data-testid="research-sky"
      >
        {stars.map((one, index) => (
          <motion.circle key={index} cx={one.x} cy={one.y} r={one.r} {...star(one)} />
        ))}
        {beams.map(({ path, from, to }, index) => (
          <g key={index}>
            <linearGradient id={`${id}${index}`} x1={from.x} y1={from.y} x2={to.x} y2={to.y} gradientUnits="userSpaceOnUse">
              <stop stopColor="hsl(var(--night-star))" stopOpacity="0.4" />
              <stop offset="1" stopColor="hsl(var(--night-star))" stopOpacity="0.26" />
            </linearGradient>
            <motion.path
              d={path}
              fill={`url(#${id}${index})`}
              initial={false}
              animate={{ opacity: index === aim ? 1 : 0 }}
              transition={transition({ ...SETTLE, delay: index === aim ? 0.45 : 0 })}
              data-testid="research-beam"
              data-on={index === aim || undefined}
            />
          </g>
        ))}
      </svg>
      <motion.div
        aria-hidden
        className="absolute hidden h-0 w-0 [@container(min-width:25rem)]:block"
        style={{ left: JOINT.x, top: JOINT.y }}
        initial={false}
        animate={{ opacity: aim === null ? 0 : 1 }}
        transition={transition(SETTLE)}
      >
        <svg className="absolute overflow-visible" width="1" height="1" fill="none">
          <Legs />
        </svg>
        <motion.div
          className="absolute h-0 w-0"
          initial={false}
          animate={{ rotate: beams[aim ?? beams.length - 1]?.angle ?? RESTING }}
          transition={transition(SLOW)}
          data-testid="research-telescope"
        >
          <svg className="absolute overflow-visible" width="1" height="1">
            <Tube />
          </svg>
        </motion.div>
      </motion.div>
      <svg
        aria-hidden
        className="absolute bottom-0 right-0 [@container(min-width:25rem)]:hidden"
        width="104"
        height="150"
        fill="none"
      >
        {stars.slice(0, MAX_STARS / 2).map((one, index) => (
          <motion.circle key={index} cx={4 + part(index, 1) * 94} cy={4 + part(index, 2) * 142} r={one.r} {...star(one)} />
        ))}
        <motion.g initial={false} animate={{ opacity: aim === null ? 0 : 1 }} transition={transition(SETTLE)}>
          <g transform="translate(62 96)">
            <Legs />
            <g transform={`rotate(${RESTING})`}>
              <Tube />
            </g>
          </g>
        </motion.g>
      </svg>
    </>
  );
}
