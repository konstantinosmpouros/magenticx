/**
 * The workflow's card in the chat (plan 50 R10), one work card (`command_card/`)
 * from the first step to the workflow that runs: the card is the board its steps
 * stand on (`WorkflowScene`), always the whole of it. Over the board its title,
 * how it stands and the actions; under it one strip: the three stages while it is
 * built, then what is to know about it. The build, its outcome and an old draft
 * fill these (`WorkflowBuildCard`, `WorkflowDraftTile`); the
 * card around them stays the same one, so the board passes from being built to
 * being on.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CirclePause, CircleStop, PanelRight, RotateCcw, Workflow as WorkflowIcon, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { WorkflowBuildBlock, WorkflowBuildGraph } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { cardStatusLabel, type WorkflowCardStatus } from "@/features/chat/lib/workflowBuildView";
import { CommandCardScene, CommandCardSurface } from "./command_card/CommandCard";
import { CommandCardHead, CommandCardIconButton, CommandCardNotice } from "./command_card/CommandCardParts";
import { BOARD_HEIGHT, WorkflowScene, type WorkflowBoardState } from "./command_card/scenes/WorkflowScene";

const NO_STEPS: ReadonlySet<string> = new Set();

/** The board's ground, under the whole card. */
const DOTS =
  "bg-background bg-[radial-gradient(hsl(var(--muted-foreground)/0.24)_1px,transparent_1.2px)] [background-position:4px_4px] [background-size:16px_16px]";

export function WorkflowCard({
  graph,
  board,
  adding = false,
  off = false,
  tests,
  troubled = NO_STEPS,
  sceneTestId,
  head,
  actions,
  foot,
  className,
  ...rest
}: Omit<ComponentPropsWithoutRef<typeof CommandCardSurface>, "children"> & {
  /** The steps so far; without any, a board that is not `building` is not shown. */
  graph: WorkflowBuildGraph | null;
  /** How the board stands. */
  board: WorkflowBoardState;
  /** A step is being added now. */
  adding?: boolean;
  /** Nothing came of it: the steps stay to look at, switched off. */
  off?: boolean;
  /** The steps the agent tried on their own. */
  tests?: WorkflowBuildBlock["tests"];
  /** The steps with something left to fix. */
  troubled?: ReadonlySet<string>;
  sceneTestId: string;
  head: Omit<ComponentPropsWithoutRef<typeof CommandCardHead>, "icon" | "ring" | "action">;
  /** What can be done, in the group at the head's far end. */
  actions: ReactNode;
  foot: ReactNode;
}) {
  return (
    <CommandCardSurface entrance={board === "building"} className={cn(DOTS, className)} {...rest}>
      <div className="flex min-h-16 items-center py-3 pl-4 pr-3">
        <div className="min-w-0 flex-1">
          <CommandCardHead
            {...head}
            icon={WorkflowIcon}
            ring="ring-background"
            action={
              <span className="flex shrink-0 items-center rounded-full border border-border bg-card p-0.5 shadow-[0_2px_10px_-4px_hsl(var(--scrim)/0.35)]">
                {actions}
              </span>
            }
          />
        </div>
      </div>
      {board === "building" || graph?.nodes.length ? (
        <div style={{ height: BOARD_HEIGHT }}>
          <CommandCardScene
            testId={sceneTestId}
            className={cn("h-full transition-[opacity,filter] duration-300 motion-reduce:transition-none", off && "opacity-45 grayscale")}
          >
            {(width) => (
              <WorkflowScene width={width} graph={graph} state={board} adding={adding} tests={tests} troubled={troubled} />
            )}
          </CommandCardScene>
        </div>
      ) : null}
      <div
        className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/70 bg-card/80 px-4 py-2 text-[13px] leading-[18px] text-muted-foreground"
        data-testid="workflow-card-footer"
      >
        {foot}
      </div>
    </CommandCardSurface>
  );
}

/** Details, in the head's group of actions, and the line that parts it from the action beside it. */
export function WorkflowDetailsButton({ alone = false, onDetails }: { alone?: boolean; onDetails: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <>
      <CommandCardIconButton icon={PanelRight} label={t("wfCard.details")} title={t("wfCard.details")} onClick={onDetails} className="h-8 w-8" />
      {alone ? null : <span aria-hidden className="h-4 w-px bg-border" />}
    </>
  );
}

/** What the agent assumed while it built it, behind a small link to the details. */
export function WorkflowAssumptions({ count, onDetails }: { count: number; onDetails: () => void }) {
  const { t } = useTranslation("chat");
  if (!count) return null;
  return (
    <button type="button" onClick={onDetails} className="touch-hit relative rounded font-medium text-primary hover:underline focus-ring">
      {t("workCard.assumptions", { count })}
    </button>
  );
}

const STATUS_LOOK: Partial<Record<WorkflowCardStatus, { icon?: LucideIcon; tone?: "success" | "warning" | "destructive" }>> = {
  saved: { icon: CheckCircle2 },
  published: { icon: CheckCircle2 },
  reverted: { icon: RotateCcw },
  on: { icon: CheckCircle2, tone: "success" },
  onChanged: { icon: CheckCircle2, tone: "success" },
  paused: { icon: CirclePause },
  needs: { icon: AlertTriangle, tone: "warning" },
  needsChange: { icon: AlertTriangle, tone: "warning" },
  issues: { icon: AlertTriangle, tone: "warning" },
  failed: { icon: AlertTriangle, tone: "destructive" },
  stopped: { icon: CircleStop },
};

/** How the draft stands, after the card's line. What its row already says (Review draft) is only read out. */
export function WorkflowStatusNotice({
  status,
  errors = 0,
  testId,
}: {
  status: WorkflowCardStatus;
  /** For "issues": how many to fix. */
  errors?: number;
  testId?: string;
}) {
  const label = cardStatusLabel(status, errors);
  if (status === "ready") {
    return (
      <span className="sr-only" data-testid={testId} data-status={status}>
        {label}
      </span>
    );
  }
  return (
    <CommandCardNotice {...STATUS_LOOK[status]} className="min-w-0 shrink" data-testid={testId} data-status={status} aria-live="polite">
      {label}
    </CommandCardNotice>
  );
}
