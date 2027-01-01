/**
 * Research's scene, in daylight: the question it looks into now, and round it
 * the sites it has read, each coming to its place as it is found. When the
 * report is in, its summary rises as a sheet and the sites line up beside it.
 *
 * The icons are the app's own (`SiteIcon`: our origin only); a site without
 * one shows its first letter.
 */
import { AnimatePresence, motion } from "framer-motion";

import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { SiteIcon } from "@/shared/ui/site-icon";
import { SCENE_HEIGHT } from "../CommandCard";
import { useCardTransition } from "../cardMotion";

/** Where each site stands round the question (parts of the scene): one for each side first, so few look placed too. */
const PLACES = [
  [0.25, 0.16],
  [0.75, 0.84],
  [0.75, 0.16],
  [0.25, 0.84],
  [0.09, 0.33],
  [0.91, 0.67],
  [0.585, 0.14],
  [0.415, 0.86],
  [0.415, 0.14],
  [0.91, 0.33],
  [0.585, 0.86],
  [0.09, 0.67],
] as const;
const MAX_SITES = PLACES.length;

const DISC = 28;
const EDGE = 20;
/** Three sites in a row beside the report, a few px apart. */
const IN_ROW = 3;
const ROW_STEP = 34;
const SITES_WIDTH = (IN_ROW - 1) * ROW_STEP + DISC;

export function ResearchScene({
  width,
  question,
  sites,
  gist,
  ready,
}: {
  width: number;
  question: string;
  /** The hosts of its sources in the order they were found; each keeps its place. */
  sites: readonly string[];
  /** What the report says in short; "" when it has no summary. */
  gist: string;
  ready: boolean;
}) {
  const transition = useCardTransition();
  const shown = sites.slice(0, MAX_SITES);
  const stack = (SCENE_HEIGHT - (Math.ceil(shown.length / IN_ROW) - 1) * ROW_STEP - DISC) / 2;
  const sheetWidth = width - 2 * EDGE - (shown.length ? Math.min(shown.length, IN_ROW) * ROW_STEP - (ROW_STEP - DISC) + EDGE : 0);
  return (
    <div className="absolute inset-0 bg-[linear-gradient(165deg,hsl(var(--research-ground)),hsl(var(--research-ground-end)))]">
      <AnimatePresence initial={false}>
        {ready ? null : (
          <motion.p
            key={question}
            className="absolute inset-0 m-auto grid h-[4.5rem] place-items-center text-center text-[17px] font-semibold leading-6 text-foreground"
            style={{ width: Math.min(270, width - 2 * SITES_WIDTH + 60) }}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={transition({ duration: 0.22, ease: EASE_ENTER })}
          >
            <span className="line-clamp-3 [overflow-wrap:anywhere] [text-wrap:balance]">{question}</span>
          </motion.p>
        )}
      </AnimatePresence>
      {ready ? (
        <motion.div
          className="absolute bottom-0 left-5 top-5 rounded-t-lg bg-[hsl(var(--research-sheet))] px-5 pt-4 shadow-[0_6px_24px_-6px_hsl(var(--scrim)/0.3)] ring-1 ring-border/60"
          style={{ width: sheetWidth }}
          initial={{ opacity: 0, y: 60 }}
          animate={{ opacity: 1, y: 0 }}
          transition={transition({ type: "spring", stiffness: 260, damping: 26, delay: 0.1 })}
          data-testid="research-sheet"
        >
          {gist ? (
            <p className="line-clamp-6 text-sm leading-[22px] text-[hsl(var(--research-ink))]">{gist}</p>
          ) : (
            // A report ended by a limit has no summary: lines stand for its text.
            <span className="flex flex-col gap-3 pt-1">
              {["w-full", "w-11/12", "w-full", "w-10/12", "w-3/5"].map((length, index) => (
                <span key={index} className={`h-[3px] rounded-full bg-[hsl(var(--research-ink)/0.2)] ${length}`} />
              ))}
            </span>
          )}
        </motion.div>
      ) : null}
      <AnimatePresence initial={false}>
        {shown.map((site, index) => {
          const [fx, fy] = PLACES[index];
          const x = fx * width - DISC / 2;
          const y = fy * SCENE_HEIGHT - DISC / 2;
          const middle = { x: width / 2 - DISC / 2, y: SCENE_HEIGHT / 2 - DISC / 2 };
          // It comes from further out, along the line from the question to its place.
          const from = { x: middle.x + (x - middle.x) * 1.35, y: middle.y + (y - middle.y) * 1.35 };
          const beside = {
            x: width - EDGE - SITES_WIDTH + (IN_ROW - Math.min(shown.length, IN_ROW) + (index % IN_ROW)) * ROW_STEP,
            y: stack + Math.floor(index / IN_ROW) * ROW_STEP,
          };
          return (
            <motion.span
              key={site}
              className="absolute left-0 top-0 grid h-7 w-7 place-items-center rounded-full bg-[hsl(var(--research-sheet))] shadow-[0_2px_8px_-2px_hsl(var(--scrim)/0.3)] ring-1 ring-border/60"
              initial={{ ...from, opacity: 0, scale: 0.8 }}
              animate={{ ...(ready ? beside : { x, y }), opacity: 1, scale: 1 }}
              transition={transition({ type: "spring", stiffness: 300, damping: 24, delay: ready ? index * 0.012 : 0 })}
              data-testid="research-site"
            >
              <SiteIcon site={site} size={16} className="bg-transparent text-[hsl(var(--research-ink))]" />
            </motion.span>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
