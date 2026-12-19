/**
 * The one card every `/workflow` build wears in the chat (plan 50 R10): the
 * build card while it runs, the draft tile once the draft is in, and a build
 * that stopped or failed. One bordered surface in three bands, so the card
 * morphs from one state to the next without anything jumping out of it:
 *
 * - **header**: the draft's graph in miniature on a fixed-height strip,
 *   always whole (fitView-style: a long or branching graph scales down, the
 *   card never grows for it); the card's width follows the graph, 360-600px;
 * - **body**: the name, then "Workflow draft · 3 steps" with the status as a
 *   small badge on the same line, then what the state adds (the log, the
 *   assumptions);
 * - **footer**: the actions, primary first, with a muted helper line that
 *   sits at the far end on a wide card and under the buttons on a narrow one
 *   (a container query: the card is as wide as the message, not the screen).
 *
 * The chrome is the approval card's (radius, border, shadow, footer rule,
 * button sizes), so the chat's cards read as one family. Written here because
 * no ready-made component is a build card; the badge is the shared
 * `StatusChip`, the buttons the shared `Button`.
 */
import { useTranslation } from "react-i18next";
import { useMemo, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  CircleStop,
  LoaderCircle,
  MessageCircleQuestion,
  RotateCcw,
  Workflow as WorkflowIcon,
  type LucideIcon,
} from "lucide-react";

import type { WorkflowBuildGraph } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { miniGraph, miniGraphWidth } from "@/shared/lib/workflowMiniGraph";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Button, type ButtonProps } from "@/shared/ui/button";
import { StatusChip, type StatusChipTone } from "@/shared/ui/status-chip";
import { WorkflowMiniGraph } from "@/shared/ui/workflow-mini-graph";
import { cardStatusLabel, type WorkflowCardStatus } from "@/features/chat/lib/workflowBuildView";

/** The card's width bounds (px): never narrower or wider, whatever the graph. */
const CARD_MIN = 360;
const CARD_MAX = 600;
/** Without a graph (a build with no steps yet, a run that failed first). */
const CARD_PLAIN = 420;

/** The card's width: a bit wider for a wider graph, within the bounds. */
function cardWidth(graph: WorkflowBuildGraph | null | undefined): number {
  if (!graph || !graph.nodes.length) return CARD_PLAIN;
  const drawing = miniGraphWidth(miniGraph(graph)) * 1.25 + 80;
  return Math.round(Math.min(CARD_MAX, Math.max(CARD_MIN, drawing)));
}

/**
 * The surface: the approval card's chrome. Its width follows the graph
 * (360-600px); on a phone it is the message's full width.
 */
export function WorkflowCardSurface({
  entrance = false,
  graph,
  className,
  style,
  children,
  ...rest
}: Omit<ComponentPropsWithoutRef<"section">, "onAnimationStart" | "onDrag" | "onDragStart" | "onDragEnd"> & {
  /** Fade in on mount (a tile that did not morph from a build card: a reload, a share). */
  entrance?: boolean;
  /** The graph the strip draws: the card's width follows it. */
  graph?: WorkflowBuildGraph | null;
}) {
  const reduce = useReducedMotion() ?? false;
  const width = useMemo(() => cardWidth(graph), [graph]);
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

/**
 * The header strip: the graph on a quiet dotted ground, full card width. With
 * `onOpen` the strip opens the draft too (a mouse shortcut beside the Open
 * draft button, so it is kept out of the tab order). `children` sit on its
 * bottom edge (the build card's progress bar).
 */
export function WorkflowGraphStrip({
  graph,
  grow = false,
  pulseId,
  testId,
  placeholder,
  onOpen,
  children,
}: {
  graph: WorkflowBuildGraph | null;
  grow?: boolean;
  pulseId?: string;
  testId: string;
  /** What an empty strip says (a build with no steps yet); else the workflow icon. */
  placeholder?: string;
  onOpen?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const drawing =
    graph && graph.nodes.length ? (
      <div className="grid h-full w-full place-items-center transition-transform duration-200 ease-out [container-type:size] motion-reduce:transition-none [@media(hover:hover)]:group-hover/strip:scale-[1.02] motion-reduce:[@media(hover:hover)]:group-hover/strip:scale-100">
        <WorkflowMiniGraph spec={graph} grow={grow} pulseId={pulseId} fit testId={testId} />
      </div>
    ) : placeholder ? (
      <p className="w-full text-center text-[12px] text-muted-foreground">{placeholder}</p>
    ) : (
      <WorkflowIcon className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden />
    );
  const ground =
    "flex h-[6.5rem] w-full items-center bg-muted/40 bg-[radial-gradient(hsl(var(--muted-foreground)/0.16)_1px,transparent_1.2px)] [background-size:14px_14px] px-5 py-4";
  return (
    <div className="relative border-b border-border/60" data-testid="workflow-card-header">
      {onOpen ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          onClick={onOpen}
          title={t("parts.openInBuilder")}
          className={cn(ground, "group/strip cursor-pointer")}
        >
          {drawing}
        </button>
      ) : (
        <div className={ground}>{drawing}</div>
      )}
      {children}
    </div>
  );
}

const STATUS_LOOK: Record<WorkflowCardStatus, { tone: StatusChipTone; icon: LucideIcon; spin?: boolean }> = {
  building: { tone: "neutral", icon: LoaderCircle, spin: true },
  updating: { tone: "neutral", icon: LoaderCircle, spin: true },
  waiting: { tone: "neutral", icon: MessageCircleQuestion },
  ready: { tone: "positive", icon: CheckCircle2 },
  saved: { tone: "positive", icon: CheckCircle2 },
  published: { tone: "positive", icon: CheckCircle2 },
  reverted: { tone: "muted", icon: RotateCcw },
  issues: { tone: "warning", icon: AlertTriangle },
  failed: { tone: "destructive", icon: AlertTriangle },
  stopped: { tone: "muted", icon: CircleStop },
};

/** The status badge: an icon and a word or two, never colour alone. */
export function WorkflowStatusBadge({
  status,
  errors = 0,
  testId,
}: {
  status: WorkflowCardStatus;
  /** For "issues": how many to fix. */
  errors?: number;
  testId?: string;
}) {
  const look = STATUS_LOOK[status];
  return (
    <span data-testid={testId} data-status={status} aria-live="polite" className="inline-flex max-w-full">
      <StatusChip
        tone={look.tone}
        icon={look.icon}
        label={cardStatusLabel(status, errors)}
        className={cn(look.spin && "[&_svg]:motion-safe:animate-spin")}
      />
    </span>
  );
}

/**
 * The body's head: the name (and a corner action: ⋯ or Stop), then the
 * caption and the badge on one line; they wrap only if the card is very narrow.
 */
export function WorkflowCardHeading({
  title,
  caption,
  status,
  action,
}: {
  title: string;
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
export function WorkflowCardFooter({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border/60 px-3 py-2.5"
      data-testid="workflow-card-footer"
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

/** A footer button: primary (Open draft) or quiet (Discard, Details, Open details); 44px on touch via `touch-hit`. */
export function WorkflowCardButton({ quiet = false, className, ...props }: ButtonProps & { quiet?: boolean }) {
  return (
    <Button type="button" variant={quiet ? "ghost" : "default"} className={cn(quiet ? QUIET : PRIMARY, className)} {...props} />
  );
}
