/**
 * The surface of a work card in the chat: Live page, Research, Deep research,
 * Workflow and Schedule. Each has a look of its own (the page under glass, a
 * sheet of paper, a book's cover with its contents, a board, a timetable); this
 * is what they share: the frame, its width, its entrance, the buttons, and
 * that a card with something to open is pressed anywhere.
 *
 * A card keeps its size and its places from the first moment to the result, so
 * nothing under it jumps. The parts are in `CommandCardParts.tsx`, what is drawn
 * in `scenes/`. Written here because no ready-made component is a card that
 * shows work and then its result; the buttons are the shared `Button`.
 */
import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type MouseEvent, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Button, type ButtonProps } from "@/shared/ui/button";
import { CardOnScreenContext, useOnScreen } from "./cardMotion";

/** Every card's width (px) on a wide screen, so the chat's cards line up; on a phone it is the message's. */
const WIDTH = "w-[440px]";

/** What pressing the card does, anywhere on it. */
export type CommandCardPress = {
  /** The accessible name: what opens. */
  label: string;
  onPress: (event: MouseEvent<HTMLElement>) => void;
  testId?: string;
};

/**
 * The card. With a `press` it is one button laid under its content: the content
 * lets a click through to it, and the other buttons on the card take theirs
 * back. So there is one tab stop for the card and one per other action, and never
 * a button inside a button. What the card shows as its main action is then a
 * {@link CommandCardCue}.
 */
export function CommandCardSurface({
  entrance = false,
  press,
  className,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"section">, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & {
  /** Come in on mount: the work has just begun. */
  entrance?: boolean;
  press?: CommandCardPress | null;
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
        {press ? (
          <button
            type="button"
            aria-label={press.label}
            onClick={press.onPress}
            className="peer absolute inset-0 cursor-pointer rounded-[inherit] outline-none"
            data-testid={press.testId}
          />
        ) : null}
        <div className={cn("relative", press && "pointer-events-none [&_:is(a,button)]:pointer-events-auto")}>{children}</div>
        {/* Hover, press and focus are drawn over the content: a page or a board would hide them. */}
        {press ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-[inherit] ring-inset transition-colors duration-150 peer-hover:bg-foreground/[0.035] peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-active:bg-foreground/[0.07]"
          />
        ) : null}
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

const CUE = {
  primary: PRIMARY + " bg-primary text-primary-foreground",
  secondary: "h-9 shrink-0 rounded-full bg-secondary px-4 text-[13px] font-medium text-secondary-foreground",
  plain: "h-8 shrink-0 rounded-full px-3.5 text-[13px] font-semibold text-foreground",
} as const;

/** What a press of the card does, drawn as a button but not one: the card is the button, with the accessible name. */
export function CommandCardCue({ look = "primary", children }: { look?: keyof typeof CUE; children: ReactNode }) {
  return (
    <span aria-hidden className={cn("inline-flex items-center justify-center whitespace-nowrap", CUE[look])}>
      {children}
    </span>
  );
}

/** What a scene is drawn for until its band has been measured: the card's width without its border, and the usual height. */
const SCENE = { width: 438, height: 132 };

/**
 * The part of a card that is drawn. Its scene gets the size the band really
 * has, so nothing in it is stretched or cut on a phone; the height is the band's
 * class. Decoration only: what it shows is also said in words on the card.
 */
export function CommandCardScene({
  className,
  testId = "command-card-scene",
  children,
}: {
  /** With the band's height. */
  className: string;
  testId?: string;
  children: (width: number, height: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(SCENE);
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return undefined;
    const measure = () => {
      const next = { width: node.clientWidth || SCENE.width, height: node.clientHeight || SCENE.height };
      setSize((was) => (was.width === next.width && was.height === next.height ? was : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={box}
      aria-hidden
      className={cn("relative select-none overflow-hidden", className)}
      data-testid={testId}
    >
      {children(size.width, size.height)}
    </div>
  );
}
