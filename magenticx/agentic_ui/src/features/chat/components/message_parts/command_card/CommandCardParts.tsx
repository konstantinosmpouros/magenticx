/**
 * What is under the scene of a work card (`CommandCard.tsx`), the same on all
 * four:
 *
 * - {@link CommandCardHead}: Orbi with the card's mark while it works, the mark
 *   on its tile once it is over; the title, how long it has worked, one line,
 *   and Stop;
 * - {@link CommandCardWork}: the row that says how far it is, in the card's own
 *   measure, and opens onto its steps ({@link CommandCardSteps});
 * - {@link CommandCardActions}: in the same place, what can be done with the
 *   result;
 * - {@link CommandCardSwap}: one card giving way to another of a different shape;
 * - {@link CommandCardNotice}: a word about the result that must not be missed
 *   ("Partial", "2 issues to fix");
 * - {@link CommandCardIconButton}: an action that is only an icon.
 *
 * The mark is one gold symbol on a dark tile, the same on every card and in
 * every theme. Written here because no ready-made component is any of these:
 * the step list with its skipped state is not in shadcn/ui, and AI Elements'
 * `Task` (the details panel's plan rows) is a disclosure.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { animate, AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown, CircleDashed, Square, type LucideIcon } from "lucide-react";

import { useTaskClock } from "@/features/chat/hooks/useTaskClock";
import { formatAgentDuration } from "@/features/chat/lib/agentMap";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Companion } from "@/shared/ui/companion";
import { Collapse } from "../../Collapse";
import { useCardOnScreen, useCardTransition } from "./cardMotion";

/** The mark's ground: Deep research's night sky, on every card. */
const MARK =
  "bg-[linear-gradient(160deg,hsl(var(--night-cover)),hsl(var(--night-sky)))] text-[hsl(var(--night-star))] shadow-[inset_0_0_0_1px_hsl(var(--night-star)/0.35)]";

/** Orbi's edge (px), as on a sub-agent's card. */
const ORBI_PX = 30;

/** `work`: it is busy; `wait`: it needs the user; `over`: it ended, whichever way. */
export type CommandCardState = "work" | "wait" | "over";

/** Orbi with the card's mark at its corner, or the mark on its tile. */
function CommandCardFace({ icon: Icon, state }: { icon: LucideIcon; state: CommandCardState }) {
  const onScreen = useCardOnScreen();
  const transition = useCardTransition();
  return (
    <span className="relative h-8 w-8 shrink-0" aria-hidden>
      <AnimatePresence initial={false}>
        {state === "over" ? (
          <motion.span
            key="mark"
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={transition({ duration: 0.3, ease: EASE_ENTER, delay: 0.08 })}
            className={cn("absolute inset-0 grid origin-bottom-right place-items-center rounded-[10px]", MARK)}
          >
            <Icon className="h-4 w-4" />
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
            <span className="absolute -bottom-1 -right-1.5 rounded-full ring-2 ring-card">
              <span className={cn("grid h-4 w-4 place-items-center rounded-full", MARK)}>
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
    <span className={cn("relative block h-5 min-w-0 overflow-hidden leading-5", className)}>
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

/** A word about the result after its line; never cut short, whatever the line before it is. */
export function CommandCardNotice({
  tone = "quiet",
  icon: Icon,
  children,
  ...rest
}: ComponentPropsWithoutRef<"span"> & { tone?: keyof typeof NOTICE_TONE; icon?: LucideIcon }) {
  return (
    <span className={cn("flex shrink-0 items-center gap-1 whitespace-nowrap", NOTICE_TONE[tone])} {...rest}>
      {Icon ? <Icon className="h-3.5 w-3.5" aria-hidden /> : null}
      {children}
    </span>
  );
}

/** The card's head. */
export function CommandCardHead({
  icon,
  state,
  title,
  titleTestId,
  time,
  line,
  lineTestId,
  notice,
  action,
}: {
  icon: LucideIcon;
  state: CommandCardState;
  title: string;
  titleTestId?: string;
  /** While it works: how long it has. */
  time?: ReactNode;
  /** What it does now, or what came out of it. */
  line: string;
  lineTestId?: string;
  /** Said after the line, whole ({@link CommandCardNotice}). */
  notice?: ReactNode;
  /** Stop. */
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-3">
      <CommandCardFace icon={icon} state={state} />
      <div className="min-w-0 flex-1">
        <div className="flex h-5 min-w-0 items-center gap-2">
          <h3
            className={cn(
              "min-w-0 truncate font-semibold leading-5 text-foreground",
              state === "over" ? "text-[15px]" : "text-sm",
            )}
            title={title}
            data-testid={titleTestId}
          >
            {title}
          </h3>
          {time ? (
            <span className="shrink-0 text-xs tabular-nums leading-5 text-muted-foreground" data-testid="command-card-time">
              {time}
            </span>
          ) : null}
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
          <CommandCardLine text={line} testId={lineTestId} className={notice ? undefined : "flex-1"} />
          {notice}
        </div>
      </div>
      {action}
    </div>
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

/** What a row holds; it says its height as it comes, before it is painted. */
function RowContent({ onHeight, children }: { onHeight: (height: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const tell = useRef(onHeight);
  useLayoutEffect(() => {
    if (box.current) tell.current(box.current.offsetHeight);
  }, []);
  return <div ref={box}>{children}</div>;
}

/**
 * Head and row in the card's padding. The row is a {@link CommandCardWork},
 * then a {@link CommandCardActions} in the same place, or nothing: they
 * cross-fade, and a row of another height takes its room gradually, so what is
 * under the card never jumps.
 */
export function CommandCardBody({ head, row, working }: { head: ReactNode; row: ReactNode; working: boolean }) {
  const transition = useCardTransition();
  const box = useRef<HTMLDivElement>(null);
  // As last painted: what a new row starts from.
  const height = useRef<number | null>(null);
  useEffect(() => {
    const node = box.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      height.current = node.offsetHeight;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const easeTo = (next: number) => {
    const node = box.current;
    const was = height.current;
    if (!node || was === null || was === next) return;
    // From this frame on, not the next: the animation writes its first height a frame later.
    node.style.height = `${was}px`;
    void animate(node, { height: [was, next] }, transition({ duration: 0.28, ease: EASE_ENTER })).then(() => {
      node.style.height = "";
    });
  };
  return (
    <div className="relative p-4">
      {head}
      <div ref={box} className="relative">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div
            key={working ? "work" : row ? "result" : "none"}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, transition: transition({ duration: 0.25, delay: 0.1 }) }}
            exit={{ opacity: 0, transition: transition({ duration: 0.15 }) }}
          >
            <RowContent onHeight={easeTo}>{row ? <div className="pt-3">{row}</div> : null}</RowContent>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

/**
 * How far the work is, in its own measure, and at the end a count in words.
 * The whole row opens the steps under it: a button laid beneath its content,
 * so a progress bar in it is still read as one.
 */
export function CommandCardWork({
  label,
  count,
  steps,
  children,
}: {
  /** What the row opens, for a screen reader: "Show the steps". */
  label: string;
  count: ReactNode;
  /** Null: there is nothing to open, and the row is not pressed. */
  steps: ReactNode;
  children: ReactNode;
}) {
  const [opened, setOpen] = useState(false);
  const open = opened && steps !== null;
  const id = useId();
  return (
    <div>
      <div className="relative flex h-9 items-center gap-4">
        {steps === null ? null : (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            aria-label={label}
            onClick={() => setOpen((was) => !was)}
            className="touch-hit absolute inset-y-0 -inset-x-2 rounded-lg transition-colors hover:bg-[hsl(var(--hover-surface)/0.5)] focus-ring"
          />
        )}
        <div className="pointer-events-none relative flex min-w-0 flex-1 items-center">{children}</div>
        <span className="pointer-events-none relative flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
          <span data-testid="command-card-count">{count}</span>
          <ChevronDown
            aria-hidden
            className={cn(
              "h-3.5 w-3.5 transition-[transform,opacity] duration-200 motion-reduce:transition-none",
              open && "rotate-180",
              steps === null && "opacity-0",
            )}
          />
        </span>
      </div>
      <Collapse open={open} id={id}>
        <div className="pt-2">{steps}</div>
      </Collapse>
    </div>
  );
}

/** What can be done with the result: the main action, a quiet word, and the icon actions at the far end. */
export function CommandCardActions({
  note,
  icons,
  testId,
  children,
}: {
  note?: ReactNode;
  icons?: ReactNode;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-2" data-testid={testId}>
      {children}
      {/* A note with too little room beside the action goes under it, and the icons with it. */}
      <div className={cn("flex flex-1 items-center gap-3", note ? "min-w-44" : "min-w-0")}>
        <div className="min-w-0 flex-1 text-xs leading-4 text-muted-foreground">{note}</div>
        {icons ? <div className="-mr-2.5 flex shrink-0 gap-1">{icons}</div> : null}
      </div>
    </div>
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

/** Stop, at the head's far end. Like the composer's it asks nothing: what was made stays. */
export function CommandCardStop({ label, onStop }: { label: string; onStop: () => void }) {
  return (
    <CommandCardIconButton
      icon={Square}
      iconClassName="h-3 w-3 fill-current"
      label={label}
      onClick={onStop}
      className="-mr-2.5 hover:bg-destructive/10 hover:text-destructive"
    />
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
