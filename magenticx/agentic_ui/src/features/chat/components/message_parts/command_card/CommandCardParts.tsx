/**
 * The parts of a command card that shows a piece of work and then its result
 * (first Research and Deep research; a live page's card is made of the same
 * ones), for use inside `CommandCardSurface`:
 *
 * - {@link CommandCardPreview}: the soft wash on top, with the result in small on it;
 * - {@link CommandCardHead}: the icon tile ({@link CommandCardIcon}), the title, one
 *   quiet line, and a corner action;
 * - {@link CommandCardProgress}: the bar, one piece per step, or one continuous bar;
 * - {@link CommandCardSteps}: the steps with their state, the live line under the active one;
 * - {@link CommandCardLiveLine}: that line: what is happening now, with a shimmer;
 * - {@link CommandCardChip}: a count in a few words;
 * - {@link CommandCardIconButton}: an icon-only action (Stop, Download).
 *
 * The foot is `CommandCardFooter`, shared with the Workflow builder's card. The
 * accent runs from the primary colour to `--primary-end`, which every theme has.
 * Written here because no ready-made component is any of these: a segmented bar
 * and a step list with a live line in it are not in shadcn/ui, and AI Elements'
 * `Task` (the details panel's plan rows) is a disclosure. The chat's
 * `PlanStepList` has no place for a live line and no skipped state.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, CircleDashed, type LucideIcon } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";

/** The band on top of a finished card: a soft wash, and on it the result in small (decoration only). */
export function CommandCardPreview({ children }: { children: ReactNode }) {
  return (
    <div
      aria-hidden
      className="relative h-44 select-none overflow-hidden bg-[linear-gradient(160deg,hsl(var(--primary)/0.13),hsl(var(--primary-end)/0.13)_70%,transparent)]"
      data-testid="command-card-preview"
    >
      {children}
    </div>
  );
}

/** What an icon tile says by its look: the work or its result, a quiet ending, or a failure. */
export type CommandCardIconTone = "accent" | "muted" | "destructive";

const ICON_TONE: Record<CommandCardIconTone, string> = {
  accent: "bg-gradient-to-br from-primary to-primary-end text-primary-foreground",
  muted: "bg-muted text-muted-foreground",
  destructive: "bg-destructive/10 text-destructive",
};

/** The card's icon on its rounded tile. */
export function CommandCardIcon({ icon: Icon, tone = "accent" }: { icon: LucideIcon; tone?: CommandCardIconTone }) {
  return (
    <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl", ICON_TONE[tone])} aria-hidden>
      <Icon className="h-[18px] w-[18px]" />
    </span>
  );
}

/** The card's head: its icon tile (left out where the result itself is shown), the title, one quiet line, and a corner action. */
export function CommandCardHead({
  icon,
  tone,
  title,
  titleTestId,
  subline,
  action,
}: {
  icon?: LucideIcon;
  tone?: CommandCardIconTone;
  title: ReactNode;
  titleTestId?: string;
  subline: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      {icon ? <CommandCardIcon icon={icon} tone={tone} /> : null}
      <div className="min-w-0 flex-1">
        <p
          className="line-clamp-2 text-[15px] font-semibold leading-5 text-foreground [overflow-wrap:anywhere]"
          data-testid={titleTestId}
        >
          {title}
        </p>
        <div className="text-[12px] leading-[18px] text-muted-foreground">{subline}</div>
      </div>
      {action}
    </div>
  );
}

/** One piece of the bar: behind, being worked on, or still ahead. */
export type CommandCardSegment = "done" | "live" | "ahead";

/** A piece's fill: its layers cross-fade, so a step that ends never repaints the bar. */
const SEGMENT_LAYER = "absolute inset-0 transition-opacity duration-300 motion-reduce:transition-none";

/**
 * How far the work is: one piece per step, the live one with the gradient; with
 * no steps, one continuous bar filled to `value` (scaled, never resized).
 */
export function CommandCardProgress({
  label,
  value,
  valueText,
  segments,
}: {
  label: string;
  /** 0-1. */
  value: number;
  /** The same in words ("2 of 5 done"), read instead of the bare percentage. */
  valueText?: string;
  segments: readonly CommandCardSegment[];
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <div
      className="flex h-1 gap-1"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={valueText}
    >
      {segments.length ? (
        segments.map((state, index) => (
          <span
            key={index}
            className="relative min-w-0 flex-1 overflow-hidden rounded-full bg-primary/[0.13]"
            data-segment={state}
          >
            <span className={cn(SEGMENT_LAYER, "bg-primary", state !== "done" && "opacity-0")} />
            <span
              className={cn(
                SEGMENT_LAYER,
                "bg-gradient-to-r from-primary via-primary-end via-55% to-primary/15",
                state !== "live" && "opacity-0",
              )}
            />
          </span>
        ))
      ) : (
        <span className="relative min-w-0 flex-1 overflow-hidden rounded-full bg-primary/[0.13]">
          <motion.span
            className="absolute inset-0 origin-left bg-gradient-to-r from-primary to-primary-end"
            initial={false}
            animate={{ scaleX: value }}
            transition={{ duration: reduce ? 0 : 0.4, ease: EASE_ENTER }}
          />
        </span>
      )}
    </div>
  );
}

/** What is happening now: one line of a fixed height that cross-fades when it changes and shimmers. */
export function CommandCardLiveLine({ icon: Icon, text, testId }: { icon?: LucideIcon; text: string; testId?: string }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
      <span className="relative block h-[18px] min-w-0 flex-1 overflow-hidden">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={text}
            initial={reduce ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: EASE_ENTER }}
            className="shimmer-text block truncate text-[12px] leading-[18px] motion-safe:animate-shimmer-text"
            data-testid={testId}
          >
            {text}
          </motion.span>
        </AnimatePresence>
      </span>
    </span>
  );
}

export type CommandCardStepState = "done" | "active" | "ahead" | "skipped";

export type CommandCardStep = {
  id: string;
  text: string;
  state: CommandCardStepState;
  /** The state in words, for a screen reader (the mark is only an icon). */
  stateLabel: string;
};

/** A step's mark; each state has a shape of its own, not only a colour. */
function StepMark({ state }: { state: CommandCardStepState }) {
  if (state === "done") return <Check className="h-3.5 w-3.5 text-primary" />;
  if (state === "skipped") return <CircleDashed className="h-3 w-3 opacity-60" />;
  if (state === "active") {
    return <span className="h-2 w-2 rounded-full bg-primary shadow-[0_0_0_4px_hsl(var(--primary)/0.18)]" />;
  }
  return <span className="h-2 w-2 rounded-full border-[1.5px] border-muted-foreground/45" />;
}

/**
 * The steps, the active one on a soft wash with the live line under it. While
 * no step is active the live line stands under the list (alone, when there are
 * no steps), so it always has one place and the card keeps its height. The
 * active step is set in medium weight; every step reserves the room its text
 * takes in that weight, so becoming active never wraps it onto another line.
 */
export function CommandCardSteps({
  label,
  steps,
  live,
}: {
  label: string;
  steps: readonly CommandCardStep[];
  live: ReactNode;
}) {
  const hasActive = steps.some((step) => step.state === "active");
  const liveRow = <div className={cn("pb-[5px] pt-[3px]", steps.length > 0 && "pl-[26px]")}>{live}</div>;
  return (
    <div>
      {steps.length ? (
        <ol aria-label={label}>
          {steps.map((step) => {
            const active = step.state === "active";
            return (
              <li key={step.id} aria-current={active ? "step" : undefined} data-state={step.state}>
                <div
                  className={cn(
                    "-mx-2 flex items-start gap-2.5 rounded-[10px] px-2 py-[5px] text-[13px] leading-5 transition-colors duration-200",
                    active ? "bg-primary/[0.06] text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span className="grid h-5 w-4 shrink-0 place-items-center" aria-hidden>
                    <StepMark state={step.state} />
                  </span>
                  <span
                    data-text={step.text}
                    className="grid min-w-0 flex-1 [overflow-wrap:anywhere] before:invisible before:font-medium before:content-[attr(data-text)] before:[grid-area:1/1]"
                  >
                    <span className={cn("[grid-area:1/1]", active && "font-medium")}>{step.text}</span>
                  </span>
                  <span className="sr-only">{step.stateLabel}</span>
                </div>
                {active ? liveRow : null}
              </li>
            );
          })}
        </ol>
      ) : null}
      {hasActive ? null : liveRow}
    </div>
  );
}

/** A count in a few words, with its icon. */
export function CommandCardChip({
  icon: Icon,
  children,
  testId,
}: {
  icon: LucideIcon;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <span
      className="inline-flex max-w-full items-center gap-[5px] rounded-lg bg-muted px-2 py-[3px] text-[12px] leading-[18px] tabular-nums text-muted-foreground"
      data-testid={testId}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="truncate">{children}</span>
    </span>
  );
}

/** An icon-only action of the card (Stop, Download); 44px on touch via `touch-hit`. */
export function CommandCardIconButton({
  icon: Icon,
  label,
  iconClassName = "h-4 w-4",
  className,
  ...props
}: Omit<ComponentPropsWithoutRef<"button">, "children" | "type" | "aria-label"> & {
  icon: LucideIcon;
  /** The accessible name: what it does, and to what. */
  label: string;
  iconClassName?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "touch-hit relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring",
        className,
      )}
      {...props}
    >
      <Icon className={iconClassName} aria-hidden />
    </button>
  );
}
