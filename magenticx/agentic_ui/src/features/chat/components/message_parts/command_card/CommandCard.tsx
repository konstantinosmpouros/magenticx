/**
 * The surface of a work card in the chat: Live page, Research, Deep research
 * and Workflow. All four are the same card, and change in place from the work
 * to its result, so nothing jumps:
 *
 * - a scene on top ({@link CommandCardScene}), the only part that is each
 *   card's own (`scenes/`): the page built over its code, the sites gathering
 *   round a question, a telescope on the star it studies, modules wired on a
 *   board;
 * - the head: Orbi with the card's mark while it works, the mark on its tile
 *   once it is over, the title, one line, Stop (`CommandCardHead`);
 * - one row: how far it is, then what you can do with the result.
 *
 * A work that ended with nothing to show is the head and its actions alone.
 * The parts are in `CommandCardParts.tsx`. Written here because no ready-made
 * component is a card that shows work and then its result; the buttons are the
 * shared `Button`.
 */
import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Button, type ButtonProps } from "@/shared/ui/button";
import { CardOnScreenContext, useOnScreen } from "./cardMotion";

/** Every card's width (px) on a wide screen, so the chat's cards line up; on a phone it is the message's. */
const WIDTH = "w-[440px]";

export function CommandCardSurface({
  entrance = false,
  className,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"section">, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & {
  /** Come in on mount: the work has just begun. */
  entrance?: boolean;
}) {
  const reduce = useReducedMotion() ?? false;
  const box = useRef<HTMLElement>(null);
  const onScreen = useOnScreen(box);
  return (
    <CardOnScreenContext.Provider value={onScreen}>
      <motion.section
        ref={box}
        initial={entrance && !reduce ? { opacity: 0, y: 4 } : false}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3, ease: EASE_ENTER }}
        data-still={onScreen ? undefined : ""}
        className={cn(
          "relative mb-1.5 max-w-full overflow-hidden rounded-[1.4rem] border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_8px_24px_-12px_hsl(var(--foreground)/0.12)] [container-type:inline-size] max-sm:w-full",
          WIDTH,
          className,
        )}
        {...rest}
      >
        {children}
      </motion.section>
    </CardOnScreenContext.Provider>
  );
}

const PRIMARY = "h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold";
const QUIET =
  "h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground";

/** An action in words: the main one, or a quiet one beside it. */
export function CommandCardButton({ quiet = false, className, ...props }: ButtonProps & { quiet?: boolean }) {
  return (
    <Button
      type="button"
      variant={quiet ? "ghost" : "default"}
      className={cn(quiet ? QUIET : PRIMARY, className)}
      {...props}
    />
  );
}

/** What a scene is drawn for until its band has been measured: the card's width without its border. */
const SCENE_WIDTH = 438;

/** The height of every scene (px); `h-44` below. */
export const SCENE_HEIGHT = 176;

/**
 * The band on top. Its scene is drawn for the width the band really has, so
 * nothing in it is stretched or cut on a phone. Decoration only: what it shows
 * is also said in words under it.
 */
export function CommandCardScene({
  className,
  testId = "command-card-scene",
  children,
}: {
  className?: string;
  testId?: string;
  children: (width: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(SCENE_WIDTH);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => setWidth(node.clientWidth || SCENE_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={box}
      aria-hidden
      className={cn("relative h-44 select-none overflow-hidden", className)}
      data-testid={testId}
    >
      {children(width)}
    </div>
  );
}
