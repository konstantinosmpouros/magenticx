/**
 * The Workflow builder's card in the chat (plan 50 R10): the build card while
 * it runs, the draft tile once the draft is in, and a build that stopped or
 * failed. It wears the shared agent-command card shell
 * (`command_card/CommandCard.tsx`) and adds its own header: the draft's graph
 * in miniature on a fixed-height strip, always whole (fitView-style: a long or
 * branching graph scales down, the card never grows for it); the card's width
 * follows the graph, 360-600px. The names here are the builder's, so its
 * cards read as before the shell was shared.
 */
import { useTranslation } from "react-i18next";
import { useMemo, type ComponentPropsWithoutRef, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleStop,
  LoaderCircle,
  MessageCircleQuestion,
  RotateCcw,
  Workflow as WorkflowIcon,
} from "lucide-react";

import type { WorkflowBuildGraph } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { miniGraph, miniGraphWidth } from "@/shared/lib/workflowMiniGraph";
import type { ButtonProps } from "@/shared/ui/button";
import { WorkflowMiniGraph } from "@/shared/ui/workflow-mini-graph";
import { cardStatusLabel, type WorkflowCardStatus } from "@/features/chat/lib/workflowBuildView";
import {
  COMMAND_CARD_WIDTH,
  CommandCardButton,
  CommandCardFooter,
  CommandCardHeading,
  CommandCardStatusBadge,
  CommandCardSurface,
  type CommandCardStatusLook,
} from "./command_card/CommandCard";

/** The card's width bounds (px): never narrower or wider, whatever the graph. */
const CARD_MIN = 360;
const CARD_MAX = 600;
/** Without a graph (a build with no steps yet, a run that failed first). */
const CARD_PLAIN = COMMAND_CARD_WIDTH;

/** The card's width: a bit wider for a wider graph, within the bounds. */
function cardWidth(graph: WorkflowBuildGraph | null | undefined): number {
  if (!graph || !graph.nodes.length) return CARD_PLAIN;
  const drawing = miniGraphWidth(miniGraph(graph)) * 1.25 + 80;
  return Math.round(Math.min(CARD_MAX, Math.max(CARD_MIN, drawing)));
}

/**
 * The surface: the shared command card, as wide as its graph wants
 * (360-600px); on a phone it is the message's full width.
 */
export function WorkflowCardSurface({
  graph,
  ...rest
}: Omit<ComponentPropsWithoutRef<typeof CommandCardSurface>, "width"> & {
  /** The graph the strip draws: the card's width follows it. */
  graph?: WorkflowBuildGraph | null;
}) {
  const width = useMemo(() => cardWidth(graph), [graph]);
  return <CommandCardSurface width={width} {...rest} />;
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

const STATUS_LOOK: Record<WorkflowCardStatus, CommandCardStatusLook> = {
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

/** The status badge: the shared one, with the builder's statuses. */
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
  return (
    <CommandCardStatusBadge
      status={status}
      look={STATUS_LOOK[status]}
      label={cardStatusLabel(status, errors)}
      testId={testId}
    />
  );
}

/** The body's head (the shared one): the draft's name, then the caption and the badge. */
export function WorkflowCardHeading(props: {
  title: string;
  caption: ReactNode;
  status: ReactNode;
  action?: ReactNode;
}) {
  return <CommandCardHeading {...props} />;
}

/** The footer (the shared one), under the builder's test id. */
export function WorkflowCardFooter({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return (
    <CommandCardFooter note={note} testId="workflow-card-footer">
      {children}
    </CommandCardFooter>
  );
}

/** A footer button (the shared one): primary (Open draft) or quiet (Discard, Details, Open details). */
export function WorkflowCardButton(props: ButtonProps & { quiet?: boolean }) {
  return <CommandCardButton {...props} />;
}
