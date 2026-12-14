/**
 * One `/workflow` build in the chat (plan 50 R10, the preview's
 * `WorkflowBuild`): not a stream of turns but ONE card, in the calm of a deep
 * research run. While the build runs: a shimmering status ("Building workflow
 * · Adding steps…", "Updating · …" for a follow-up), a thin progress bar, the
 * draft's graph growing as steps are added, and the last lines of its
 * activity log ticking by; "Open details" shows the whole log. When the
 * draft arrives the card morphs into the draft tile (`WorkflowDraftTile`) in
 * place. While the builder waits on its questions (answered in the chat's
 * ask-user takeover) the card reads "Waiting for your answers", calmly. A run
 * that ended without a draft is one quiet line: answered in chat (neutral,
 * never a failure), stopped, or failed (only for a real error); a tile a
 * later follow-up changes shows "Updating…", then steps back to one line once
 * the new tile below replaces it.
 *
 * Its state is the answer's `WorkflowBuildBlock` (folded from
 * `WORKFLOW_BUILD` / `WORKFLOW_DRAFT`, so it replays on reload) and the run's
 * status; the conversation around it (`WorkflowBuildsContext`) says whether
 * a follow-up is involved. Questions arrive through the composer's ask-user
 * takeover, as for any agent. Written from scratch: no ready-made component
 * is a build card; it uses the shared tile, sheet, menu and dialog.
 */
import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { Check, MessageCircleQuestion, PanelRightOpen, Square, Workflow as WorkflowIcon, X } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { WorkflowBuildBlock, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { WORKFLOW_KIND_TILE } from "@/shared/lib/workflowKinds";
import { discardAgentWorkflow } from "@/shared/lib/api";
import { toastError } from "@/shared/lib/toast";
import { useToast } from "@/shared/hooks/use-toast";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { WorkflowMiniGraph } from "@/shared/ui/workflow-mini-graph";
import { workflowFromChatPath } from "@/features/workflows/lib/routes";
import { useWorkflowBuilds } from "@/features/chat/lib/workflowBuildContext";
import { draftEndedState, markDraftEnded } from "@/features/chat/lib/workflowBuilds";
import {
  ANSWERED_LABEL,
  buildCardPhase,
  cardProgress,
  recentLog,
  stageLabel,
  WAITING_LABEL,
  type BuildRunStatus,
} from "@/features/chat/lib/workflowBuildView";
import { WorkflowBuildDetails } from "./WorkflowBuildDetails";
import { WorkflowDraftTile } from "./WorkflowDraftTile";

const MORPH = { duration: 0.42, ease: EASE_ENTER };

function BuildingCard({
  block,
  title,
  updating,
  waiting,
  onDetails,
  onStop,
}: {
  block: WorkflowBuildBlock;
  title: string;
  updating: boolean;
  /** Paused on the builder's questions: a calm status, no shimmer. */
  waiting: boolean;
  onDetails: () => void;
  onStop: (() => void) | null;
}) {
  const reduce = useReducedMotion() ?? false;
  const log = recentLog(block, true);
  const progress = cardProgress(block);
  const status = waiting ? WAITING_LABEL : `${stageLabel(block.stage)}…`;
  const graph = block.graph;
  return (
    <section
      className="w-full max-w-[34rem] overflow-hidden rounded-[1.4rem] border border-border bg-card shadow-[0_10px_30px_-24px_hsl(var(--foreground)/0.6)]"
      aria-label={`${waiting ? "Waiting on" : updating ? "Updating" : "Building"} workflow ${title}`}
      aria-busy={!waiting}
      data-testid="workflow-build-card"
      data-stage={block.stage}
      data-waiting={waiting || undefined}
    >
      <div className="flex items-start gap-3 px-4 pt-3.5">
        <span
          className={cn(WORKFLOW_KIND_TILE, "mt-0.5 h-9 w-9 rounded-xl")}
          style={{ ["--wf-accent" as string]: "var(--primary)" }}
        >
          <WorkflowIcon className="h-[17px] w-[17px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14.5px] font-semibold text-foreground">{title}</p>
          <AnimatePresence mode="wait" initial={false}>
            <motion.p
              key={waiting ? "waiting" : block.stage}
              initial={reduce ? false : { opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? undefined : { opacity: 0, y: -3 }}
              transition={{ duration: 0.18, ease: EASE_ENTER }}
              className={cn(
                "truncate text-[12.5px] font-medium",
                waiting ? "inline-flex max-w-full items-center gap-1.5 text-primary" : "shimmer-text motion-safe:animate-shimmer-text",
              )}
              aria-live="polite"
              data-testid="workflow-build-status"
            >
              {waiting ? <MessageCircleQuestion className="h-3.5 w-3.5 flex-shrink-0" aria-hidden /> : null}
              {waiting ? null : (
                <span className="max-sm:hidden">{updating ? "Updating · " : "Building workflow · "}</span>
              )}
              <span className="truncate">{status}</span>
            </motion.p>
          </AnimatePresence>
        </div>
        {onStop ? (
          <button
            type="button"
            onClick={onStop}
            className="touch-hit relative -mr-1 inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
            aria-label="Stop building"
          >
            <Square className="h-3 w-3" aria-hidden /> Stop
          </button>
        ) : null}
      </div>
      <div
        className="mx-4 mt-3 h-0.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label="Build progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <motion.div
          className="h-full w-full origin-left rounded-full bg-primary"
          initial={false}
          animate={{ scaleX: progress }}
          transition={{ duration: reduce ? 0 : 0.6, ease: EASE_ENTER }}
        />
      </div>
      <div className="px-4 pt-3">
        <div className="flex min-h-[5.5rem] items-center rounded-xl bg-background/50 px-2 py-2.5">
          {graph && graph.nodes.length ? (
            <WorkflowMiniGraph
              spec={graph}
              grow={!updating}
              pulseId={updating ? graph.nodes[0]?.id : undefined}
              testId="workflow-build-graph"
            />
          ) : (
            <p className="w-full text-center text-[12px] text-muted-foreground">Steps appear here as they are added.</p>
          )}
        </div>
      </div>
      <ol className="space-y-1 px-4 pb-1 pt-3" aria-label="Activity">
        <AnimatePresence initial={false}>
          {log.map((line) => (
            <motion.li
              key={line.key}
              layout={reduce ? false : "position"}
              initial={reduce ? false : { opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? undefined : { opacity: 0 }}
              transition={{ duration: 0.24, ease: EASE_ENTER }}
              className="flex items-start gap-2 text-[12.5px]"
            >
              <span className="mt-[3px] flex h-3.5 w-3.5 flex-shrink-0 items-center justify-center">
                {line.finished ? (
                  <Check className="h-3.5 w-3.5 text-success" aria-hidden />
                ) : (
                  <span
                    className={cn("h-1.5 w-1.5 rounded-full bg-primary", !waiting && "motion-safe:animate-pulse")}
                    aria-hidden
                  />
                )}
              </span>
              <span className={cn("min-w-0 truncate", line.finished ? "text-muted-foreground" : "text-foreground")}>
                {line.text}
              </span>
            </motion.li>
          ))}
        </AnimatePresence>
      </ol>
      <div className="flex items-center gap-2 px-4 pb-3 pt-1.5">
        <span className="text-[11.5px] text-muted-foreground max-sm:hidden">
          {waiting ? "Answer the questions below to start the build" : "Nothing runs until you review and save it"}
        </span>
        <button
          type="button"
          onClick={onDetails}
          className="touch-hit relative ml-auto inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium text-primary transition-colors hover:bg-primary/10 focus-ring"
        >
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden /> Open details
        </button>
      </div>
    </section>
  );
}

/**
 * A build that ended in a chat answer, with nothing built (asked, then
 * replied; or a reply with no build): a quiet, neutral line — not a failure,
 * so no ✕, no red and no "Failed" panel behind it.
 */
function AnsweredNote() {
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="workflow-build-answered">
      <WorkflowIcon className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />
      {ANSWERED_LABEL}
    </p>
  );
}

/** A build that ended without a draft: stopped by the user, or failed. */
function EndedNote({
  phase,
  workflowId,
  onOpen,
  onDetails,
}: {
  phase: "stopped" | "failed";
  workflowId?: string;
  onOpen: () => void;
  onDetails: () => void;
}) {
  const what =
    phase === "stopped"
      ? workflowId
        ? "Stopped. The draft keeps what was built so far."
        : "Stopped. Nothing was built."
      : workflowId
        ? "The build failed. The draft keeps what was built so far."
        : "The build failed. Nothing was built.";
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground" data-testid="workflow-build-ended" data-phase={phase}>
      <span className="inline-flex items-center gap-2">
        <X className={cn("h-3.5 w-3.5", phase === "failed" && "text-destructive")} aria-hidden />
        {what}
      </span>
      {workflowId ? (
        <button type="button" onClick={onOpen} className="touch-hit relative font-medium text-primary hover:underline focus-ring">
          Open draft
        </button>
      ) : null}
      <button type="button" onClick={onDetails} className="touch-hit relative font-medium text-primary hover:underline focus-ring">
        Details
      </button>
    </p>
  );
}

export function WorkflowBuildCard({
  block,
  run,
  messageId,
}: {
  block: WorkflowBuildBlock;
  run: BuildRunStatus;
  /** The answer this build is in (its turn in the conversation). */
  messageId?: string;
}) {
  const navigate = useNavigate();
  const compact = useIsMobile();
  const { toast } = useToast();
  const builds = useWorkflowBuilds();
  const turn = messageId && builds ? builds.turnOf(messageId) : null;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const workflowId = block.draft?.workflowId ?? block.workflowId;
  const [ended, setEnded] = useState<WorkflowDraftTileState | null>(() => draftEndedState(workflowId));
  const phase = buildCardPhase(block, run);
  const updating = Boolean(turn?.followUp);
  const title = block.draft?.name || turn?.previousDraftName || "New workflow";
  const open = useCallback(() => {
    if (workflowId) navigate(workflowFromChatPath(workflowId));
  }, [navigate, workflowId]);
  const userId = builds?.userId ?? null;
  const discard = useMemo(() => {
    if (!userId || !workflowId) return undefined;
    return async () => {
      try {
        await discardAgentWorkflow(userId, workflowId);
        markDraftEnded(workflowId, "discarded");
        setEnded("discarded");
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404) {
          markDraftEnded(workflowId, "gone");
          setEnded("gone");
          return;
        }
        toastError(toast, "The draft could not be discarded", error);
        throw error;
      }
    };
  }, [toast, userId, workflowId]);

  const tileState: WorkflowDraftTileState =
    ended ?? (turn?.supersededBy === "updating" ? "updating" : "ready");

  let body;
  if (phase === "tile" && turn?.supersededBy === "updated" && !ended) {
    // A follow-up below changed this draft: its tile there is the current one.
    body = (
      <motion.p
        key="superseded"
        className="flex items-center gap-2 text-[13px] text-muted-foreground"
        data-testid="workflow-draft-superseded"
      >
        <WorkflowIcon className="h-3.5 w-3.5" aria-hidden />
        {`Earlier version of “${block.draft!.name}” · updated below`}
      </motion.p>
    );
  } else if (phase === "tile") {
    body = (
      <motion.div key="tile" layoutId={`wf-build-${block.buildId}`} transition={{ layout: MORPH }}>
        <WorkflowDraftTile
          draft={block.draft!}
          graph={block.graph}
          state={tileState}
          onOpen={open}
          onDiscard={discard}
          onDetails={() => setDetailsOpen(true)}
        />
      </motion.div>
    );
  } else if (phase === "building" || phase === "waiting") {
    body = (
      <motion.div key="card" layoutId={`wf-build-${block.buildId}`} transition={{ layout: MORPH }}>
        <BuildingCard
          block={block}
          title={title}
          updating={updating}
          waiting={phase === "waiting"}
          onDetails={() => setDetailsOpen(true)}
          onStop={builds?.onStop ?? null}
        />
      </motion.div>
    );
  } else if (phase === "answered") {
    body = (
      <motion.div key="answered">
        <AnsweredNote />
      </motion.div>
    );
  } else {
    body = (
      <motion.div key={phase}>
        <EndedNote phase={phase} workflowId={workflowId} onOpen={open} onDetails={() => setDetailsOpen(true)} />
      </motion.div>
    );
  }

  return (
    <LayoutGroup id={`wf-build-${block.buildId}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        {body}
      </AnimatePresence>
      <WorkflowBuildDetails
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        compact={compact}
        block={block}
        title={title}
        running={phase === "building" || phase === "waiting"}
      />
    </LayoutGroup>
  );
}
