/**
 * The Workflow builder's turns in a conversation (plan 50 R10, §3.8.1) — the
 * pure rules, no React.
 *
 * `/workflow` runs ONE turn on the builder agent; its answer carries a build
 * card (`WorkflowBuildBlock`, folded from `WORKFLOW_BUILD` / `WORKFLOW_DRAFT`).
 * While that answer is the last message of the branch on screen the chat is
 * in **builder mode**: a message without a command goes to the builder, under
 * its answer, and patches the same draft (a follow-up). This file finds the
 * answer that mode follows up, and for each builder answer whether a later
 * follow-up is changing (`updating`) or has changed (`updated`) its draft.
 */
import { createTimeline, reduceTimelineEvents } from "@/features/inference/timeline";
import {
  WORKFLOW_BUILD_EVENT_TYPE,
  WORKFLOW_DRAFT_EVENT_TYPE,
} from "@/features/inference/agui";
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

const isBuilderAnswer = (message: MessageOut | undefined, build: Build): boolean =>
  Boolean(message) && message!.sender !== "user" && build !== null;

/**
 * Whether `answer` (an AI message at `index`) follows up the builder answer
 * two rows above it: the user turn between them has no `/workflow` command,
 * and the answer ran on the same agent (the builder), or — still live with
 * no agent known — it builds the same workflow.
 */
function followsUp(
  messages: MessageOut[],
  builds: Build[],
  index: number,
): boolean {
  const answer = messages[index];
  const user = messages[index - 1];
  const previous = messages[index - 2];
  if (!answer || answer.sender === "user" || !user || user.sender !== "user") return false;
  if (user.command?.name === WORKFLOW_COMMAND) return false;
  if (!isBuilderAnswer(previous, builds[index - 2] ?? null)) return false;
  if (answer.agentId && previous!.agentId) return answer.agentId === previous!.agentId;
  const mine = builds[index]?.workflowId;
  const theirs = builds[index - 2]?.workflowId;
  return Boolean(mine && theirs && mine === theirs);
}

/**
 * Every builder answer's turn state on the branch on screen, by message id.
 * `liveMessageId` is the answer streaming now (its follow-up target shows
 * "Updating…" until it ends).
 */
export function workflowBuildTurns(
  messages: MessageOut[],
  builds: Build[],
  liveMessageId: string | null,
): Map<string, WorkflowBuildTurn> {
  const turns = new Map<string, WorkflowBuildTurn>();
  messages.forEach((message, index) => {
    const build = builds[index] ?? null;
    const followUp = followsUp(messages, builds, index);
    if (!build && !followUp) return;
    const previous = followUp ? builds[index - 2] : null;
    const nextIndex = index + 2;
    const supersededBy =
      build && followsUp(messages, builds, nextIndex)
        ? messages[nextIndex]!.id === liveMessageId
          ? "updating"
          : "updated"
        : null;
    turns.set(message.id, {
      followUp,
      previousDraftName: previous?.draft?.name ?? null,
      supersededBy,
    });
  });
  return turns;
}

/**
 * The builder answer that builder mode follows up: the branch's last message,
 * a stored (not optimistic, not streaming) answer with a build card and a
 * known agent. Null otherwise — and when the user left builder mode for it.
 */
export function workflowFollowUpTarget(
  messages: MessageOut[],
  builds: Build[],
  opts: { busy: boolean; leftFor: string | null },
): WorkflowFollowUpTarget | null {
  if (opts.busy || !messages.length) return null;
  const index = messages.length - 1;
  const last = messages[index]!;
  const build = builds[index] ?? null;
  if (!isBuilderAnswer(last, build) || !last.agentId) return null;
  if (last.id.startsWith("temp-") || last.id === opts.leftFor) return null;
  return {
    messageId: last.id,
    agentId: last.agentId,
    agentName: last.agentName?.trim() || "Workflow builder",
    draftName: build!.draft?.name ?? null,
  };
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
