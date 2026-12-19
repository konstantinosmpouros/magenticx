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

const isAnswer = (message: MessageOut | undefined): boolean => Boolean(message) && message!.sender !== "user";

/**
 * Per message: whether it is a **builder turn** — an answer with a build
 * card, or an answer that follows one up (or follows up such a turn) without
 * changing the draft: a follow-up that only read the draft or chatted has no
 * card (the agents service writes card events only once a follow-up changes
 * the draft), yet the chat stays in builder mode after it.
 */
function builderTurns(messages: MessageOut[], builds: Build[]): boolean[] {
  const turns: boolean[] = [];
  messages.forEach((message, index) => {
    turns[index] = isAnswer(message) && (builds[index] != null || followsUp(messages, builds, turns, index));
  });
  return turns;
}

/**
 * Whether `answer` (an AI message at `index`) follows up the builder turn
 * two rows above it: the user turn between them has no `/workflow` command,
 * and the answer ran on the same agent (the builder), or — still live with
 * no agent known — it builds the same workflow.
 */
function followsUp(messages: MessageOut[], builds: Build[], turns: boolean[], index: number): boolean {
  const answer = messages[index];
  const user = messages[index - 1];
  const previous = messages[index - 2];
  if (!answer || answer.sender === "user" || !user || user.sender !== "user") return false;
  if (user.command?.name === WORKFLOW_COMMAND) return false;
  if (!previous || !turns[index - 2]) return false;
  if (answer.agentId && previous.agentId) return answer.agentId === previous.agentId;
  const mine = builds[index]?.workflowId;
  const theirs = chainBuild(builds, turns, index - 2)?.workflowId;
  return Boolean(mine && theirs && mine === theirs);
}

/** The workflow a build card names, once it has one. */
const workflowOf = (build: Build): string | undefined => build?.draft?.workflowId ?? build?.workflowId;

/**
 * The first answer after `index` whose build card changed the same workflow
 * (a `/workflow` typed again continues the branch's newest draft), or -1.
 */
function laterBuildOfSameWorkflow(builds: Build[], index: number): number {
  const id = workflowOf(builds[index] ?? null);
  if (!id) return -1;
  for (let next = index + 1; next < builds.length; next += 1) {
    if (workflowOf(builds[next] ?? null) === id) return next;
  }
  return -1;
}

/** The newest build card at or before builder turn `index`, back along its follow-ups. */
function chainBuild(builds: Build[], turns: boolean[], index: number): Build {
  for (let i = index; i >= 0 && turns[i]; i -= 2) {
    if (builds[i]) return builds[i]!;
  }
  return null;
}

/**
 * Every builder answer's turn state on the branch on screen, by message id.
 * `liveMessageId` is the answer streaming now: the card it follows up shows
 * "Updating…" only once that answer has changed the draft (has a card of its
 * own); a follow-up that only reads or chats leaves the earlier card as it was.
 */
export function workflowBuildTurns(
  messages: MessageOut[],
  builds: Build[],
  liveMessageId: string | null,
): Map<string, WorkflowBuildTurn> {
  const turns = builderTurns(messages, builds);
  const result = new Map<string, WorkflowBuildTurn>();
  messages.forEach((message, index) => {
    if (!turns[index]) return;
    const build = builds[index] ?? null;
    const followUp = followsUp(messages, builds, turns, index);
    const previous = followUp ? chainBuild(builds, turns, index - 2) : null;
    let supersededBy: WorkflowBuildTurn["supersededBy"] = null;
    if (build) {
      for (let next = index + 2; next < messages.length && followsUp(messages, builds, turns, next); next += 2) {
        if (!builds[next]) continue;
        supersededBy = messages[next]!.id === liveMessageId ? "updating" : "updated";
        break;
      }
      if (!supersededBy) {
        const later = laterBuildOfSameWorkflow(builds, index);
        if (later >= 0) supersededBy = messages[later]!.id === liveMessageId ? "updating" : "updated";
      }
    }
    result.set(message.id, {
      followUp,
      previousDraftName: previous?.draft?.name ?? null,
      supersededBy,
    });
  });
  return result;
}

const targetOf = (message: MessageOut, build: Build): WorkflowFollowUpTarget => ({
  messageId: message.id,
  agentId: message.agentId!,
  agentName: message.agentName?.trim() || i18n.t("chat:workflowBuilder.name"),
  draftName: build?.draft?.name ?? null,
});

/**
 * The builder turn that builder mode follows up — null when there is none,
 * and when the user left builder mode for it.
 *
 * - At rest: the branch's last message, a stored (not optimistic) builder
 *   turn with a known agent.
 * - While a run goes (`busy`): the mode holds through the run. A follow-up
 *   running keeps the turn it follows up (the user message without a command
 *   right after a builder turn); a `/workflow` build running counts once its
 *   answer's agent is known.
 */
export function workflowFollowUpTarget(
  messages: MessageOut[],
  builds: Build[],
  opts: { busy: boolean; leftFor: string | null },
): WorkflowFollowUpTarget | null {
  if (!messages.length) return null;
  const turns = builderTurns(messages, builds);
  if (opts.busy) {
    let u = messages.length - 1;
    if (messages[u]!.sender !== "user") u -= 1;
    const user = messages[u];
    if (!user || user.sender !== "user") return null;
    if (user.command?.name === WORKFLOW_COMMAND) {
      const live = messages[u + 1];
      if (!live || !live.agentId || live.id === opts.leftFor) return null;
      return targetOf(live, builds[u + 1] ?? null);
    }
    const previous = messages[u - 1];
    if (!previous || !turns[u - 1] || !previous.agentId || previous.id === opts.leftFor) return null;
    return targetOf(previous, chainBuild(builds, turns, u - 1));
  }
  const index = messages.length - 1;
  const last = messages[index]!;
  if (!turns[index] || !last.agentId) return null;
  if (last.id.startsWith("temp-") || last.id === opts.leftFor) return null;
  return targetOf(last, chainBuild(builds, turns, index));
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
