/**
 * An agent command's turns in a conversation (plan 50 §3.8.1, generalised by
 * plan 06 P0) — the pure rules, no React, shared by every agent-kind command
 * (`/workflow` → the Workflow builder, `/research` → Deep research).
 *
 * The command runs ONE turn on its hidden agent; that answer carries a card
 * (folded from the agent's card events). While that answer is the last message
 * of the branch on screen, the chat is in the command's **mode**: a message
 * without a command goes to the same agent, under its answer, and continues
 * the same result (a follow-up). This file finds the answer the mode follows
 * up, and for each of the agent's answers whether a later follow-up is
 * changing (`updating`) or has changed (`updated`) its result.
 *
 * The command typed again further down continues the same result too (the
 * bridge targets the agent's newest result on the branch): any later card
 * naming the same result supersedes an earlier one, follow-up or not.
 *
 * Every function takes an {@link AgentCommandSpec}: the command's name and how
 * to read a card's result id and title. The card type is the command's own.
 */
import type { MessageOut } from "@/shared/lib/types";

/** How one agent command's cards are read by the turn rules. */
export type AgentCommandSpec<Card> = {
  /** The command's name (`workflow`, `research`): a user turn carrying it starts a new turn, never a follow-up. */
  command: string;
  /** The result a card names (a workflow id, a report path), once it has one. */
  resultOf: (card: Card) => string | null | undefined;
  /** The result's title on the card (a draft name, a report title), once known. */
  titleOf: (card: Card) => string | null | undefined;
  /** The chip's name for an answer whose agent name is unknown. */
  fallbackName: () => string;
  /** The chip's name for every answer, when the command names its mode rather than its agent (Research, Deep research). */
  displayName?: () => string;
  /** Every command that runs the same agent (this one included): a user turn carrying any of them is a new turn. */
  siblingCommands?: readonly string[];
  /**
   * The answer to a user turn that ran the command is the agent's turn even
   * without a card (Deep research: the questions and the plan before the
   * research starts write none). Off for the Workflow builder, whose turns are
   * its cards.
   */
  turnWithoutCard?: boolean;
};

/** What a command's mode follows up: the agent's answer and its result. */
export type AgentCommandTarget = {
  messageId: string;
  /** The hidden agent's id, sent as the follow-up's `agentId`. */
  agentId: string;
  agentName: string;
  /** The result's title, once the agent has made one. */
  title: string | null;
  /** The result it continues (a report path, a workflow id), or null before the agent made one. */
  resultId: string | null;
};

/** Per answer of the agent: what a later follow-up is doing to its result. */
export type AgentCommandTurn = {
  /** This answer is itself a follow-up (it continues an earlier result). */
  followUp: boolean;
  /** The title of the result this answer follows up, for its card. */
  previousTitle: string | null;
  /** A later follow-up is changing this answer's result (`updating`) or has (`updated`). */
  supersededBy: "updating" | "updated" | null;
};

const isAnswer = (message: MessageOut | undefined): boolean => Boolean(message) && message!.sender !== "user";

/**
 * Per message: whether it is one of the agent's **turns** — an answer with a
 * card, the answer to a user turn that ran the command (card or not: Deep
 * research asks what to research before it has a card), or an answer that
 * follows one up (or follows up such a turn) without a card: a follow-up that
 * only read or chatted writes no card events, yet the chat stays in the mode
 * after it.
 */
function agentTurns<Card>(messages: MessageOut[], cards: (Card | null)[], spec: AgentCommandSpec<Card>): boolean[] {
  const turns: boolean[] = [];
  messages.forEach((message, index) => {
    turns[index] =
      isAnswer(message) &&
      (cards[index] != null || commandAnswer(messages, index, spec) || followsUp(messages, cards, turns, index, spec));
  });
  return turns;
}

/** Whether the answer at `index` answers a user turn that ran the command, on a known agent. */
function commandAnswer<Card>(messages: MessageOut[], index: number, spec: AgentCommandSpec<Card>): boolean {
  if (!spec.turnWithoutCard) return false;
  const user = messages[index - 1];
  return Boolean(messages[index]?.agentId) && user?.sender === "user" && user.command?.name === spec.command;
}

/**
 * Whether the answer at `index` follows up the agent's turn two rows above
 * it: the user turn between them does not carry the command, and the answer
 * ran on the same agent, or — still live with no agent known — it names the
 * same result.
 */
function followsUp<Card>(
  messages: MessageOut[],
  cards: (Card | null)[],
  turns: boolean[],
  index: number,
  spec: AgentCommandSpec<Card>,
): boolean {
  const answer = messages[index];
  const user = messages[index - 1];
  const previous = messages[index - 2];
  if (!answer || answer.sender === "user" || !user || user.sender !== "user") return false;
  if (user.command?.name === spec.command || (user.command?.name && spec.siblingCommands?.includes(user.command.name)))
    return false;
  if (!previous || !turns[index - 2]) return false;
  if (answer.agentId && previous.agentId) return answer.agentId === previous.agentId;
  const mine = cards[index] ? spec.resultOf(cards[index]!) : null;
  const before = chainCard(cards, turns, index - 2);
  const theirs = before ? spec.resultOf(before) : null;
  return Boolean(mine && theirs && mine === theirs);
}

/** The first answer after `index` whose card changed the same result, or -1. */
function laterCardOfSameResult<Card>(cards: (Card | null)[], index: number, spec: AgentCommandSpec<Card>): number {
  const card = cards[index];
  const id = card ? spec.resultOf(card) : null;
  if (!id) return -1;
  for (let next = index + 1; next < cards.length; next += 1) {
    const other = cards[next];
    if (other && spec.resultOf(other) === id) return next;
  }
  return -1;
}

/** The newest card at or before the agent's turn `index`, back along its follow-ups. */
function chainCard<Card>(cards: (Card | null)[], turns: boolean[], index: number): Card | null {
  for (let i = index; i >= 0 && turns[i]; i -= 2) {
    if (cards[i]) return cards[i]!;
  }
  return null;
}

/**
 * Every turn of the agent on the branch on screen, by message id.
 * `liveMessageId` is the answer streaming now: the card it follows up shows
 * "Updating…" only once that answer has changed the result (has a card of
 * its own); a follow-up that only reads or chats leaves the earlier card.
 */
export function agentCommandTurns<Card>(
  messages: MessageOut[],
  cards: (Card | null)[],
  liveMessageId: string | null,
  spec: AgentCommandSpec<Card>,
): Map<string, AgentCommandTurn> {
  const turns = agentTurns(messages, cards, spec);
  const result = new Map<string, AgentCommandTurn>();
  messages.forEach((message, index) => {
    if (!turns[index]) return;
    const card = cards[index] ?? null;
    const followUp = followsUp(messages, cards, turns, index, spec);
    const previous = followUp ? chainCard(cards, turns, index - 2) : null;
    let supersededBy: AgentCommandTurn["supersededBy"] = null;
    if (card) {
      for (let next = index + 2; next < messages.length && followsUp(messages, cards, turns, next, spec); next += 2) {
        if (!cards[next]) continue;
        supersededBy = messages[next]!.id === liveMessageId ? "updating" : "updated";
        break;
      }
      if (!supersededBy) {
        const later = laterCardOfSameResult(cards, index, spec);
        if (later >= 0) supersededBy = messages[later]!.id === liveMessageId ? "updating" : "updated";
      }
    }
    result.set(message.id, {
      followUp,
      previousTitle: (previous && spec.titleOf(previous)) || null,
      supersededBy,
    });
  });
  return result;
}

function targetOf<Card>(message: MessageOut, card: Card | null, spec: AgentCommandSpec<Card>): AgentCommandTarget {
  return {
    messageId: message.id,
    agentId: message.agentId!,
    agentName: spec.displayName?.() || message.agentName?.trim() || spec.fallbackName(),
    title: (card && spec.titleOf(card)) || null,
    resultId: (card && spec.resultOf(card)) || null,
  };
}

/**
 * The turn the command's mode follows up — null when there is none, and when
 * the user left the mode for it.
 *
 * - At rest: the branch's last message, a stored (not optimistic) turn of
 *   the agent with a known agent id.
 * - While a run goes (`busy`): the mode holds through the run. A follow-up
 *   running keeps the turn it follows up (the user message without a command
 *   right after the agent's turn); a command turn running counts once its
 *   answer's agent is known.
 */
export function agentCommandFollowUpTarget<Card>(
  messages: MessageOut[],
  cards: (Card | null)[],
  opts: { busy: boolean; leftFor: string | null },
  spec: AgentCommandSpec<Card>,
): AgentCommandTarget | null {
  if (!messages.length) return null;
  const turns = agentTurns(messages, cards, spec);
  if (opts.busy) {
    let u = messages.length - 1;
    if (messages[u]!.sender !== "user") u -= 1;
    const user = messages[u];
    if (!user || user.sender !== "user") return null;
    if (user.command?.name === spec.command) {
      const live = messages[u + 1];
      if (!live || !live.agentId || live.id === opts.leftFor) return null;
      return targetOf(live, cards[u + 1] ?? null, spec);
    }
    // Another command of the same agent is running (the other research mode): its turn, not this mode's.
    if (user.command?.name && spec.siblingCommands?.includes(user.command.name)) return null;
    const previous = messages[u - 1];
    if (!previous || !turns[u - 1] || !previous.agentId || previous.id === opts.leftFor) return null;
    return targetOf(previous, chainCard(cards, turns, u - 1), spec);
  }
  const index = messages.length - 1;
  const last = messages[index]!;
  if (!turns[index] || !last.agentId) return null;
  if (last.id.startsWith("temp-") || last.id === opts.leftFor) return null;
  return targetOf(last, chainCard(cards, turns, index), spec);
}
