/**
 * One workflow build in the chat (plan 50 R10): not a stream of turns but ONE
 * card (`WorkflowCard`), from its first step to the workflow that runs. While
 * the build goes: the steps landing on the board, the one being tried lit, the
 * title and the time, what it does, Details and Stop, and the three stages
 * (Choose, Add, Check). Then the whole board waits for the user's approval, asked
 * by the usual approval card below: nothing is approved here. What came of it:
 * **on**, with when it runs next, or saved and not on yet, with what only the user
 * can enter (pressing the card opens the workflow); stopped or failed, the steps
 * switched off; not approved, or ended before the user was asked, in one row that
 * says nothing was saved. Nothing on the card saves or publishes: the approval was
 * all of it. While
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
import { useMemo, useState, type ComponentPropsWithoutRef } from "react";
import { Check, Hand, PanelRight, Workflow as WorkflowIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

import type { WorkflowBuildBlock, WorkflowBuildDraft, WorkflowDraftTileState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { discardAgentWorkflow, discardWorkflowChanges, publishWorkflow } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { toastError } from "@/shared/lib/toast";
import { useToast } from "@/shared/hooks/use-toast";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { workflowFromChatPath, workflowPath } from "@/features/workflows/lib/routes";
import { usePacedTests } from "@/features/chat/hooks/usePacedTests";
import { useWorkflowDraftSaved } from "@/features/chat/hooks/useWorkflowDraftSaved";
import { useWorkflowBuilds } from "@/features/chat/lib/workflowBuildContext";
import { draftEndedState, markDraftEnded } from "@/features/chat/lib/workflowBuilds";
import {
  approvedStanding,
  buildCardPhase,
  cardProgress,
  cardStatusLabel,
  stageLabel,
  standingDraft,
  stepInTest,
  stepsLabel,
  troubledSteps,
  type BuildRunStatus,
} from "@/features/chat/lib/workflowBuildView";
import { draftStanding, type WorkflowTileChanges } from "@/features/chat/lib/workflowDraftStanding";
import { CommandCardCue } from "./command_card/CommandCard";
import {
  CommandCardClock,
  CommandCardEnded,
  CommandCardIconButton,
  CommandCardNotice,
  CommandCardStop,
  CommandCardSwap,
} from "./command_card/CommandCardParts";
import { WorkflowBuildDetails } from "./WorkflowBuildDetails";
import { WorkflowAssumptions, WorkflowCard, WorkflowDetailsButton, WorkflowStatusNotice } from "./WorkflowCard";
import { WorkflowDraftActions, WorkflowDraftFoot } from "./WorkflowDraftTile";

/** What is missing is said in this many sentences; the rest are counted, and the workflow's page has them all. */
const NEEDS_SHOWN = 3;

/** The build in three words, and the stages of the log each stands for (past the last: all three are done). */
const STAGES = ["choose", "add", "check"] as const;
const STAGE_AT: Record<WorkflowBuildBlock["stage"], number> = {
  asking: 0,
  planning: 0,
  building: 1,
  checking: 2,
  approving: 3,
  done: 3,
  failed: 2,
};

/** How far the build is: its stage of the three, and how many steps there are. */
function BuildStages({ block }: { block: WorkflowBuildBlock }) {
  const { t } = useTranslation("chat");
  const at = STAGE_AT[block.stage];
  const steps = block.graph?.nodes.length ?? 0;
  return (
    <>
      <span
        className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden"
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
      {/* The stages need a phone's whole row; the board shows how many steps there are. Its room is kept from the start. */}
      <span className="hidden min-w-14 text-right tabular-nums [@container(min-width:25rem)]:block" data-testid="command-card-count">
        {steps ? stepsLabel(steps) : null}
      </span>
    </>
  );
}

/** A draft from before the one approval, on the card. */
function DraftCard({
  draft,
  state,
  changes,
  onOpen,
  onDiscard,
  onDetails,
  ...rest
}: Pick<ComponentPropsWithoutRef<typeof WorkflowCard>, "graph" | "tests"> & {
  draft: WorkflowBuildDraft;
  state: WorkflowDraftTileState;
  changes?: WorkflowTileChanges;
  onOpen?: () => void;
  onDiscard?: () => Promise<void>;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const shown = { draft, state, changes };
  const { existing, updating, saved, settled } = draftStanding(shown);
  const errors = draft.issues.filter((issue) => issue.severity === "error").length;
  const open = errors > 0 ? "issues" : "ready";
  const done = changes?.outcome === "reverted" ? "reverted" : "published";
  const status = updating ? "updating" : saved ? "saved" : settled ? done : open;
  const kind = t(state === "saved" || existing ? "wfCard.workflow" : "wfCard.draft");
  return (
    <WorkflowCard
      {...rest}
      board="on"
      troubled={troubledSteps(draft)}
      sceneTestId="workflow-draft-graph"
      aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
      data-testid="workflow-draft-tile"
      data-state={state}
      press={onOpen ? { label: t("workCard.openAria", { name: draft.name }), onPress: onOpen, testId: "workflow-open" } : null}
      head={{
        state: "over",
        title: draft.name,
        // Once it is settled the card's strip says what it is.
        line: saved || settled ? undefined : `· ${t("wfCard.caption", { kind, steps: stepsLabel(draft.steps) })}`,
        notice: (
          <WorkflowStatusNotice
            status={status}
            errors={errors}
            testId={status === "issues" ? "workflow-draft-issues" : "workflow-draft-status"}
          />
        ),
      }}
      actions={<WorkflowDraftActions {...shown} onOpen={onOpen} onDiscard={onDiscard} onDetails={onDetails} />}
      foot={<WorkflowDraftFoot {...shown} own={onOpen !== undefined} onDetails={onDetails} />}
    />
  );
}

export function WorkflowBuildCard({
  block,
  run,
}: {
  block: WorkflowBuildBlock;
  run: BuildRunStatus;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const navigate = useNavigate();
  const compact = useIsMobile();
  const { toast } = useToast();
  const builds = useWorkflowBuilds();
  const turn = builds?.turnOf(block.buildId) ?? null;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const draft = standingDraft(block);
  const workflowId = block.draft?.workflowId ?? block.workflowId;
  const [ended, setEnded] = useState<WorkflowDraftTileState | null>(() => draftEndedState(workflowId));
  const phase = buildCardPhase(block, run);
  const tests = usePacedTests(block.tests, phase === "building");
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
  const tried = { tests, graph: block.graph };
  const caption = steps ? t("wfCard.caption", { kind: t("wfCard.workflow"), steps: stepsLabel(steps) }) : t("wfCard.workflow");
  const nothingChanged = (existing: boolean) => t(existing ? "workCard.staysAsWas" : "workCard.nothingSaved");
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
    const needs = on ? [] : (draft.needs ?? []);
    const more = needs.length - NEEDS_SHOWN;
    body = (
      <WorkflowCard
        {...tried}
        board={on ? "on" : "whole"}
        sceneTestId="workflow-build-graph"
        aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
        data-testid="workflow-approved-card"
        data-state={standing.status}
        press={open ? { label: t("workCard.openAria", { name: draft.name }), onPress: open, testId: "workflow-open" } : null}
        head={{
          state: "over",
          title: draft.name,
          line: `· ${stepsLabel(steps)}`,
          notice: <WorkflowStatusNotice status={standing.status} testId="workflow-outcome-status" />,
        }}
        actions={
          <>
            <WorkflowDetailsButton alone={!open} onDetails={showDetails} />
            {open ? <CommandCardCue look="plain">{t("common:actions.open")}</CommandCardCue> : null}
          </>
        }
        foot={
          <>
            <span className="min-w-44 flex-1">
              {needs.length
                ? needs.slice(0, NEEDS_SHOWN).map((need) => (
                    <span key={need} className="block text-foreground [overflow-wrap:anywhere]" data-testid="workflow-need">
                      {need}
                    </span>
                  ))
                : (standing.runs ?? caption)}
              {more > 0 ? <span className="block">{t("workCard.moreNeeds", { count: more })}</span> : null}
            </span>
            <WorkflowAssumptions count={draft.assumptions.length} onDetails={showDetails} />
          </>
        }
      />
    );
  } else if (draft && (phase === "declined" || phase === "unfinished")) {
    name = "unsaved";
    body = (
      <CommandCardEnded
        aria-label={t("wfCard.tileAria", { kind: t("wfCard.workflow"), name: draft.name })}
        data-testid="workflow-unsaved-card"
        data-phase={phase}
        icon={WorkflowIcon}
        title={draft.name}
        line={`${t(`workCard.${phase}`)} ${nothingChanged(draft.existing === true)}`}
        lineTestId="workflow-outcome-status"
        // One that was never asked about can still be looked into.
        action={
          phase === "unfinished" ? (
            <CommandCardIconButton icon={PanelRight} label={t("wfCard.details")} title={t("wfCard.details")} onClick={showDetails} />
          ) : null
        }
      />
    );
  } else if (draft && phase === "tile") {
    body = (
      <DraftCard
        {...tried}
        draft={draft}
        state={tileState}
        changes={changes}
        onOpen={open}
        onDiscard={discard}
        onDetails={showDetails}
      />
    );
  } else if (phase === "building" || phase === "waiting" || phase === "approving") {
    const waiting = phase === "waiting";
    const approving = phase === "approving";
    const paused = waiting || approving;
    const step = stepInTest(tried);
    const live = step ? t("workCard.testing", { step }) : (block.log[block.log.length - 1]?.text ?? stageLabel(block.stage));
    // What waits for an answer is answered below, not stopped here.
    const stop = approving ? null : (builds?.onStop ?? null);
    body = (
      <WorkflowCard
        {...tried}
        board={approving ? "whole" : "building"}
        adding={block.stage === "building"}
        sceneTestId="workflow-build-graph"
        aria-label={t(paused ? "wfCard.ariaWaiting" : updating ? "wfCard.ariaUpdating" : "wfCard.ariaBuilding", { title })}
        aria-busy={!paused}
        data-testid="workflow-build-card"
        data-stage={block.stage}
        data-waiting={paused || undefined}
        head={{
          state: paused ? "wait" : "work",
          title,
          time: paused ? null : <CommandCardClock startedAt={block.log[0]?.ts ?? null} />,
          line: paused ? undefined : live,
          lineTestId: "workflow-build-line",
          notice: paused ? (
            <CommandCardNotice icon={Hand} tone="warning" data-testid="workflow-build-line" className="min-w-0 shrink">
              {approving ? t(block.existing ? "workCard.approvingChange" : "workCard.approving") : cardStatusLabel("waiting")}
            </CommandCardNotice>
          ) : updating ? (
            <WorkflowStatusNotice status="updating" testId="workflow-build-status" />
          ) : null,
        }}
        actions={
          <>
            <WorkflowDetailsButton alone={!stop} onDetails={showDetails} />
            {stop ? <CommandCardStop look="plain" label={t("wfCard.stopBuilding")} onStop={stop} /> : null}
          </>
        }
        foot={
          approving ? (
            <span className="flex-1">{t(block.existing ? "workCard.noteApproveChange" : "workCard.noteApprove")}</span>
          ) : (
            <BuildStages block={block} />
          )
        }
      />
    );
  } else if (phase === "stopped" || phase === "failed") {
    body = (
      <WorkflowCard
        {...tried}
        board="whole"
        off
        sceneTestId="workflow-build-graph"
        aria-label={t("wfCard.endedAria", { title, phase: cardStatusLabel(phase) })}
        data-testid="workflow-build-ended"
        data-phase={phase}
        head={{
          state: "over",
          title,
          line: `· ${caption}`,
          notice: <WorkflowStatusNotice status={phase} testId="workflow-outcome-status" />,
        }}
        actions={<WorkflowDetailsButton alone onDetails={showDetails} />}
        foot={<span className="flex-1">{nothingChanged(block.existing === true)}</span>}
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
