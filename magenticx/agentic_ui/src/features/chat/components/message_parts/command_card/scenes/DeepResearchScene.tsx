/**
 * Deep research's scene, at night in every theme: each question of the plan is
 * a star, and a telescope turns to the one being looked into; the stars behind
 * it light up and are joined, and every source is one more small star in the
 * sky. At the end the same figure is stamped on a bound report, beside what it
 * asked.
 *
 * The telescope's turn lasts 1.1 s, longer than the 0.4 s our motion keeps to:
 * a deliberate exception. A question takes minutes, a turn comes once for
 * each, and a heavy instrument that snaps round is not one.
 */
import { useMemo } from "react";
import { motion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import type { ResearchQuestion } from "@/features/chat/lib/researchView";
import { SCENE_HEIGHT } from "../CommandCard";
import { useCardTransition } from "../cardMotion";

const SLOW = { duration: 1.1, ease: [0.45, 0, 0.2, 1] as const };
const SETTLE = { duration: 0.4, ease: EASE_ENTER };

/** The figure of six stars (parts of the scene); fewer questions take some of them, from end to end. */
const FIGURE = [
  [0.35, 0.62],
  [0.45, 0.27],
  [0.58, 0.5],
  [0.69, 0.2],
  [0.81, 0.46],
  [0.92, 0.2],
] as const;
/** The plan's own limit; questions past it would share a star, so they are left to the details. */
const MAX_STARS = FIGURE.length;
/** More small stars than this say nothing more. */
const MAX_SOURCES = 60;

const BOOK = { x: 28, y: 15, width: 108, height: 144 };
/** The telescope's joint. */
const JOINT_Y = 116;

/** Where a source's small star stands, from its number alone: it never moves, and every render agrees. */
function sourceStar(index: number) {
  const part = (salt: number) => {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  return { x: 0.03 + part(1) * 0.94, y: 0.05 + part(2) * 0.72, r: 0.5 + part(3) * 0.6 };
}

export function DeepResearchScene({
  width,
  title,
  questions,
  sources,
  gist,
  ready,
}: {
  width: number;
  title: string;
  questions: readonly ResearchQuestion[];
  sources: number;
  /** In place of the questions beside the report, when it had no plan. */
  gist: string;
  ready: boolean;
}) {
  const transition = useCardTransition();
  const stars = questions.slice(0, MAX_STARS);
  const count = stars.length;
  const at = (index: number) => {
    const [x, y] = FIGURE[count === 1 ? 2 : Math.round((index * (MAX_STARS - 1)) / (count - 1))];
    return { x: x * width, y: y * SCENE_HEIGHT };
  };
  const active = stars.findIndex(({ status }) => status === "active");
  const ahead = stars.findIndex(({ status }) => status === "pending");
  // Writing: none is looked into any more, and it rests on the last.
  const studied = active >= 0 ? active : ahead >= 0 ? ahead : count - 1;
  const aim = count ? at(studied) : { x: 0.58 * width, y: 0.3 * SCENE_HEIGHT };
  const joint = { x: Math.round(width * 0.14), y: JOINT_Y };
  const angle = (Math.atan2(aim.y - joint.y, aim.x - joint.x) * 180) / Math.PI;
  const reach = Math.hypot(aim.x - joint.x, aim.y - joint.y) - 30;
  const lit = (index: number) => ready || stars[index].status === "done";
  const stamp = (BOOK.width - 30) / (width * 0.57);

  const sky = useMemo(() => Array.from({ length: MAX_SOURCES }, (_, index) => sourceStar(index)), []);
  const now = !ready && active >= 0 ? at(active) : null;
  return (
    <div className="absolute inset-0 bg-[linear-gradient(180deg,hsl(var(--night-sky))_20%,hsl(var(--night-sky-end)))]">
      <motion.svg
        className="absolute inset-0"
        width={width}
        height={SCENE_HEIGHT}
        initial={false}
        animate={{ opacity: ready ? 0.12 : 1 }}
        transition={transition(SETTLE)}
      >
        {sky.slice(0, sources).map(({ x, y, r }, index) => (
          <motion.circle
            key={index}
            cx={x * width}
            cy={y * SCENE_HEIGHT}
            r={r}
            className="fill-[hsl(var(--night-ink))]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.3 + r * 0.35 }}
            transition={transition(SLOW)}
          />
        ))}
      </motion.svg>

      {/* The hill, the telescope and its line of sight. */}
      <motion.div
        className="absolute inset-0"
        initial={false}
        animate={ready ? { opacity: 0, y: 24 } : { opacity: 1, y: 0 }}
        transition={transition(SETTLE)}
      >
        <svg className="absolute inset-0" width={width} height={SCENE_HEIGHT} fill="none">
          <path
            d={`M0 158 Q ${width * 0.16} 146 ${width * 0.42} 163 T ${width} 166 V ${SCENE_HEIGHT} H0Z`}
            className="fill-[hsl(var(--night-sky))]"
          />
          <path
            d={`M${joint.x} ${joint.y + 3}L${joint.x - 15} 157M${joint.x} ${joint.y + 3}L${joint.x + 15} 157M${joint.x} ${joint.y + 3}V156`}
            className="stroke-[hsl(var(--night-ink)/0.75)]"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
        <motion.div
          className="absolute h-0 w-0"
          style={{ left: joint.x, top: joint.y }}
          initial={false}
          animate={{ rotate: angle }}
          transition={transition(SLOW)}
          data-testid="research-telescope"
        >
          <motion.span
            className="absolute left-[30px] top-[-9px] h-[18px] w-[100px] origin-left bg-[linear-gradient(90deg,hsl(var(--night-star)/0.34),hsl(var(--night-star)/0.1))] [clip-path:polygon(0_22%,100%_0,100%_100%,0_78%)]"
            initial={false}
            animate={{ scaleX: reach / 100 }}
            transition={transition(SLOW)}
          />
          <svg className="absolute overflow-visible" width="1" height="1">
            <path d="M-17 -4L25 -6.5V6.5L-17 4Z" className="fill-[hsl(var(--night-ink))]" />
            <rect x="24" y="-8" width="6" height="16" rx="1.5" className="fill-[hsl(var(--night-star))]" />
            <rect x="-25" y="-2.5" width="9" height="5" rx="1" className="fill-[hsl(var(--night-ink)/0.8)]" />
            <rect x="-7" y="-10.5" width="17" height="3" rx="1.5" className="fill-[hsl(var(--night-ink)/0.8)]" />
            <circle r="3" cy="1" className="fill-[hsl(var(--night-sky))]" />
          </svg>
        </motion.div>
      </motion.div>

      {/* The bound report. */}
      <motion.div
        className="absolute"
        style={{ left: BOOK.x, top: BOOK.y, width: BOOK.width, height: BOOK.height }}
        initial={false}
        animate={ready ? { opacity: 1, y: 0 } : { opacity: 0, y: 20 }}
        transition={transition(SETTLE)}
      >
        <span className="absolute inset-0 translate-x-[9px] translate-y-[5px] rounded-[3px] bg-[color-mix(in_srgb,hsl(var(--night-cover))_70%,hsl(var(--night-sky)))] shadow-[0_14px_26px_-6px_hsl(var(--scrim)/0.8)]" />
        <span className="absolute bottom-px left-2 right-[-7px] top-1 rounded-r-[2px] bg-[repeating-linear-gradient(90deg,hsl(var(--night-ink))_0_1px,hsl(var(--night-ink)/0.72)_1px_2px)]" />
        <span className="absolute inset-0 rounded-[3px] bg-[hsl(var(--night-cover))]" />
        {/* The fold of the binding. */}
        <span className="absolute inset-y-0 left-0 w-[9px] rounded-l-[3px] bg-[linear-gradient(90deg,hsl(var(--night-sky)/0.55)_0_7px,transparent_7px_8px,hsl(var(--night-sky)/0.4)_8px_9px)]" />
        <p className="absolute left-[18px] right-2 top-3 line-clamp-4 font-serif text-[13px] leading-[17px] text-[hsl(var(--night-ink))] [overflow-wrap:anywhere]">
          {ready ? title : null}
        </p>
      </motion.div>

      {/* The questions: stars, joined as they are answered; at the end the figure is on the cover. */}
      <motion.div
        className="absolute inset-0 origin-top-left"
        initial={false}
        animate={
          ready
            ? {
                x: BOOK.x + 18 - FIGURE[0][0] * width * stamp,
                y: BOOK.y + 100 - 0.2 * SCENE_HEIGHT * stamp,
                scale: stamp,
              }
            : { x: 0, y: 0, scale: 1 }
        }
        transition={transition(SETTLE)}
      >
        {now ? (
          // An element of its own over the sky, so its breathing is the compositor's work alone.
          <span
            className="card-loop card-breathe absolute -ml-[13px] -mt-[13px] h-[26px] w-[26px] rounded-full bg-[hsl(var(--night-star)/0.35)]"
            style={{ left: now.x, top: now.y }}
          />
        ) : null}
        <svg className="absolute inset-0 overflow-visible" width={width} height={SCENE_HEIGHT} fill="none">
          {stars.map(({ id }, index) => {
            if (!index) return null;
            const a = at(index - 1);
            const b = at(index);
            const joined = ready || (lit(index - 1) && (lit(index) || index === active));
            return (
              <motion.line
                key={id}
                x1={a.x}
                y1={a.y}
                x2={b.x}
                y2={b.y}
                className="stroke-[hsl(var(--night-star))]"
                strokeWidth={ready ? 3.5 : 1.25}
                initial={false}
                animate={{ opacity: joined ? 0.7 : 0 }}
                transition={transition(SLOW)}
              />
            );
          })}
          {stars.map(({ id }, index) => {
            const { x, y } = at(index);
            return (
              <g key={id} transform={`translate(${x} ${y})`} data-testid="research-star" data-lit={lit(index) || undefined}>
                <circle
                  r={ready ? 8 : 5}
                  className="fill-[hsl(var(--night-sky))] stroke-[hsl(var(--night-ink)/0.75)]"
                  strokeWidth={ready ? 3 : 1.25}
                />
                <motion.circle
                  r={ready ? 9 : 5.5}
                  className="fill-[hsl(var(--night-star))]"
                  initial={false}
                  animate={{ opacity: lit(index) ? 1 : index === active ? 0.55 : 0 }}
                  transition={transition(SLOW)}
                />
              </g>
            );
          })}
        </svg>
      </motion.div>

      <motion.div
        className="absolute right-5 top-0 flex h-full flex-col justify-center font-serif text-[13px] leading-[19px] text-[hsl(var(--night-ink))]"
        style={{ left: BOOK.x + BOOK.width + 30 }}
        initial={false}
        animate={{ opacity: ready ? 1 : 0 }}
        transition={transition({ duration: 0.3, delay: ready ? 0.15 : 0 })}
      >
        {!ready ? null : count ? (
          stars.map(({ id, text }, index) => (
            <p
              key={id}
              className={cn(
                "flex items-baseline gap-2.5 py-[3px]",
                index < count - 1 && "border-b border-[hsl(var(--night-ink)/0.16)]",
              )}
            >
              <span className="w-2 shrink-0 tabular-nums text-[hsl(var(--night-star))]">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate">{text}</span>
            </p>
          ))
        ) : (
          <p className="line-clamp-6 [overflow-wrap:anywhere]">{gist}</p>
        )}
      </motion.div>
    </div>
  );
}
