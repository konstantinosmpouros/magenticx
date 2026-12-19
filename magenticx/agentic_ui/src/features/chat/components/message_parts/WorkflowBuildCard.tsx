/**
 * One `/workflow` build in the chat (plan 50 R10, the preview's
 * `WorkflowBuild`): not a stream of turns but ONE card (`WorkflowCard`: graph
 * strip, body, footer), in the calm of a deep research run. While the build
 * runs: the draft's graph growing in the strip as steps are added, a thin
 * progress bar on its edge, "Workflow draft · <stage>" with a "Building…" (or
 * "Updating…" for a follow-up) badge, Stop, and the last lines of its
 * activity log ticking by; "Open details" shows the whole log. When the
 * draft arrives the card morphs into the draft tile (`WorkflowDraftTile`, the
 * same card) in place. While the builder waits on its questions (answered in
 * the chat's ask-user takeover) the badge reads "Waiting for your answers",
 * calmly. A run that ended without a draft: answered in chat draws nothing
 * (the reply is the answer; never a failure); stopped or failed (only for a real error)
 * is the card with what was built so far and a "Stopped" / "Failed" badge. A
 * tile a later follow-up changes shows "Updating…", then steps back to one
 * line once the new tile below replaces it.
 *
 * A build that changed a workflow the user had already saved (`existing`)
 * reads that workflow (`useWorkflowDraftSaved`): its details show the
 * draft's changes against the live version, and its tile offers Publish and
 * Discard changes — both sent with the `draftRev` that was read, so they act
 * on exactly the changes shown (a newer edit is a 409: re-read, tell the user).
 *
 * Its state is the answer's `WorkflowBuildBlock` (folded from
 * `WORKFLOW_BUILD` / `WORKFLOW_DRAFT`, so it replays on reload) and the run's
 * status; the conversation around it (`WorkflowBuildsContext`) says whether
 * a follow-up is involved. Questions arrive through the composer's ask-user
 * takeover, as for any agent. Written from scratch: no ready-made component
 * is a build card; it uses the shared card parts, sheet, menu and dialog.
 */
import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { Check, PanelRightOpen, Square, Workflow as WorkflowIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { WorkflowBuildBlock, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { discardAgentWorkflow, discardWorkflowChanges, publishWorkflow } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { toastError } from "@/shared/lib/toast";
import { useToast } from "@/shared/hooks/use-toast";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { workflowFromChatPath, workflowPath } from "@/features/workflows/lib/routes";
import { useWorkflowDraftSaved } from "@/features/chat/hooks/useWorkflowDraftSaved";
import { useWorkflowBuilds } from "@/features/chat/lib/workflowBuildContext";
import { draftEndedState, markDraftEnded } from "@/features/chat/lib/workflowBuilds";
import {
  buildCardPhase,
  cardProgress,
  recentLog,
  stageLabel,
  stepsLabel,
  type BuildRunStatus,
} from "@/features/chat/lib/workflowBuildView";
import {
  WorkflowCardButton,
  WorkflowCardFooter,
  WorkflowCardHeading,
  WorkflowCardSurface,
  WorkflowGraphStrip,
  WorkflowStatusBadge,
} from "./WorkflowCard";
import { WorkflowBuildDetails } from "./WorkflowBuildDetails";
import { WorkflowDraftTile, type WorkflowTileChanges } from "./WorkflowDraftTile";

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
  /** Paused on the builder's questions: a calm status, no spinner. */
  waiting: boolean;
  onDetails: () => void;
  onStop: (() => void) | null;
}) {
  const { t } = useTranslation("chat");
  const reduce = useReducedMotion() ?? false;
  const log = recentLog(block, true);
  const progress = cardProgress(block);
  const graph = block.graph;
  return (
    <WorkflowCardSurface
      graph={graph}
      aria-label={t(waiting ? "wfCard.ariaWaiting" : updating ? "wfCard.ariaUpdating" : "wfCard.ariaBuilding", { title })}
      aria-busy={!waiting}
      data-testid="workflow-build-card"
      data-stage={block.stage}
      data-waiting={waiting || undefined}
    >
      <WorkflowGraphStrip
        graph={graph}
        grow={!updating}
        pulseId={updating ? graph?.nodes[0]?.id : undefined}
        testId="workflow-build-graph"
        placeholder={t("wfCard.placeholder")}
      >
        <div
          className="absolute inset-x-0 -bottom-px h-0.5 overflow-hidden bg-transparent"
          role="progressbar"
          aria-label={t("wfCard.buildProgress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <motion.div
            className="h-full w-full origin-left bg-primary"
            initial={false}
            animate={{ scaleX: progress }}
            transition={{ duration: reduce ? 0 : 0.6, ease: EASE_ENTER }}
          />
        </div>
      </WorkflowGraphStrip>
      <div className="px-4 pb-2 pt-3">
        <WorkflowCardHeading
          title={title}
          caption={
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={waiting ? "waiting" : block.stage}
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reduce ? undefined : { opacity: 0 }}
                transition={{ duration: 0.18, ease: EASE_ENTER }}
                data-testid="workflow-build-stage"
              >
                {waiting ? t("wfCard.draft") : t("wfCard.draftWith", { detail: stageLabel(block.stage) })}
              </motion.span>
            </AnimatePresence>
          }
          status={
            <WorkflowStatusBadge
              status={waiting ? "waiting" : updating ? "updating" : "building"}
              testId="workflow-build-status"
            />
          }
          action={
            onStop ? (
              <button
                type="button"
                onClick={onStop}
                className="touch-hit relative inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
                aria-label={t("wfCard.stopBuilding")}
              >
                <Square className="h-3 w-3" aria-hidden /> {t("wfCard.stop")}
              </button>
            ) : null
          }
        />
        <ol className="mt-2.5 space-y-1" aria-label={t("wfCard.activity")}>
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
      </div>
      <WorkflowCardFooter
        note={
          waiting
            ? t("wfCard.noteWaiting")
            : block.existing
              ? t("wfCard.notePublish")
              : t("wfCard.noteReview")
        }
      >
        <WorkflowCardButton
          quiet
          onClick={onDetails}
          className="gap-1.5 px-3 text-primary hover:text-primary"
        >
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden /> {t("wfCard.openDetails")}
        </WorkflowCardButton>
      </WorkflowCardFooter>
    </WorkflowCardSurface>
  );
}

/**
 * A build that ended without a draft: stopped by the user, or failed. The
 * same card, with what was built so far (if anything) and the badge saying
 * how it ended; Open draft when a partial draft exists, Details always.
 */
function EndedCard({
  phase,
  block,
  title,
  workflowId,
  onOpen,
  onDetails,
}: {
  phase: "stopped" | "failed";
  block: WorkflowBuildBlock;
  title: string;
  workflowId?: string;
  onOpen: () => void;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const what =
    phase === "stopped"
      ? workflowId
        ? t("wfCard.stoppedKept")
        : t("wfCard.stoppedNothing")
      : workflowId
        ? t("wfCard.failedKept")
        : t("wfCard.failedNothing");
  const steps = block.graph?.nodes.length ?? 0;
  return (
    <WorkflowCardSurface
      entrance
      graph={block.graph}
      aria-label={t("wfCard.endedAria", { title, phase: t(`workflowBuild.status.${phase}`) })}
      data-testid="workflow-build-ended"
      data-phase={phase}
    >
      {steps ? (
        <WorkflowGraphStrip graph={block.graph} testId="workflow-build-graph" onOpen={workflowId ? onOpen : undefined} />
      ) : null}
      <div className="px-4 pb-3.5 pt-3">
        <WorkflowCardHeading
          title={title}
          caption={steps ? t("wfCard.draftWith", { detail: stepsLabel(steps) }) : t("wfCard.draft")}
          status={<WorkflowStatusBadge status={phase} />}
        />
        <p className="mt-2 text-[12.5px] leading-5 text-muted-foreground">{what}</p>
      </div>
      <WorkflowCardFooter>
        {workflowId ? <WorkflowCardButton onClick={onOpen}>{t("wfCard.openDraft")}</WorkflowCardButton> : null}
        <WorkflowCardButton quiet onClick={onDetails}>
          {t("wfCard.details")}
        </WorkflowCardButton>
      </WorkflowCardFooter>
    </WorkflowCardSurface>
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
  const { t } = useTranslation("chat");
  const navigate = useNavigate();
  const compact = useIsMobile();
  const { toast } = useToast();
  const builds = useWorkflowBuilds();
  const turn = messageId && builds ? builds.turnOf(messageId) : null;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const workflowId = block.draft?.workflowId ?? block.workflowId;
  const [ended, setEnded] = useState<WorkflowDraftTileState | null>(() => draftEndedState(workflowId));
  const phase = buildCardPhase(block, run);
  // Saved (or gone) since: the workflow itself says, once the tile shows.
  const {
    state: server,
    workflow: current,
    adopt,
    refresh,
  } = useWorkflowDraftSaved(builds?.userId ?? null, workflowId, phase === "tile" && !ended);
  const [outcome, setOutcome] = useState<WorkflowTileChanges["outcome"]>(null);
  const [busy, setBusy] = useState<WorkflowTileChanges["busy"]>(null);
  const updating = Boolean(turn?.followUp);
  const title = block.draft?.name || turn?.previousDraftName || t("wfCard.newWorkflow");
  // A saved workflow opens as itself (its view); a draft opens in the builder with the "Draft from chat" banner.
  const open = useCallback(() => {
    if (workflowId) navigate(server === "saved" ? workflowPath(workflowId) : workflowFromChatPath(workflowId));
  }, [navigate, server, workflowId]);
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
        toastError(toast, t("wfCard.discardFailed"), error);
        throw error;
      }
    };
  }, [t, toast, userId, workflowId]);

  const existing = block.draft?.existing === true;
  // Publish / Discard changes act on the draft as read: its revision is the compare-and-set.
  const changes = useMemo<WorkflowTileChanges | undefined>(() => {
    if (!existing || !userId || !workflowId) return undefined;
    const name = current?.name || block.draft?.name || "";
    /** The draft moved on since it was read: read it again and say so (nothing was done). */
    const stale = (error: unknown) => {
      if (
        !(error instanceof ApiError) ||
        error.status !== 409 ||
        error.detailObject?.code !== "stale_draft"
      )
        return false;
      refresh();
      toast({ title: t("wfCard.changedSince"), description: t("wfCard.changedSinceBody") });
      return true;
    };
    return {
      pending: current ? (current.unpublishedChanges ?? null) : null,
      outcome,
      busy,
      liveVersionNo: current?.liveVersionNo ?? null,
      onPublish: () => {
        if (!current || busy) return;
        setBusy("publish");
        const before = current.liveVersionNo;
        publishWorkflow(userId, workflowId, current.draftRev)
          .then((published) => {
            adopt(published);
            setOutcome("published");
            const n = published.liveVersionNo ?? before ?? 1;
            toast(
              published.liveVersionNo !== before
                ? {
                    title: t("wfCard.published", { n }),
                    description: t("wfCard.publishedBody", { name }),
                  }
                : { title: t("wfCard.nothingToPublish") },
            );
          })
          .catch((error: unknown) => {
            if (stale(error)) return;
            if (error instanceof ApiError && error.status === 422) {
              toast({
                title: t("wfCard.publishFailed"),
                description: `${error.message} ${t("wfCard.publishIssues")}`,
              });
              return;
            }
            toastError(toast, t("wfCard.publishFailed"), error);
          })
          .finally(() => setBusy(null));
      },
      onDiscard: async () => {
        if (!current || busy) return;
        setBusy("discard");
        try {
          const reverted = await discardWorkflowChanges(userId, workflowId, current.draftRev);
          adopt(reverted);
          setOutcome("reverted");
          toast({
            title: t("wfCard.changesDiscarded"),
            description: t("wfCard.changesDiscardedBody", { name, n: reverted.liveVersionNo ?? 1 }),
          });
        } catch (error) {
          if (stale(error)) return;
          toastError(toast, t("wfCard.discardChangesFailed"), error);
          throw error;
        } finally {
          setBusy(null);
        }
      },
    };
  }, [
    adopt,
    block.draft?.name,
    busy,
    current,
    existing,
    outcome,
    refresh,
    t,
    toast,
    userId,
    workflowId,
  ]);

  const tileState: WorkflowDraftTileState =
    ended ??
    (turn?.supersededBy === "updating"
      ? "updating"
      : server === "gone"
        ? "gone"
        : server === "saved"
          ? "saved"
          : "ready");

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
        {t("wfCard.earlierVersion", { name: block.draft!.name })}
      </motion.p>
    );
  } else if (phase === "tile") {
    body = (
      <motion.div key="tile" layoutId={`wf-build-${block.buildId}`} transition={{ layout: MORPH }}>
        <WorkflowDraftTile
          draft={block.draft!}
          graph={block.graph}
          state={tileState}
          changes={changes}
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
    // It replied in chat and built nothing (it listed the user's workflows, asked, or
    // just answered): the answer says it all, so the card draws nothing — no "no
    // workflow built" note under a reply that never meant to build one.
    return null;
  } else {
    body = (
      <motion.div key={phase}>
        <EndedCard
          phase={phase}
          block={block}
          title={title}
          workflowId={workflowId}
          onOpen={open}
          onDetails={() => setDetailsOpen(true)}
        />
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
        workflow={existing ? current : null}
      />
    </LayoutGroup>
  );
}
