import { useCallback, useMemo, useState } from "react";
import type { LucideIcon } from "lucide-react";

import {
  agentCommandFollowUpTarget,
  agentCommandTurns,
  type AgentCommandSpec,
  type AgentCommandTarget,
  type AgentCommandTurn,
} from "@/features/chat/lib/agentCommandTurns";
import type {
  CommandRef,
  ComposerAgentMode,
  ComposerModeToggle,
  MessageOut,
  RunTimeline,
} from "@/shared/lib/types";

/** One agent command's mode, as the composer and its cards use it (plan 06 P0). */
export type AgentCommandConfig<Card> = AgentCommandSpec<Card> & {
  /** The card of an answer: from the live timeline while it streams, else from its stored events. */
  cardOf: (message: MessageOut, liveTimeline?: RunTimeline | null) => Card | null;
  icon: LucideIcon;
  /** The chip's name while the mode is armed (before the agent has answered). */
  armedLabel: string;
  /** The composer's placeholder while armed. */
  armedPlaceholder: string;
  /** The composer's placeholder while following up the agent's answer (its result, if it made one). */
  followUpPlaceholder: (target: AgentCommandTarget) => string;
  /** The "+" menu row's label and accessible name. */
  menuLabel: string;
  menuAriaLabel: string;
  /** Why the row can't be switched on while a run goes. */
  availableAfter: string;
};

/** What the cards of one command read from the conversation around them. */
export type AgentCommandContextValue = {
  userId: string | null;
  turnOf: (messageId: string) => AgentCommandTurn | null;
  onStop: (() => void) | null;
};

export type AgentCommandMode = {
  /** The command's answer a send without a command follows up, or null (a normal turn). */
  target: AgentCommandTarget | null;
  /** The composer's chip while the mode is on (following up or armed); its ✕ leaves it. */
  composerMode: ComposerAgentMode | null;
  /** The "+" menu's row: the same state as the chip, switched from the menu. */
  toggle: ComposerModeToggle;
  /** The command the next send carries while the mode is armed, else null. */
  command: CommandRef | null;
  /** Turns the mode off (the chip's ✕); another mode calls it when it turns on. */
  leave: () => void;
  /** For the command's cards. */
  context: AgentCommandContextValue;
};

export type AgentCommandModeArgs = {
  userId: string | null;
  /** The open conversation (null on a new chat): arming belongs to it. */
  conversationId?: string | null;
  /** The branch on screen. */
  messages: MessageOut[];
  liveTimeline: RunTimeline | null;
  /** The answer streaming now, if any. */
  liveMessageId: string | null;
  busy: boolean;
  onStop: (() => void) | null;
  /** Called when this mode is switched on from the "+" menu: another mode leaves (one at a time). */
  onTurnOn?: () => void;
};

// A stored answer's card, folded once per message object and command: a long
// conversation's answers are not re-read on every streamed token.
const cardCaches = new Map<string, WeakMap<MessageOut, unknown>>();
function storedCard<Card>(config: AgentCommandConfig<Card>, message: MessageOut): Card | null {
  let cache = cardCaches.get(config.command);
  if (!cache) {
    cache = new WeakMap();
    cardCaches.set(config.command, cache);
  }
  if (!cache.has(message)) cache.set(message, config.cardOf(message));
  return (cache.get(message) as Card | null | undefined) ?? null;
}

/**
 * An agent command's mode in the open conversation (plan 50 §3.8.1, made
 * generic by plan 06 P0 for `/workflow` and `/research`): each answer's card,
 * whether a follow-up is changing it, and the **mode** — while the agent's
 * answer is the last message (and no run is going), a message without a
 * command goes to that agent and continues its result. The composer shows it
 * as a chip; the ✕ sends the next message to the conversation's agent again,
 * and a new answer of the agent turns the mode back on. The mode holds while a
 * turn of the agent runs (the chip never flickers away mid-run). A follow-up
 * that only read or chatted (no card) keeps it on.
 *
 * The composer's "+" menu switches the same mode (one state, so its check and
 * the chip always agree). Switched on with no answer to follow up, the mode is
 * **armed**: the chip shows, and the next message is sent as the command (the
 * conversation's agent + `command: {name}`). Arming lasts until that message
 * is on screen (kept when the start fails and the message is taken back) and
 * belongs to the conversation it was switched on in. Switched on after leaving
 * an answer, the mode follows that answer up again. Off restores plain sends.
 * `onTurnOn` lets the caller keep one mode at a time.
 */
export function useAgentCommandMode<Card>(
  config: AgentCommandConfig<Card>,
  { userId, conversationId = null, messages, liveTimeline, liveMessageId, busy, onStop, onTurnOn }: AgentCommandModeArgs,
): AgentCommandMode {
  const [leftFor, setLeftFor] = useState<string | null>(null);
  const cards = useMemo(
    () =>
      messages.map((message) =>
        message.id === liveMessageId ? config.cardOf(message, liveTimeline) : storedCard(config, message),
      ),
    [config, messages, liveMessageId, liveTimeline],
  );
  const turns = useMemo(
    () => agentCommandTurns(messages, cards, busy ? liveMessageId : null, config),
    [messages, cards, busy, liveMessageId, config],
  );
  // The answer the mode would follow up, whether or not the user left it.
  const candidate = useMemo(
    () => agentCommandFollowUpTarget(messages, cards, { busy, leftFor: null }, config),
    [messages, cards, busy, config],
  );
  const target = candidate && candidate.messageId !== leftFor ? candidate : null;
  // Armed: where it was switched on (conversation, last message on screen).
  // It holds only while both are unchanged, so the send that carries the
  // command ends it, and a failed start (its message taken back) restores it.
  const [armedAt, setArmedAt] = useState<{ conversationId: string | null; lastId: string | null } | null>(null);
  const lastId = messages.length ? messages[messages.length - 1]!.id : null;
  const armed =
    !busy &&
    !target &&
    armedAt !== null &&
    armedAt.conversationId === conversationId &&
    armedAt.lastId === lastId;
  const targetId = target?.messageId ?? null;
  const leave = useCallback(() => {
    if (targetId) setLeftFor(targetId);
    setArmedAt(null);
  }, [targetId]);
  const on = Boolean(target) || armed;
  const candidateId = candidate?.messageId ?? null;
  const flip = useCallback(() => {
    if (busy) return;
    if (on) return leave();
    onTurnOn?.();
    // Back to following up the answer the user left.
    if (candidateId) return setLeftFor(null);
    setArmedAt({ conversationId, lastId });
  }, [busy, on, leave, onTurnOn, candidateId, conversationId, lastId]);
  // The turns change rarely (a follow-up starts or ends) while the live
  // timeline changes per token: keyed by content, the cards re-render only then.
  const turnsKey = JSON.stringify([...turns]);
  const context = useMemo<AgentCommandContextValue>(() => {
    const stable = new Map<string, AgentCommandTurn>(JSON.parse(turnsKey) as [string, AgentCommandTurn][]);
    return { userId, turnOf: (id) => stable.get(id) ?? null, onStop };
  }, [userId, turnsKey, onStop]);
  const { command: commandName, icon, armedLabel, armedPlaceholder, followUpPlaceholder } = config;
  const composerMode = useMemo<ComposerAgentMode | null>(
    () =>
      target
        ? {
            command: commandName,
            agentId: target.agentId,
            label: target.agentName,
            icon,
            placeholder: followUpPlaceholder(target),
            onExit: leave,
          }
        : armed
          ? {
              command: commandName,
              agentId: null,
              // The chip's name before the agent has answered (its answers carry their own).
              label: armedLabel,
              icon,
              placeholder: armedPlaceholder,
              onExit: leave,
            }
          : null,
    [target, armed, leave, commandName, icon, armedLabel, armedPlaceholder, followUpPlaceholder],
  );
  const { menuLabel, menuAriaLabel, availableAfter } = config;
  const toggle = useMemo<ComposerModeToggle>(
    () => ({
      command: commandName,
      icon,
      label: menuLabel,
      ariaLabel: menuAriaLabel,
      on,
      unavailableReason: busy && !on ? availableAfter : null,
      toggle: flip,
    }),
    [commandName, icon, menuLabel, menuAriaLabel, on, busy, availableAfter, flip],
  );
  const command = useMemo<CommandRef | null>(() => (armed ? { name: commandName } : null), [armed, commandName]);
  return { target, composerMode, toggle, command, leave, context };
}
