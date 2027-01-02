/**
 * What the work cards (`CommandCard.tsx`) are put together from:
 *
 * - {@link CommandCardFace}: Orbi in the theme's own look with the card's mark
 *   while it works, the mark on its tile once it is over;
 * - {@link CommandCardHead}: the face, the title, how long it has worked, one
 *   line, and what can be done;
 * - {@link CommandCardEnded}: a whole card for a work with nothing more to show;
 * - {@link CommandCardSwap}: one card giving way to another of a different shape;
 * - {@link CommandCardNotice}: a word about the result that must not be missed
 *   ("Partial", "2 issues to fix");
 * - {@link CommandCardIconButton} and {@link CommandCardStop}.
 *
 * The mark is one gold symbol on a dark tile, the same on every card and in
 * every theme. Written here because no ready-made component is any of these:
 * the step list with its skipped state is not in shadcn/ui, and AI Elements'
 * `Task` (the details panel's plan rows) is a disclosure.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, CircleDashed, Square, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTaskClock } from "@/features/chat/hooks/useTaskClock";
import { formatAgentDuration } from "@/features/chat/lib/agentMap";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Companion } from "@/shared/ui/companion";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { CommandCardButton, CommandCardSurface, type CommandCardPress } from "./CommandCard";
import { useCardOnScreen, useCardTransition } from "./cardMotion";

/** The mark's ground: Deep research's night sky, on every card. */
const MARK =
  "bg-[linear-gradient(160deg,hsl(var(--night-cover)),hsl(var(--night-sky)))] text-[hsl(var(--night-star))] shadow-[inset_0_0_0_1px_hsl(var(--night-star)/0.35)]";

/** Orbi's edge (px), as on a sub-agent's card. */
const ORBI_PX = 34;

/** `work`: it is busy; `wait`: it needs the user; `over`: it ended, whichever way. */
export type CommandCardState = "work" | "wait" | "over";

/** Orbi with the card's mark at its corner, or the mark on its tile. */
export function CommandCardFace({
  icon: Icon,
  state,
  ring = "ring-card",
}: {
  icon: LucideIcon;
  state: CommandCardState;
  /** The ground it stands on, as a ring colour: it parts the mark from Orbi. */
  ring?: string;
}) {
  const onScreen = useCardOnScreen();
  const transition = useCardTransition();
  return (
    <span className="relative block h-9 w-9 shrink-0" aria-hidden>
      <AnimatePresence initial={false}>
        {state === "over" ? (
          <motion.span
            key="mark"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={transition({ duration: 0.3, ease: EASE_ENTER, delay: 0.08 })}
            className={cn("absolute inset-0 grid origin-bottom-right place-items-center rounded-[10px]", MARK)}
          >
            <Icon className="h-[18px] w-[18px]" />
          </motion.span>
        ) : (
          <motion.span
            key="orbi"
            exit={{ opacity: 0, scale: 0.7 }}
            transition={transition({ duration: 0.2 })}
            className="agent-orbi absolute inset-0 grid place-items-center"
            data-still={onScreen ? undefined : ""}
          >
            <Companion compact size={ORBI_PX} state={state === "wait" ? "surprised" : "thinking"} />
            <span className={cn("absolute -bottom-1 -right-1.5 rounded-full ring-2", ring)}>
              <span className={cn("grid h-[17px] w-[17px] place-items-center rounded-full", MARK)}>
                <Icon className="h-2.5 w-2.5" strokeWidth={2.5} />
              </span>
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

/** Text of one line that gives way to the next: a short cross-fade, always the same height. */
export function CommandCardLine({
  text,
  className,
  testId,
}: {
  text: string;
  className?: string;
  testId?: string;
}) {
  const transition = useCardTransition();
  return (
    <span className={cn("relative block h-[18px] min-w-0 overflow-hidden text-[13px] leading-[18px]", className)}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          className="block truncate"
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={transition({ duration: 0.2, ease: EASE_ENTER })}
          data-testid={testId}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** How long it has worked since `startedAt` (ms); it ticks by itself, so nothing around it renders with it. */
export function CommandCardClock({ startedAt }: { startedAt: number | null }) {
  const onScreen = useCardOnScreen();
  const now = useTaskClock(onScreen && startedAt !== null);
  return startedAt === null ? null : <>{formatAgentDuration(Math.max(0, now - startedAt))}</>;
}

const NOTICE_TONE = {
  quiet: "text-muted-foreground",
  success: "font-medium text-[color-mix(in_srgb,hsl(var(--success))_66%,hsl(var(--foreground)))]",
  // Between the tone and the text's own colour: it has to read at this size in every theme.
  warning: "font-medium text-[color-mix(in_srgb,hsl(var(--warning))_72%,hsl(var(--foreground)))]",
  destructive: "font-medium text-[color-mix(in_srgb,hsl(var(--destructive))_78%,hsl(var(--foreground)))]",
} as const;

/** A word about the result; never cut short, whatever the line beside it is, unless `className` lets it shrink. */
export function CommandCardNotice({
  tone = "quiet",
  icon: Icon,
  className,
  children,
  ...rest
}: ComponentPropsWithoutRef<"span"> & { tone?: keyof typeof NOTICE_TONE; icon?: LucideIcon }) {
  return (
    <span className={cn("flex shrink-0 items-center gap-1 whitespace-nowrap", NOTICE_TONE[tone], className)} {...rest}>
      {Icon ? <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

/** A card's row with its face: the title, one line under it, and what can be done at the far end. */
export function CommandCardHead({
  icon,
  state,
  ring,
  title,
  titleTestId,
  wrap = false,
  time,
  line,
  lineTestId,
  lineClassName = "text-muted-foreground",
  notice,
  action,
}: {
  icon: LucideIcon;
  state: CommandCardState;
  ring?: string;
  title: string;
  titleTestId?: string;
  /** The title may take a second line, and the actions a row of their own where there is no room beside it. */
  wrap?: boolean;
  /** While it works: how long it has. */
  time?: ReactNode;
  /** What it does now, or what came out of it. */
  line?: string;
  lineTestId?: string;
  lineClassName?: string;
  /** Said after the line, whole ({@link CommandCardNotice}); first when the line can be long. */
  notice?: ReactNode;
  /** Stop, Open, and the icon actions. */
  action?: ReactNode;
}) {
  return (
    <div className={cn("flex items-center gap-3", wrap && "flex-wrap justify-end gap-y-1.5")}>
      <CommandCardFace icon={icon} state={state} ring={ring} />
      <div className={cn("min-w-0 flex-1", wrap && "basis-40")}>
        <div className="flex min-w-0 items-baseline gap-2">
          <h3
            className={cn(
              "min-w-0 text-base font-semibold leading-[22px] text-foreground",
              wrap ? "line-clamp-2 [overflow-wrap:anywhere]" : "truncate",
            )}
            title={title}
            data-testid={titleTestId}
          >
            {title}
          </h3>
          {time ? <CommandCardTime className="opacity-80">{time}</CommandCardTime> : null}
        </div>
        <div className={cn("flex min-w-0 items-center gap-1.5 text-[13px] leading-[18px]", lineClassName)}>
          {notice}
          {line ? <CommandCardLine text={line} testId={lineTestId} className="flex-1" /> : null}
        </div>
      </div>
      {action}
    </div>
  );
}

/** How long it has worked, beside a title or a count. */
export function CommandCardTime({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span className={cn("shrink-0 text-xs tabular-nums", className)} data-testid="command-card-time">
      {children}
    </span>
  );
}

/** A work with nothing more to show (it stopped, a later version replaced it): one row in the same frame. */
export function CommandCardEnded({
  icon,
  title,
  titleTestId,
  line,
  lineTestId,
  tone = "quiet",
  press,
  action,
  ...rest
}: Omit<ComponentPropsWithoutRef<typeof CommandCardSurface>, "children" | "title"> & {
  icon: LucideIcon;
  title: string;
  titleTestId?: string;
  line: string;
  lineTestId?: string;
  tone?: keyof typeof NOTICE_TONE;
  press?: CommandCardPress | null;
  action?: ReactNode;
}) {
  return (
    <CommandCardSurface press={press} {...rest}>
      <div className="p-3">
        <CommandCardHead
          icon={icon}
          state="over"
          title={title}
          titleTestId={titleTestId}
          wrap
          line={line}
          lineTestId={lineTestId}
          lineClassName={NOTICE_TONE[tone]}
          action={action}
        />
      </div>
    </CommandCardSurface>
  );
}

/**
 * One card that becomes another of a different shape (a work that stopped, a
 * version a later one replaced): they cross-fade. From the work to its result
 * the card keeps its `name`, so it is the same card that changes.
 */
export function CommandCardSwap({ name, children }: { name: string; children: ReactNode }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.div
        key={name}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: reduce ? 0 : 0.15 } }}
        transition={{ duration: reduce ? 0 : 0.25, ease: EASE_ENTER }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  );
}

/** An action that is only an icon (Details, Download); 44px on touch via `touch-hit`. */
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
        "touch-hit relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring",
        className,
      )}
      {...props}
    >
      <Icon className={iconClassName} aria-hidden />
    </button>
  );
}

/** The square of every Stop, as the composer's. */
const StopSquare = () => <Square className="!h-2.5 !w-2.5 fill-current" aria-hidden />;

/** Stop: it stops the whole answer, as the composer's does, and like it asks nothing: what was made stays. */
export function CommandCardStop({
  label,
  look = "word",
  onStop,
}: {
  /** What stops, for a screen reader; also the tooltip of the `round` one. */
  label: string;
  /** With its word, without the border where it stands in a group of actions, or the square alone. */
  look?: "word" | "plain" | "round";
  onStop: () => void;
}) {
  const { t } = useTranslation("chat");
  if (look !== "round") {
    return (
      <CommandCardButton
        quiet
        aria-label={label}
        onClick={onStop}
        className={cn(
          "font-semibold text-foreground",
          look === "plain" ? "h-8" : "border border-border bg-[hsl(var(--foreground)/0.07)]",
        )}
      >
        <StopSquare />
        {t("workCard.stop")}
      </CommandCardButton>
    );
  }
  return (
    <TooltipProvider>
      <Tooltip delayDuration={200}>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label={label}
            onClick={onStop}
            className="touch-hit relative grid h-8 w-8 shrink-0 place-items-center rounded-full border border-[hsl(var(--foreground)/0.16)] text-foreground/85 transition-colors hover:bg-[hsl(var(--foreground)/0.1)] hover:text-foreground focus-ring"
          >
            <StopSquare />
          </button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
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
 * The steps of the work. The active one is set in medium weight; every step
 * reserves the room its text takes in that weight, so becoming active never
 * wraps it onto another line.
 */
export function CommandCardSteps({ label, steps }: { label: string; steps: readonly CommandCardStep[] }) {
  return (
    <ol aria-label={label}>
      {steps.map((step) => {
        const active = step.state === "active";
        return (
          <li
            key={step.id}
            aria-current={active ? "step" : undefined}
            data-state={step.state}
            className={cn(
              "flex items-start gap-2.5 py-[5px] text-[13px] leading-5 transition-colors duration-200",
              active ? "text-foreground" : "text-muted-foreground",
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
          </li>
        );
      })}
    </ol>
  );
}
