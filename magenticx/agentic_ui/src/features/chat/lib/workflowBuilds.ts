/**
 * The Workflow builder's turns in a conversation (plan 50 R10, §3.8.1) — its
 * cards and its words over the shared agent-command rules
 * (`agentCommandTurns.ts`), no React.
 *
 * `/workflow` runs ONE turn on the builder agent; its answer carries a build
 * card (`WorkflowBuildBlock`, folded from `WORKFLOW_BUILD` / `WORKFLOW_DRAFT`).
 * While that answer is the last message of the branch on screen the chat is
 * in **builder mode**: a message without a command goes to the builder, under
 * its answer, and patches the same draft (a follow-up). This file finds the
 * answer that mode follows up, and for each builder answer whether a later
 * follow-up is changing (`updating`) or has changed (`updated`) its draft.
 *
 * A `/workflow` typed again further down changes the same draft too (the
 * bridge targets the builder's newest draft on the branch): any later build
 * card naming the same workflow supersedes an earlier tile, follow-up or not.
 */
import { i18n } from "@/shared/lib/i18n";
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import {
  WORKFLOW_BUILD_EVENT_TYPE,
  WORKFLOW_DRAFT_EVENT_TYPE,
} from "@/features/inference/agui";
import {
  agentCommandFollowUpTarget,
  agentCommandTurns,
  type AgentCommandSpec,
  type AgentCommandTarget,
  type AgentCommandTurn,
} from "@/features/chat/lib/agentCommandTurns";
import type { MessageOut, RunTimeline, WorkflowBuildBlock, WorkflowDraftTileState } from "@/shared/lib/types";

/** The `/workflow` command's name (the catalogue's built-in, plan 50 R10). */
export const WORKFLOW_COMMAND = "workflow";

const CARD_EVENTS = new Set<string>([WORKFLOW_BUILD_EVENT_TYPE, WORKFLOW_DRAFT_EVENT_TYPE]);

const isCardEvent = (event: Record<string, unknown> | null | undefined): boolean =>
  Boolean(event) && event!.type === "CUSTOM" && CARD_EVENTS.has(String(event!.name));

/** The last build card of a timeline, or null. */
export function lastBuildBlock(timeline: Pick<RunTimeline, "blocks"> | null | undefined): WorkflowBuildBlock | null {
  const blocks = timeline?.blocks ?? [];
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]!;
    if (block.kind === "workflow_build") return block;
  }
  return null;
}

/**
 * The build card of an answer: from the live timeline while it streams,
 * else folded from its stored events — only the two card events, so reading
 * every answer of a long conversation stays cheap.
 */
export function messageBuild(message: MessageOut, liveTimeline?: RunTimeline | null): WorkflowBuildBlock | null {
  if (liveTimeline) {
    const live = lastBuildBlock(liveTimeline);
    if (live) return live;
  }
  const events = (message.rawEvents ?? []).filter(isCardEvent);
  if (!events.length) return null;
  return lastBuildBlock(reduceTimelineEvents(createTimeline(), events));
}

/** The Workflow builder's turn rules: the shared agent-command rules read through its cards. */
export const WORKFLOW_COMMAND_SPEC: AgentCommandSpec<WorkflowBuildBlock> = {
  command: WORKFLOW_COMMAND,
  // The workflow a build card names, once it has one.
  resultOf: (build) => build.draft?.workflowId ?? build.workflowId,
  titleOf: (build) => build.draft?.name ?? null,
  fallbackName: () => i18n.t("chat:workflowBuilder.name"),
};

/** What builder mode follows up: the builder's answer and its draft. */
export type WorkflowFollowUpTarget = {
  messageId: string;
  /** The builder agent's id, sent as the follow-up's `agentId`. */
  agentId: string;
  agentName: string;
  /** The draft's name, once the build has made one. */
  draftName: string | null;
};

/** Per builder answer: what a later follow-up is doing to its draft. */
export type WorkflowBuildTurn = {
  /** This answer is itself a follow-up (it updates an earlier draft). */
  followUp: boolean;
  /** The draft name of the build this answer follows up, for its card's title. */
  previousDraftName: string | null;
  /** A later follow-up is changing this answer's draft (`updating`) or has (`updated`). */
  supersededBy: "updating" | "updated" | null;
};

type Build = WorkflowBuildBlock | null;

/** A shared turn in the builder's words (its draft name). */
export const workflowTurnOf = (turn: AgentCommandTurn): WorkflowBuildTurn => ({
  followUp: turn.followUp,
  previousDraftName: turn.previousTitle,
  supersededBy: turn.supersededBy,
});

/** A shared follow-up target in the builder's words (its draft name). */
export const workflowTargetOf = (target: AgentCommandTarget): WorkflowFollowUpTarget => ({
  messageId: target.messageId,
  agentId: target.agentId,
  agentName: target.agentName,
  draftName: target.title,
});

/**
 * Every builder answer's turn state on the branch on screen, by message id
 * (`agentCommandTurns` with the builder's spec).
 */
export function workflowBuildTurns(
  messages: MessageOut[],
  builds: Build[],
  liveMessageId: string | null,
): Map<string, WorkflowBuildTurn> {
  const turns = agentCommandTurns(messages, builds, liveMessageId, WORKFLOW_COMMAND_SPEC);
  return new Map([...turns].map(([id, turn]) => [id, workflowTurnOf(turn)]));
}

/**
 * The builder turn that builder mode follows up — null when there is none,
 * and when the user left builder mode for it (`agentCommandFollowUpTarget`).
 */
export function workflowFollowUpTarget(
  messages: MessageOut[],
  builds: Build[],
  opts: { busy: boolean; leftFor: string | null },
): WorkflowFollowUpTarget | null {
  const target = agentCommandFollowUpTarget(messages, builds, opts, WORKFLOW_COMMAND_SPEC);
  return target ? workflowTargetOf(target) : null;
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
