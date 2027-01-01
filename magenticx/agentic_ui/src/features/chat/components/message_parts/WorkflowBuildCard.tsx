/**
 * One workflow build in the chat (plan 50 R10): not a stream of turns but ONE
 * card (`WorkflowCard`), from its first step to the workflow that runs. While
 * the build goes: the steps landing on the board, the one being tried lit, the
 * title and the time, what it does, Stop, and the three stages (Choose, Add,
 * Check), which open the last lines of its log and "Open details". Then the
 * whole board waits for the user's approval, asked by the usual approval card
 * below: nothing is pressed here. What came of it is `WorkflowOutcome`: on, saved
 * but missing something, not approved, or ended before it could be asked. While
 * the agent waits on its questions (answered in the chat's ask-user takeover) it
 * says so, calmly. An answer in words alone draws nothing. A card a later answer
 * replaced steps back to one line.
 *
 * An answer from before the one approval has a draft the user reviews, saves or
 * publishes themselves: `WorkflowDraftTile`, which a later follow-up turns to
 * "Updating…". A build that changed a workflow the user had already saved
 * (`existing`) reads that workflow (`useWorkflowDraftSaved`): its details show the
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
import { Check, Workflow as WorkflowIcon } from "lucide-react";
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
  approvedStanding,
  buildCardPhase,
  cardProgress,
  cardStatusLabel,
  recentLog,
  stageLabel,
  standingDraft,
  stepInTest,
  stepsLabel,
  troubledSteps,
  type BuildRunStatus,
} from "@/features/chat/lib/workflowBuildView";
import { CommandCardButton } from "./command_card/CommandCard";
import {
  CommandCardClock,
  CommandCardHead,
  CommandCardSteps,
  CommandCardStop,
  CommandCardSwap,
  CommandCardWork,
} from "./command_card/CommandCardParts";
import { WorkflowBuildDetails } from "./WorkflowBuildDetails";
import { WorkflowCard, WorkflowStatusNotice } from "./WorkflowCard";
import { ApprovedActions, EndedActions, OutcomeHead, UnsavedHead } from "./WorkflowOutcome";
import { WorkflowDraftActions, WorkflowDraftHead, type WorkflowTileChanges } from "./WorkflowDraftTile";

/** The build in three words, and the stages of the log each stands for (past the last: all three are done). */
const STAGES = ["choose", "add", "check"] as const;
const CHECK = 2;
const STAGE_AT: Record<WorkflowBuildBlock["stage"], number> = {
  asking: 0,
  planning: 0,
  building: 1,
  checking: CHECK,
  approving: 3,
  done: 3,
  failed: CHECK,
};

/** What is happening while it builds: the step it tries, the newest line of its log, or what it waits for. */
function BuildHead({
  block,
  title,
  updating,
  waiting,
  approving,
  onStop,
}: {
  block: WorkflowBuildBlock;
  title: string;
  updating: boolean;
  /** On its questions. */
  waiting: boolean;
  /** On the user's approval. */
  approving: boolean;
  onStop: (() => void) | null;
}) {
  const { t } = useTranslation("chat");
  const last = block.log[block.log.length - 1];
  const step = stepInTest(block);
  const paused = waiting || approving;
  return (
    <CommandCardHead
      icon={WorkflowIcon}
      state={paused ? "wait" : "work"}
      title={title}
      time={paused ? null : <CommandCardClock startedAt={block.log[0]?.ts ?? null} />}
      line={
        approving
          ? t(block.existing ? "workCard.approvingChange" : "workCard.approving")
          : waiting
            ? cardStatusLabel("waiting")
            : step
              ? t("workCard.testing", { step })
              : (last?.text ?? stageLabel(block.stage))
      }
      lineTestId="workflow-build-line"
      notice={updating && !paused ? <WorkflowStatusNotice status="updating" testId="workflow-build-status" /> : null}
      action={onStop ? <CommandCardStop label={t("wfCard.stopBuilding")} onStop={onStop} /> : null}
    />
  );
}

/** How far the build is: its stage of the three; it opens the last lines of the log and the details. */
function BuildWork({
  block,
  waiting,
  approving,
  onDetails,
}: {
  block: WorkflowBuildBlock;
  waiting: boolean;
  /** All is done and the user is asked below: there is nothing to press here. */
  approving: boolean;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  // Trying a step is part of the check, whatever was done just before it.
  const at = approving ? STAGE_AT.approving : stepInTest(block) ? CHECK : STAGE_AT[block.stage];
  const steps = block.graph?.nodes.length ?? 0;
  const note = waiting ? "wfCard.noteWaiting" : block.existing ? "workCard.noteApproveChange" : "workCard.noteApprove";
  return (
    <CommandCardWork
      label={t("workCard.showSteps")}
      // The stages need a phone's whole row; the board shows how many steps there are.
      // Its room is kept from the start, so the stages stay where they are.
      count={
        <span className="hidden min-w-14 text-right [@container(min-width:25rem)]:inline-block">
          {steps ? stepsLabel(steps) : null}
        </span>
      }
      steps={
        approving ? null : <>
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
        aria-valuetext={stageLabel(approving ? "approving" : block.stage)}
      >
        {STAGES.map((stage, index) => (
          <span key={stage} className={cn("flex min-w-0 items-center gap-2", index > 0 && "flex-1")}>
            {index ? (
              <span
                className={cn(
                  "h-[1.5px] min-w-2 flex-1 transition-colors duration-200",
                  index <= at ? "bg-foreground/60" : "bg-muted-foreground/30",
                )}
              />
            ) : null}
            <span
              className={cn(
                "flex items-center gap-1.5 transition-colors duration-200",
                index === at ? "shrink-0 font-medium text-foreground" : "min-w-0 text-muted-foreground",
              )}
            >
              {/* One box for every mark, and the word as wide as in its heavier weight: a stage changes, nothing moves. */}
              <span className="grid h-3.5 w-3.5 shrink-0 place-items-center">
                {index < at ? (
                  <Check className="h-3.5 w-3.5 text-primary" />
                ) : (
                  <span
                    className={cn(
                      "h-2 w-2 rounded-[2px]",
                      index === at ? "bg-primary" : "border-[1.5px] border-muted-foreground/60",
                    )}
                  />
                )}
              </span>
              <span
                data-text={t(`workCard.stage.${stage}`)}
                className="grid min-w-0 before:invisible before:truncate before:font-medium before:content-[attr(data-text)] before:[grid-area:1/1]"
              >
                <span className="truncate [grid-area:1/1]">{t(`workCard.stage.${stage}`)}</span>
              </span>
            </span>
          </span>
        ))}
      </span>
    </CommandCardWork>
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
  const draft = standingDraft(block);
  const workflowId = block.draft?.workflowId ?? block.workflowId;
  const [ended, setEnded] = useState<WorkflowDraftTileState | null>(() => draftEndedState(workflowId));
  const phase = buildCardPhase(block, run);
  // Saved, paused or gone since: the workflow itself says, once there is one.
  const {
    state: server,
    workflow: current,
    adopt,
    refresh,
  } = useWorkflowDraftSaved(builds?.userId ?? null, workflowId, (phase === "tile" || phase === "approved") && !ended);
  const [outcome, setOutcome] = useState<WorkflowTileChanges["outcome"]>(null);
  const [busy, setBusy] = useState<WorkflowTileChanges["busy"]>(null);
  const updating = Boolean(turn?.followUp);
  const title = block.draft?.name || turn?.previousDraftName || t("wfCard.newWorkflow");
  // A saved workflow opens as itself (its view); a draft opens in the builder with the
  // "Draft from chat" banner. It is the owner's: in a share there is nothing to open.
  const saved = phase === "approved" || server === "saved";
  const open = useMemo(() => {
    if (!builds || !workflowId) return undefined;
    return () => navigate(saved ? workflowPath(workflowId) : workflowFromChatPath(workflowId));
  }, [builds, navigate, saved, workflowId]);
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

  // Changes the user publishes themselves: only an answer from before the one approval has them.
  const existing = phase === "tile" && draft?.existing === true;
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
  const steps = draft?.steps ?? block.graph?.nodes.length ?? 0;
  const tried = { tests: block.tests, graph: block.graph };
  let name = "card";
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
        {t(phase === "approved" ? "workCard.deleted" : `wfCard.${tileState}`, { name: draft.name })}
      </p>
    );
  } else if (draft && phase === "approved") {
    const standing = approvedStanding(draft, block.graph, current, new Date());
    const on = standing.status !== "needs" && standing.status !== "needsChange";
    body = (
      <WorkflowCard
        {...tried}
        board={on ? "on" : "whole"}
        working={false}
        sceneTestId="workflow-build-graph"
        onOpen={open}
        aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
        data-testid="workflow-approved-card"
        data-state={standing.status}
        head={<OutcomeHead title={draft.name} steps={steps} status={standing.status} />}
        row={
          <ApprovedActions
            runs={standing.runs}
            needs={on ? [] : (draft.needs ?? [])}
            assumptions={draft.assumptions.length}
            onOpen={open}
            onDetails={showDetails}
          />
        }
      />
    );
  } else if (draft && (phase === "declined" || phase === "unfinished")) {
    body = (
      <WorkflowCard
        {...tried}
        board={null}
        working={false}
        sceneTestId="workflow-build-graph"
        aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
        data-testid="workflow-unsaved-card"
        data-phase={phase}
        head={
          <UnsavedHead
            title={draft.name}
            reason={phase}
            existing={draft.existing === true}
            onDetails={phase === "unfinished" ? showDetails : undefined}
          />
        }
        row={null}
      />
    );
  } else if (draft && phase === "tile") {
    body = (
      <WorkflowCard
        {...tried}
        board="on"
        working={false}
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
  } else if (phase === "building" || phase === "waiting" || phase === "approving") {
    const waiting = phase === "waiting";
    const approving = phase === "approving";
    body = (
      <WorkflowCard
        {...tried}
        board={approving ? "whole" : "building"}
        adding={block.stage === "building" && !stepInTest(block)}
        working
        sceneTestId="workflow-build-graph"
        aria-label={t(waiting || approving ? "wfCard.ariaWaiting" : updating ? "wfCard.ariaUpdating" : "wfCard.ariaBuilding", { title })}
        aria-busy={!waiting && !approving}
        data-testid="workflow-build-card"
        data-stage={block.stage}
        data-waiting={waiting || approving || undefined}
        head={
          <BuildHead
            block={block}
            title={title}
            updating={updating}
            waiting={waiting}
            approving={approving}
            // What waits for an answer is answered below, not stopped here.
            onStop={approving ? null : (builds?.onStop ?? null)}
          />
        }
        row={<BuildWork block={block} waiting={waiting} approving={approving} onDetails={showDetails} />}
      />
    );
  } else if (phase === "stopped" || phase === "failed") {
    body = (
      <WorkflowCard
        {...tried}
        board="whole"
        working={false}
        sceneTestId="workflow-build-graph"
        aria-label={t("wfCard.endedAria", { title, phase: cardStatusLabel(phase) })}
        data-testid="workflow-build-ended"
        data-phase={phase}
        head={<OutcomeHead title={title} steps={steps} status={phase} />}
        row={<EndedActions existing={block.existing === true} onDetails={showDetails} />}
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
        running={phase === "building" || phase === "waiting" || phase === "approving"}
        workflow={existing ? current : null}
      />
    </>
  );
}
