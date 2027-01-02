/**
 * Research's scene, in daylight: the question it looks into now, and round it
 * the sites it has searched and read, each coming to its place as it is found.
 *
 * The icons are the app's own (`SiteIcon`: our origin only); a site without
 * one shows its first letter.
 */
import { AnimatePresence, motion } from "framer-motion";

import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { SiteIcon } from "@/shared/ui/site-icon";
import { useCardTransition } from "../cardMotion";

/** The scene's height (px), and that of the text that takes its place. */
export const RESEARCH_SCENE_HEIGHT = 132;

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
/** Room for the question between the sites at its sides (px). */
const QUESTION_WIDTH = 270;
const SIDES = 152;

export function ResearchScene({
  width,
  question,
  sites,
}: {
  width: number;
  question: string;
  /** The hosts of its sources in the order they were found; each keeps its place. */
  sites: readonly string[];
}) {
  const transition = useCardTransition();
  const middle = { x: width / 2 - DISC / 2, y: RESEARCH_SCENE_HEIGHT / 2 - DISC / 2 };
  return (
    <div className="absolute inset-0 bg-[linear-gradient(165deg,hsl(var(--research-ground)),hsl(var(--research-ground-end)))]">
      <AnimatePresence initial={false}>
        <motion.p
          key={question}
          className="absolute inset-0 m-auto grid h-[3.25rem] place-items-center text-center text-base font-semibold leading-[22px] text-foreground"
          style={{ width: Math.min(QUESTION_WIDTH, width - SIDES) }}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={transition({ duration: 0.22, ease: EASE_ENTER })}
        >
          <span className="line-clamp-2 [overflow-wrap:anywhere] [text-wrap:balance]">{question}</span>
        </motion.p>
      </AnimatePresence>
      {sites.slice(0, MAX_SITES).map((site, index) => {
        const [fx, fy] = PLACES[index];
        const x = fx * width - DISC / 2;
        const y = fy * RESEARCH_SCENE_HEIGHT - DISC / 2;
        // It comes from further out, along the line from the question to its place.
        const from = { x: middle.x + (x - middle.x) * 1.35, y: middle.y + (y - middle.y) * 1.35 };
        return (
          <motion.span
            key={site}
            className="absolute left-0 top-0 grid h-7 w-7 place-items-center rounded-full bg-[hsl(var(--research-sheet))] shadow-[0_2px_8px_-2px_hsl(var(--scrim)/0.3)] ring-1 ring-border/60"
            initial={{ ...from, opacity: 0, scale: 0.8 }}
            animate={{ x, y, opacity: 1, scale: 1 }}
            transition={transition({ type: "spring", stiffness: 300, damping: 24 })}
            data-testid="research-site"
          >
            <SiteIcon site={site} size={16} className="bg-transparent text-[hsl(var(--research-ink))]" />
          </motion.span>
        );
      })}
    </div>
  );
}
