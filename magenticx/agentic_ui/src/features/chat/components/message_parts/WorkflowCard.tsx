/**
 * The workflow's card in the chat (plan 50 R10), one work card
 * (`command_card/`) from the first step to the finished draft: its scene is the
 * draft itself, modules landing on a board and wired to each other
 * (`WorkflowScene`), always the whole of it. The build, the draft and a build
 * that ended early fill its head and its row (`WorkflowBuildCard`,
 * `WorkflowDraftTile`); the card around them stays the same one, so the board
 * passes from being built to being done. When nothing came of it the board folds away.
 */
import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, CheckCircle2, CirclePause, CircleStop, RotateCcw, type LucideIcon } from "lucide-react";

import type { WorkflowBuildBlock, WorkflowBuildGraph } from "@/shared/lib/types";
import { cardStatusLabel, type WorkflowCardStatus } from "@/features/chat/lib/workflowBuildView";
import { CommandCardScene, CommandCardSurface } from "./command_card/CommandCard";
import { CommandCardBody, CommandCardNotice } from "./command_card/CommandCardParts";
import { Collapse } from "../Collapse";
import { WorkflowScene, type WorkflowBoardState } from "./command_card/scenes/WorkflowScene";

const NO_STEPS: ReadonlySet<string> = new Set();

export function WorkflowCard({
  graph,
  board,
  adding = false,
  tests,
  troubled = NO_STEPS,
  sceneTestId,
  onOpen,
  head,
  row,
  working,
  ...rest
}: Omit<ComponentPropsWithoutRef<typeof CommandCardSurface>, "children"> & {
  /** The steps so far; none yet on a board that is `building` is one that waits for its first, else no board. */
  graph: WorkflowBuildGraph | null;
  /** How the board stands; null: none is shown. */
  board: WorkflowBoardState | null;
  /** A step is being added now. */
  adding?: boolean;
  /** The steps the agent tried on their own. */
  tests?: WorkflowBuildBlock["tests"];
  /** The steps with something left to fix. */
  troubled?: ReadonlySet<string>;
  sceneTestId: string;
  /** Opens the draft: a mouse shortcut on the board beside the button that does it, so it is out of the tab order. */
  onOpen?: () => void;
  head: ReactNode;
  /** Null: the head says it all. */
  row: ReactNode;
  /** The row is how far the work is, else what can be done with the result. */
  working: boolean;
}) {
  const { t } = useTranslation("chat");
  const shown = board === "building" || graph?.nodes.length ? board : null;
  return (
    <CommandCardSurface entrance={board === "building"} {...rest}>
      <Collapse open={shown !== null}>
        <div className="relative border-b border-border/60" data-testid="workflow-card-header">
          <CommandCardScene testId={sceneTestId}>
            {(width) => (
              <WorkflowScene
                width={width}
                graph={graph}
                state={shown ?? "whole"}
                adding={adding}
                tests={tests}
                troubled={troubled}
              />
            )}
          </CommandCardScene>
          {onOpen ? (
            <button
              type="button"
              tabIndex={-1}
              aria-hidden
              onClick={onOpen}
              title={t("parts.openInBuilder")}
              className="absolute inset-0 cursor-pointer transition-colors duration-150 hover:bg-foreground/[0.03]"
            />
          ) : null}
        </div>
      </Collapse>
      <CommandCardBody working={working} head={head} row={row} />
    </CommandCardSurface>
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
    <CommandCardNotice {...STATUS_LOOK[status]} data-testid={testId} data-status={status} aria-live="polite">
      {label}
    </CommandCardNotice>
  );
}
