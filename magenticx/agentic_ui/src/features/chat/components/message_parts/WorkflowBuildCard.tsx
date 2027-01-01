/**
 * One workflow build in the chat (plan 50 R10): not a stream of turns but ONE
 * card (`WorkflowCard`), from its first step to the draft. While the build
 * runs: the steps landing on the board, the title and the time, what it did
 * last, Stop, and the three stages (Choose, Add, Check), which open the last
 * lines of its log and "Open details". When the draft arrives the same card
 * shows it (`WorkflowDraftTile`). While the builder waits on its questions
 * (answered in the chat's ask-user takeover) it says so, calmly. A run that
 * ended without a draft: answered in chat draws nothing (the reply is the
 * answer; never a failure); stopped or failed (only for a real error) is the
 * card with what was built so far and "Stopped" / "Failed". A tile a later
 * follow-up changes shows "Updating…", then steps back to one line once the
 * new tile below replaces it.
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
 * takeover, as for any agent.
 */
import { useTranslation } from "react-i18next";
import { useMemo, useState } from "react";
import { Check, PanelRight, Workflow as WorkflowIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { WorkflowBuildBlock, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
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
  cardStatusLabel,
  recentLog,
  stageLabel,
  stepsLabel,
  troubledSteps,
  type BuildRunStatus,
} from "@/features/chat/lib/workflowBuildView";
import { CommandCardButton } from "./command_card/CommandCard";
import {
  CommandCardActions,
  CommandCardClock,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardSteps,
  CommandCardStop,
  CommandCardSwap,
  CommandCardWork,
} from "./command_card/CommandCardParts";
import { WorkflowBuildDetails } from "./WorkflowBuildDetails";
import { WorkflowCard, WorkflowStatusNotice } from "./WorkflowCard";
import { WorkflowDraftActions, WorkflowDraftHead, type WorkflowTileChanges } from "./WorkflowDraftTile";

/** The build in three words, and the stages of the log each stands for. */
const STAGES = ["choose", "add", "check"] as const;
const STAGE_AT: Record<WorkflowBuildBlock["stage"], number> = {
  asking: 0,
  planning: 0,
  building: 1,
  checking: 2,
  done: 2,
  failed: 2,
};

/** What is happening while it builds: the newest line of its log, or that it waits for the user. */
function BuildHead({
  block,
  title,
  updating,
  waiting,
  onStop,
}: {
  block: WorkflowBuildBlock;
  title: string;
  updating: boolean;
  waiting: boolean;
  onStop: (() => void) | null;
}) {
  const { t } = useTranslation("chat");
  const last = block.log[block.log.length - 1];
  return (
    <CommandCardHead
      icon={WorkflowIcon}
      state={waiting ? "wait" : "work"}
      title={title}
      time={waiting ? null : <CommandCardClock startedAt={block.log[0]?.ts ?? null} />}
      line={waiting ? cardStatusLabel("waiting") : (last?.text ?? stageLabel(block.stage))}
      lineTestId="workflow-build-line"
      notice={updating && !waiting ? <WorkflowStatusNotice status="updating" testId="workflow-build-status" /> : null}
      action={onStop ? <CommandCardStop label={t("wfCard.stopBuilding")} onStop={onStop} /> : null}
    />
  );
}

/** How far the build is: its stage of the three; it opens the last lines of the log and the details. */
function BuildWork({
  block,
  waiting,
  onDetails,
}: {
  block: WorkflowBuildBlock;
  waiting: boolean;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const at = STAGE_AT[block.stage];
  const steps = block.graph?.nodes.length ?? 0;
  const note = waiting ? "wfCard.noteWaiting" : block.existing ? "wfCard.notePublish" : "wfCard.noteReview";
  return (
    <CommandCardWork
      label={t("workCard.showSteps")}
      // The stages need a phone's whole row; the board shows how many steps there are.
      count={steps ? <span className="hidden [@container(min-width:25rem)]:inline">{stepsLabel(steps)}</span> : null}
      steps={
        <>
          <CommandCardSteps
            label={t("wfCard.activity")}
            steps={recentLog(block, true).map((line) => ({
              id: line.key,
              text: line.text,
              state: line.finished ? "done" : "active",
              stateLabel: t(`research.planStatus.${line.finished ? "done" : "active"}`),
            }))}
          />
          <div className="flex items-center justify-between gap-3 pt-1 text-xs leading-4 text-muted-foreground">
            <span>{t(note)}</span>
            <CommandCardButton quiet onClick={onDetails} className="-mr-3.5">
              {t("wfCard.openDetails")}
            </CommandCardButton>
          </div>
        </>
      }
    >
      <span
        className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden text-[13px]"
        role="progressbar"
        aria-label={t("wfCard.buildProgress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(cardProgress(block) * 100)}
        aria-valuetext={stageLabel(block.stage)}
      >
        {STAGES.map((stage, index) => (
          <span key={stage} className={cn("flex min-w-0 items-center gap-2", index > 0 && "flex-1")}>
            {index ? (
              <span className={cn("h-[1.5px] min-w-2 flex-1", index <= at ? "bg-foreground/60" : "bg-muted-foreground/30")} />
            ) : null}
            <span
              className={cn(
                "flex items-center gap-1.5",
                index === at ? "shrink-0 font-medium text-foreground" : "min-w-0 text-muted-foreground",
              )}
            >
              {index < at ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <span
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-[2px]",
                    index === at ? "bg-primary" : "border-[1.5px] border-muted-foreground/60",
                  )}
                />
              )}
              <span className="truncate">{t(`workCard.stage.${stage}`)}</span>
            </span>
          </span>
        ))}
      </span>
    </CommandCardWork>
  );
}

/**
 * A build that ended without a draft: stopped by the user, or failed. The same
 * card, with what was built so far (if anything) and how it ended; Open draft
 * when a partial draft exists, Details always.
 */
function EndedCard({
  phase,
  block,
  title,
  kept,
  onOpen,
  onDetails,
}: {
  phase: "stopped" | "failed";
  block: WorkflowBuildBlock;
  title: string;
  /** A partial draft exists. */
  kept: boolean;
  /** Absent when there is no draft, or in a share. */
  onOpen?: () => void;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const steps = block.graph?.nodes.length ?? 0;
  return (
    <WorkflowCard
      graph={block.graph}
      building={false}
      sceneTestId="workflow-build-graph"
      onOpen={onOpen}
      aria-label={t("wfCard.endedAria", { title, phase: cardStatusLabel(phase) })}
      data-testid="workflow-build-ended"
      data-phase={phase}
      head={
        <CommandCardHead
          icon={WorkflowIcon}
          state="over"
          title={title}
          line={steps ? t("wfCard.draftWith", { detail: stepsLabel(steps) }) : t("wfCard.draft")}
          notice={<WorkflowStatusNotice status={phase} />}
        />
      }
      row={
        <CommandCardActions
          testId="workflow-card-footer"
          note={t(`wfCard.${phase}${kept ? "Kept" : "Nothing"}`)}
          icons={<CommandCardIconButton icon={PanelRight} label={t("wfCard.details")} title={t("wfCard.details")} onClick={onDetails} />}
        >
          {onOpen ? (
            <CommandCardButton variant="secondary" onClick={onOpen}>
              {t("wfCard.openDraft")}
            </CommandCardButton>
          ) : null}
        </CommandCardActions>
      }
    />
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
  // A saved workflow opens as itself (its view); a draft opens in the builder with the
  // "Draft from chat" banner. It is the owner's: in a share there is nothing to open.
  const open = useMemo(() => {
    if (!builds || !workflowId) return undefined;
    return () => navigate(server === "saved" ? workflowPath(workflowId) : workflowFromChatPath(workflowId));
  }, [builds, navigate, server, workflowId]);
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

  const showDetails = () => setDetailsOpen(true);
  const draft = block.draft;
  let name: string;
  let body;
  if (draft && turn?.supersededBy === "updated" && !ended) {
    // A follow-up below changed this draft: its tile there is the current one.
    name = "superseded";
    body = (
      <p
        className="flex items-center gap-2 text-[13px] text-muted-foreground"
        data-testid="workflow-draft-superseded"
      >
        <WorkflowIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t("wfCard.earlierVersion", { name: draft.name })}
      </p>
    );
  } else if (draft && (tileState === "discarded" || tileState === "gone")) {
    name = "gone";
    body = (
      <p className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="workflow-draft-gone">
        <WorkflowIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t(`wfCard.${tileState}`, { name: draft.name })}
      </p>
    );
  } else if (draft) {
    name = "card";
    body = (
      <WorkflowCard
        graph={block.graph}
        building={false}
        troubled={troubledSteps(draft)}
        sceneTestId="workflow-draft-graph"
        onOpen={open}
        aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
        data-testid="workflow-draft-tile"
        data-state={tileState}
        head={<WorkflowDraftHead draft={draft} state={tileState} changes={changes} />}
        row={
          <WorkflowDraftActions
            draft={draft}
            state={tileState}
            changes={changes}
            onOpen={open}
            onDiscard={discard}
            onDetails={showDetails}
          />
        }
      />
    );
  } else if (phase === "building" || phase === "waiting") {
    const waiting = phase === "waiting";
    name = "card";
    body = (
      <WorkflowCard
        graph={block.graph}
        building
        sceneTestId="workflow-build-graph"
        aria-label={t(waiting ? "wfCard.ariaWaiting" : updating ? "wfCard.ariaUpdating" : "wfCard.ariaBuilding", { title })}
        aria-busy={!waiting}
        data-testid="workflow-build-card"
        data-stage={block.stage}
        data-waiting={waiting || undefined}
        head={
          <BuildHead block={block} title={title} updating={updating} waiting={waiting} onStop={builds?.onStop ?? null} />
        }
        row={<BuildWork block={block} waiting={waiting} onDetails={showDetails} />}
      />
    );
  } else if (phase === "stopped" || phase === "failed") {
    name = "ended";
    body = (
      <EndedCard
        phase={phase}
        block={block}
        title={title}
        kept={Boolean(workflowId)}
        onOpen={open}
        onDetails={showDetails}
      />
    );
  } else {
    // It replied in chat and built nothing (it listed the user's workflows, asked, or
    // just answered): the answer says it all, so the card draws nothing — no "no
    // workflow built" note under a reply that never meant to build one.
    return null;
  }

  return (
    <>
      <CommandCardSwap name={name}>{body}</CommandCardSwap>
      <WorkflowBuildDetails
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        compact={compact}
        block={block}
        title={title}
        running={phase === "building" || phase === "waiting"}
        workflow={existing ? current : null}
      />
    </>
  );
}
