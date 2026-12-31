/**
 * The shell every agent command's card wears in the chat (plan 50 R10,
 * promoted by plan 06 P0 on its second consumer): the Workflow builder's build
 * card and draft tile, and Deep research's card and report tile. One bordered
 * surface in three bands, so a card morphs from one state to the next without
 * anything jumping out of it:
 *
 * - **header**: the command's own (the workflow's mini graph, a research
 *   report's first page) — not part of the shell;
 * - **body**: the title (and a corner action: ⋯ or Stop), then a caption with
 *   the status as a small badge on the same line ({@link CommandCardHeading});
 * - **footer**: the actions, primary first, with a muted helper line that
 *   sits at the far end on a wide card and under the buttons on a narrow one
 *   (a container query: the card is as wide as the message, not the screen).
 *
 * The parts of a card that shows steps and then its result (icon tile, bar,
 * step list, chips, preview) are in `CommandCardParts.tsx`.
 *
 * The chrome is the approval card's (radius, border, shadow, footer rule,
 * button sizes), so the chat's cards read as one family. Written here because
 * no ready-made component is a command card; the badge is the shared
 * `StatusChip`, the buttons the shared `Button`.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Button, type ButtonProps } from "@/shared/ui/button";
import { StatusChip, type StatusChipTone } from "@/shared/ui/status-chip";

/** A card without a width of its own (px). */
export const COMMAND_CARD_WIDTH = 420;

/**
 * The surface: the approval card's chrome, `width` px wide (the workflow card
 * follows its graph); on a phone it is the message's full width.
 */
export function CommandCardSurface({
  entrance = false,
  width = COMMAND_CARD_WIDTH,
  className,
  style,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"section">, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & {
  /** Fade in on mount (a tile that did not morph from a running card: a reload, a share). */
  entrance?: boolean;
  /** The card's width on a wide screen (px). */
  width?: number;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.section
      initial={entrance && !reduce ? { opacity: 0, y: 4 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: EASE_ENTER }}
      className={cn(
        "mb-1.5 w-[var(--wf-card-w)] max-w-full overflow-hidden max-sm:w-full rounded-[1.4rem] border border-border bg-card [container-type:inline-size] shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_8px_24px_-12px_hsl(var(--foreground)/0.12)] transition-colors duration-200",
        className,
      )}
      style={{ ...style, ["--wf-card-w" as string]: `${width}px` }}
      {...rest}
    >
      {children}
    </motion.section>
  );
}

/** How a status reads on a card's badge: its tone and icon (a spinning one while working). */
export type CommandCardStatusLook = { tone: StatusChipTone; icon: LucideIcon; spin?: boolean };

/** The status badge: an icon and a word or two, never colour alone. */
export function CommandCardStatusBadge({
  status,
  look,
  label,
  testId,
}: {
  /** The status's id, on `data-status` (tests, styling hooks). */
  status: string;
  look: CommandCardStatusLook;
  label: string;
  testId?: string;
}) {
  return (
    <span data-testid={testId} data-status={status} aria-live="polite" className="inline-flex max-w-full">
      <StatusChip
        tone={look.tone}
        icon={look.icon}
        label={label}
        className={cn(look.spin && "[&_svg]:motion-safe:animate-spin")}
      />
    </span>
  );
}

/**
 * The body's head: the title (and a corner action: ⋯ or Stop), then the
 * caption and the badge on one line; they wrap only if the card is very narrow.
 */
export function CommandCardHeading({
  title,
  caption,
  status,
  action,
}: {
  title: ReactNode;
  caption: ReactNode;
  status: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div>
      <div className="flex items-start gap-2">
        <h3 className="line-clamp-2 min-w-0 flex-1 break-words pt-0.5 text-[15px] font-semibold leading-snug text-foreground">
          {title}
        </h3>
        {action ? <div className="-mr-1.5 -mt-0.5 flex shrink-0 items-center">{action}</div> : null}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 truncate text-[12px] tabular-nums text-muted-foreground">{caption}</span>
        {status}
      </div>
    </div>
  );
}

/**
 * The footer: the actions on one row, primary first; the helper line at the
 * far end on a wide card, under the buttons on a narrow one.
 */
export function CommandCardFooter({
  note,
  testId = "command-card-footer",
  children,
}: {
  note?: ReactNode;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border/60 px-3 py-2.5"
      data-testid={testId}
    >
      {children}
      {note ? (
        <p className="basis-full px-1 pt-0.5 text-[11.5px] leading-4 text-muted-foreground [@container(min-width:30rem)]:ml-auto [@container(min-width:30rem)]:basis-auto [@container(min-width:30rem)]:pt-0 [@container(min-width:30rem)]:text-right">
          {note}
        </p>
      ) : null}
    </div>
  );
}

const PRIMARY = "h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold";
const QUIET =
  "h-9 shrink-0 rounded-full px-3.5 text-[13px] font-medium text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground";

/** A footer button: primary (Open draft, Open report) or quiet (Discard, Open details); 44px on touch via `touch-hit`. */
export function CommandCardButton({ quiet = false, className, ...props }: ButtonProps & { quiet?: boolean }) {
  return (
    <Button type="button" variant={quiet ? "ghost" : "default"} className={cn(quiet ? QUIET : PRIMARY, className)} {...props} />
  );
}
