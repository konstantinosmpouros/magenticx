/**
 * A live page's scene: the code the agent is writing, and over its corner the
 * page that grows out of it, a piece for each one the code has so far, in
 * the page's own colours once its style says them (`lib/pageSketch`). When the
 * page is ready that sheet opens to the edges and is the page itself.
 *
 * Where the code cannot be drawn (a page its script builds, a change inside a
 * file) the code has the whole scene.
 */
import { memo, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { MAX_SKETCH_PIECES, type PageSketch, type PageSketchColours } from "@/features/chat/lib/pageSketch";
import { useCardTransition } from "../cardMotion";

/** The height of the page's card (px): the scene is the whole of it. */
export const PAGE_CARD_HEIGHT = 300;
/** The width the drawing is laid out at (px). */
const PAGE_WIDTH = 1280;
/** How large the sheet is beside the code. */
const SHEET_SCALE = 0.64;
const CODE_ROWS = 9;
/** A longer last line is shown from its end: that is where it is being written. */
const LINE_CHARS = 56;

const grey = (alpha: number) => `hsl(var(--muted-foreground) / ${alpha})`;
/** The pieces before the page has colours of its own. */
const PLAIN = {
  main: grey(0.3),
  onMain: grey(0.55),
  ground: "transparent",
  piece: grey(0.14),
  ink: grey(0.5),
} satisfies PageSketchColours;

/** Before the first code: the sheet with an empty top, which the page's own takes over. */
const BLANK: PageSketch = { top: { title: false, text: false }, pieces: [], colours: null };

const PIECES = Array.from({ length: MAX_SKETCH_PIECES }, (_, index) => index);

/** The page's pieces at its own measure. All of them are always there and come in one by one. */
function Pieces({ sketch, colours }: { sketch: PageSketch; colours: PageSketchColours }) {
  const transition = useCardTransition();
  const part = (key: string, on: boolean, color: string, style: CSSProperties, opacity = 1) => (
    <motion.span
      key={key}
      className="absolute"
      initial={false}
      animate={{ opacity: on ? opacity : 0, y: on ? 0 : 24 }}
      transition={transition({ duration: 0.3, ease: EASE_ENTER })}
      style={{ ...style, backgroundColor: color }}
    />
  );
  const { top, pieces } = sketch;
  const down = top ? 242 : 40;
  return (
    <>
      <span className="absolute inset-0" style={{ backgroundColor: colours.ground }} />
      {part("top", Boolean(top), colours.main, { left: 0, top: 0, width: PAGE_WIDTH, height: 206 })}
      {part("title", Boolean(top?.title), colours.onMain, { left: 64, top: 62, width: 500, height: 44, borderRadius: 10 }, 0.92)}
      {part("text", Boolean(top?.text), colours.onMain, { left: 64, top: 128, width: 380, height: 20, borderRadius: 8 }, 0.7)}
      {PIECES.flatMap((index) => {
        const left = 64 + (index % 3) * 392;
        const y = down + Math.floor(index / 3) * 160;
        const piece = pieces[index];
        return [
          part(`piece-${index}`, Boolean(piece), colours.piece, { left, top: y, width: 368, height: 136, borderRadius: 18 }),
          part(`picture-${index}`, Boolean(piece?.picture), colours.main, { left, top: y, width: 368, height: 78, borderRadius: 18 }, 0.6),
          part(`words-${index}`, Boolean(piece?.title), colours.ink, { left: left + 28, top: y + (piece?.picture ? 94 : 34), width: 130, height: 24, borderRadius: 8 }),
        ];
      })}
    </>
  );
}

/**
 * The page as far as it is written, fitted to the sheet. On its own and
 * remembered: the code beside it changes with every token, the page does not.
 */
const Drawn = memo(function Drawn({ sketch, scale }: { sketch: PageSketch; scale: number }) {
  const transition = useCardTransition();
  const { colours } = sketch;
  return (
    <div
      className="absolute left-0 top-0 origin-top-left"
      style={{ width: PAGE_WIDTH, height: PAGE_CARD_HEIGHT / scale, transform: `scale(${scale})` }}
      data-testid="live-page-sketch"
    >
      <Pieces sketch={sketch} colours={PLAIN} />
      {/* The same pieces in the page's own colours, faded in over the plain ones: only the opacity moves. */}
      <motion.div
        className="absolute inset-0"
        initial={false}
        animate={{ opacity: colours ? 1 : 0 }}
        transition={transition({ duration: 0.35 })}
        data-testid={colours ? "live-page-colours" : undefined}
      >
        <Pieces sketch={sketch} colours={colours ?? PLAIN} />
      </motion.div>
    </div>
  );
});

/** The newest lines of the code, clear of the bar under them, numbered where their place in the file is known. */
function Code({ code, codeLine }: { code: string; codeLine: number | null }) {
  const rows = code.replace(/\n$/, "").split("\n").slice(-CODE_ROWS);
  const first = codeLine === null ? null : codeLine - rows.length + 1;
  return (
    <div
      className="relative flex h-full w-full flex-col justify-end pb-[88px] pl-4 [mask-image:linear-gradient(transparent,black_40px)]"
      data-testid={code ? "live-page-code" : undefined}
    >
      {rows.map((row, index) => {
        const last = index === rows.length - 1;
        return (
          <p key={index} className="flex shrink-0 gap-3 whitespace-pre font-mono text-xs leading-[18px] text-muted-foreground">
            {first === null ? null : (
              <span className="w-5 shrink-0 text-right tabular-nums">{Math.max(1, first + index)}</span>
            )}
            <span className={cn(last && "text-foreground")}>
              {last && row.length > LINE_CHARS ? row.slice(-LINE_CHARS) : row}
              {last ? <span className="card-loop card-caret ml-px inline-block h-3 w-[1.5px] translate-y-0.5 bg-primary" /> : null}
            </span>
          </p>
        );
      })}
    </div>
  );
}

export function PageScene({
  width,
  code,
  codeLine,
  sketch,
  page,
}: {
  width: number;
  code: string;
  codeLine: number | null;
  sketch: PageSketch | null;
  /** The page itself, once it is ready. */
  page: ReactNode | null;
}) {
  const transition = useCardTransition();
  const ready = page !== null;
  const colours = sketch?.colours ?? null;
  const scale = width / PAGE_WIDTH;
  // Code that cannot be drawn has the scene to itself.
  const shown = sketch ?? (code || ready ? null : BLANK);
  const sheet = ready || shown !== null;
  return (
    // The card's corners, cut here too: a frame is a layer of the graphics card, and one under a blur was seen
    // to leave the card's own round clip.
    <div className="absolute inset-0 bg-background [clip-path:inset(0_round_calc(1.4rem-1px))]">
      <AnimatePresence initial={false}>
        {ready ? null : (
          <motion.div key="code" className="absolute inset-0" exit={{ opacity: 0 }} transition={transition({ duration: 0.2 })}>
            <motion.span
              className="absolute inset-0"
              initial={false}
              animate={{ opacity: colours ? 0.16 : 0 }}
              transition={transition({ duration: 0.35 })}
              style={{ backgroundColor: colours?.main }}
            />
            <Code code={code} codeLine={codeLine} />
          </motion.div>
        )}
      </AnimatePresence>
      <motion.div
        className={cn(
          "absolute inset-0 origin-bottom-right overflow-hidden bg-card shadow-[0_0_40px_hsl(var(--scrim)/0.35)]",
          !ready && "rounded-tl-2xl ring-1 ring-border",
        )}
        initial={false}
        animate={{ scale: ready ? 1 : SHEET_SCALE, opacity: sheet ? 1 : 0 }}
        transition={transition({ duration: 0.4, ease: EASE_ENTER })}
      >
        {shown ? <Drawn sketch={shown} scale={scale} /> : null}
        {/* One pixel short: at a fractional screen scale a frame is drawn a line further than what lies over it. */}
        {page ? <div className="absolute inset-x-0 bottom-px top-0 overflow-hidden">{page}</div> : null}
      </motion.div>
    </div>
  );
}
