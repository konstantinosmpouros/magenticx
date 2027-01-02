/**
 * Research's scene, in daylight: the question it looks into now, and round it
 * the sites it has searched and read, each coming to a place as it is found.
 * With more sites than places they take turns (`useSiteRota`): the disc stays,
 * the icon on it goes and the next one comes.
 *
 * The icons are the app's own (`SiteIcon`: our origin only); a site without
 * one shows its first letter.
 */
import { AnimatePresence, motion } from "framer-motion";

import { useSiteRota } from "@/features/chat/hooks/useSiteRota";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { SiteIcon } from "@/shared/ui/site-icon";
import { useCardOnScreen, useCardTransition } from "../cardMotion";
import { FittedText } from "../FittedText";

/** The places round the question (parts of the scene): one for each side first, so few look placed too. */
const PLACES = [
  [0.25, 0.16],
  [0.75, 0.84],
  [0.75, 0.16],
  [0.25, 0.84],
  [0.09, 0.33],
  [0.91, 0.67],
  [0.585, 0.14],
  [0.415, 0.86],
  [0.91, 0.33],
  [0.09, 0.67],
] as const;
/** A scene narrower than this (px), a phone's, has fewer places. */
const WIDE = 360;
const NARROW_PLACES = 8;

const DISC = 28;
/** Under a title of two lines the scene is lower: smaller discs, close to its edges, leave the question its room. */
const LOW = 125;
const LOW_DISC = 26;
const LOW_EDGE = 3;
/** Room for the question between the sites at its sides (px). */
const QUESTION_WIDTH = 284;
const SIDES = 100;
const QUESTION_LOOKS = [
  { className: "text-base leading-[22px]", lines: 2 },
  { className: "text-[13.5px] leading-[17px]", lines: 3 },
];

export function ResearchScene({
  width,
  height,
  question,
  sites,
  reading,
}: {
  width: number;
  height: number;
  question: string;
  /** The hosts of its sources in the order they were found. */
  sites: readonly string[];
  /** The one it is reading now. */
  reading: string | null;
}) {
  const transition = useCardTransition();
  const shown = useSiteRota(sites, reading, width < WIDE ? NARROW_PLACES : PLACES.length, useCardOnScreen());
  const low = height < LOW;
  const disc = low ? LOW_DISC : DISC;
  const middle = { x: width / 2 - disc / 2, y: height / 2 - disc / 2 };
  return (
    <div className="absolute inset-0 bg-[linear-gradient(165deg,hsl(var(--research-ground)),hsl(var(--research-ground-end)))]">
      <AnimatePresence initial={false}>
        <motion.p
          key={question}
          className="absolute inset-0 m-auto grid place-items-center text-center font-semibold text-foreground"
          style={{ width: Math.min(QUESTION_WIDTH, width - SIDES) }}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -6 }}
          transition={transition({ duration: 0.22, ease: EASE_ENTER })}
        >
          <FittedText text={question} looks={QUESTION_LOOKS} className="w-full [text-wrap:balance]" />
        </motion.p>
      </AnimatePresence>
      {shown.map((site, index) => {
        const [fx, fy] = PLACES[index];
        const x = fx * width - disc / 2;
        const edge = low && (fy < 0.2 || fy > 0.8);
        const y = !edge ? fy * height - disc / 2 : fy < 0.5 ? LOW_EDGE : height - disc - LOW_EDGE;
        // It comes from further out, along the line from the question to its place.
        const from = { x: middle.x + (x - middle.x) * 1.35, y: middle.y + (y - middle.y) * 1.35 };
        return (
          <motion.span
            key={index}
            className="absolute left-0 top-0 grid place-items-center rounded-full bg-[hsl(var(--research-sheet))] shadow-[0_2px_8px_-2px_hsl(var(--scrim)/0.3)] ring-1 ring-border/60"
            style={{ width: disc, height: disc }}
            initial={{ ...from, opacity: 0, scale: 0.8 }}
            animate={{ x, y, opacity: 1, scale: 1 }}
            transition={transition({ type: "spring", stiffness: 300, damping: 24 })}
            data-testid="research-site"
          >
            <AnimatePresence initial={false} mode="wait">
              <motion.span
                key={site}
                className="grid"
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.7 }}
                transition={transition({ duration: 0.25, ease: EASE_ENTER })}
                data-site={site}
              >
                <SiteIcon site={site} size={16} className="bg-transparent text-[hsl(var(--research-ink))]" />
              </motion.span>
            </AnimatePresence>
          </motion.span>
        );
      })}
    </div>
  );
}
