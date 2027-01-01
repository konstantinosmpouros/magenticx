/**
 * The workflows built in a conversation (plan 50 R10), no React.
 *
 * An answer may build several workflows: each build is a card of its own
 * (`WorkflowBuildBlock`, folded from `WORKFLOW_BUILD` / `WORKFLOW_DRAFT`). A
 * later build of the same workflow, further down the branch or in the same
 * answer, continues its draft: only the newest card of a workflow is the
 * current one. What counts is the workflow a card names, never which agent
 * answered or which message it is in, so the answers of the Workflow builder
 * that used to do this read the same.
 */
import {
  WORKFLOW_BUILD_EVENT_TYPE,
  WORKFLOW_DRAFT_EVENT_TYPE,
} from "@/features/inference/agui";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import type { MessageOut, RunTimeline, WorkflowBuildBlock, WorkflowDraftTileState } from "@/shared/lib/types";

const CARD_EVENTS = new Set<string>([WORKFLOW_BUILD_EVENT_TYPE, WORKFLOW_DRAFT_EVENT_TYPE]);

const isCardEvent = (event: Record<string, unknown> | null | undefined): boolean =>
  Boolean(event) && event!.type === "CUSTOM" && CARD_EVENTS.has(String(event!.name));

const buildsOf = (timeline: RunTimeline): WorkflowBuildBlock[] =>
  timeline.blocks.filter((block): block is WorkflowBuildBlock => block.kind === "workflow_build");

// A stored answer's builds, folded once per message object: a long
// conversation's answers are not read again on every streamed token.
const storedBuilds = new WeakMap<MessageOut, WorkflowBuildBlock[]>();

/**
 * The builds of an answer, oldest first: from the live timeline while it
 * streams, else folded from its stored events (the two card events only).
 */
export function messageBuilds(message: MessageOut, liveTimeline?: RunTimeline | null): WorkflowBuildBlock[] {
  const live = liveTimeline ? buildsOf(liveTimeline) : [];
  if (live.length) return live;
  let builds = storedBuilds.get(message);
  if (!builds) {
    const events = (message.rawEvents ?? []).filter(isCardEvent);
    builds = events.length ? buildsOf(reduceTimelineEvents(createTimeline(), events)) : [];
    storedBuilds.set(message, builds);
  }
  return builds;
}

/** Per build: what came before and after it on the same workflow. */
export type WorkflowBuildTurn = {
  /** It changes a workflow that an earlier card on the branch already shows. */
  followUp: boolean;
  /** That workflow's name on the newest earlier card, for its card's title. */
  previousDraftName: string | null;
  /** A later build is changing this card's draft (`updating`) or has (`updated`). */
  supersededBy: "updating" | "updated" | null;
};

/** The builds of one answer on the branch; `live` while it streams. */
export type AnswerBuilds = { live: boolean; builds: WorkflowBuildBlock[] };

const workflowOf = (build: WorkflowBuildBlock): string | undefined => build.draft?.workflowId ?? build.workflowId;

/**
 * What a later build means for the workflow's earlier card. It takes its place
 * once the user approved it (or, in an old answer, by its draft). Until then the
 * earlier card stays: refused, unfinished or stopped, nothing changed.
 */
function standingOf(build: WorkflowBuildBlock, live: boolean): WorkflowBuildTurn["supersededBy"] {
  const draft = build.draft;
  if (draft && (!draft.approval || draft.approval === "approved")) return "updated";
  if (draft?.approval === "waiting") return "updating";
  return live && build.stage !== "done" && build.stage !== "failed" ? "updating" : null;
}

/** Every build of the branch by `buildId`. Only a build that became the workflow takes an earlier card's place. */
export function workflowBuildTurns(answers: readonly AnswerBuilds[]): Map<string, WorkflowBuildTurn> {
  const turns = new Map<string, WorkflowBuildTurn>();
  const newest = new Map<string, WorkflowBuildBlock>();
  for (const { live, builds } of answers) {
    for (const build of builds) {
      const workflowId = workflowOf(build);
      const previous = workflowId ? newest.get(workflowId) : undefined;
      turns.set(build.buildId, {
        followUp: Boolean(previous),
        previousDraftName: previous?.draft?.name ?? null,
        supersededBy: null,
      });
      if (!workflowId || (build.stage === "done" && !build.draft)) continue;
      const standing = previous ? standingOf(build, live) : null;
      if (previous) turns.get(previous.buildId)!.supersededBy = standing;
      if (!previous || standing === "updated") newest.set(workflowId, build);
    }
  }
  return turns;
}

// Drafts discarded (or found gone) in this tab: a tile mounted again later
// (scrolling, a branch switch) still knows, without asking the server.
const endedDrafts = new Map<string, Extract<WorkflowDraftTileState, "discarded" | "gone">>();

export function markDraftEnded(workflowId: string, state: "discarded" | "gone"): void {
  endedDrafts.set(workflowId, state);
}

/** `discarded` / `gone` when this tab saw the draft end, else null. */
export function draftEndedState(workflowId: string | undefined): "discarded" | "gone" | null {
  return (workflowId && endedDrafts.get(workflowId)) || null;
}
