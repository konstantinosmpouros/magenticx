import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Workflow as WorkflowIcon } from "lucide-react";

import {
  messageBuild,
  WORKFLOW_COMMAND,
  workflowBuildTurns,
  workflowFollowUpTarget,
  type WorkflowBuildTurn,
  type WorkflowFollowUpTarget,
} from "@/features/chat/lib/workflowBuilds";
import type { WorkflowBuildsContextValue } from "@/features/chat/lib/workflowBuildContext";
import type {
  CommandRef,
  ComposerAgentMode,
  ComposerModeToggle,
  MessageOut,
  RunTimeline,
  WorkflowBuildBlock,
} from "@/shared/lib/types";

// A stored answer's build card, folded once per message object: a long
// conversation's answers are not re-read on every streamed token.
const buildCache = new WeakMap<MessageOut, WorkflowBuildBlock | null>();
const storedBuild = (message: MessageOut): WorkflowBuildBlock | null => {
  if (!buildCache.has(message)) buildCache.set(message, messageBuild(message));
  return buildCache.get(message) ?? null;
};

export type WorkflowBuilderMode = {
  /** The builder answer a send without a command follows up, or null (a normal turn). */
  target: WorkflowFollowUpTarget | null;
  /** The composer's chip while builder mode is on (following up or armed); its ✕ leaves it. */
  composerMode: ComposerAgentMode | null;
  /** The "+" menu's Workflow row: the same state as the chip, switched from the menu. */
  toggle: ComposerModeToggle;
  /**
   * The command the next send carries while builder mode is armed (on, with
   * no builder answer to follow up yet): `/workflow`, so that message starts
   * a build on the conversation's agent. Null otherwise.
   */
  command: CommandRef | null;
  /** For the cards (WorkflowBuildsContext). */
  context: WorkflowBuildsContextValue;
};

/**
 * The Workflow builder in the open conversation (plan 50 R10, §3.8.1): each
 * answer's build card, whether a follow-up is changing it, and **builder
 * mode** — while the builder's answer is the last message (and no run is
 * going), a message without a command goes to the builder and patches its
 * draft. The composer shows it as a chip ("Workflow builder ✕"); the ✕ sends
 * the next message to the conversation's agent again, and a new builder
 * answer turns the mode back on. The mode holds while a builder turn runs
 * (the chip never flickers away mid-run); a message typed then is queued for
 * the builder. A follow-up that only read or chatted (no card) keeps it on.
 *
 * The composer's "+" menu switches the same mode (one state, so its check
 * and the chip always agree). Switched on with no builder answer to follow
 * up, the mode is **armed**: the chip shows, and the next message is sent as
 * the `/workflow` command (R10: the conversation's agent + `command:
 * {name:"workflow"}`). Arming lasts until that message is on screen (it is
 * kept when the start fails and the message is taken back) and belongs to
 * the conversation it was switched on in. Switched on after leaving a
 * builder answer, the mode follows that answer up again. Off restores plain
 * sends to the conversation's agent.
 */
export function useWorkflowBuilder({
  userId,
  conversationId = null,
  messages,
  liveTimeline,
  liveMessageId,
  busy,
  onStop,
}: {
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
}): WorkflowBuilderMode {
  const { t } = useTranslation("chat");
  const [leftFor, setLeftFor] = useState<string | null>(null);
  const builds = useMemo(
    () =>
      messages.map((message) =>
        message.id === liveMessageId ? messageBuild(message, liveTimeline) : storedBuild(message),
      ),
    [messages, liveMessageId, liveTimeline],
  );
  const turns = useMemo(
    () => workflowBuildTurns(messages, builds, busy ? liveMessageId : null),
    [messages, builds, busy, liveMessageId],
  );
  // The answer builder mode would follow up, whether or not the user left it.
  const candidate = useMemo(
    () => workflowFollowUpTarget(messages, builds, { busy, leftFor: null }),
    [messages, builds, busy],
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
    // Back to following up the builder answer the user left.
    if (candidateId) return setLeftFor(null);
    setArmedAt({ conversationId, lastId });
  }, [busy, on, leave, candidateId, conversationId, lastId]);
  // The turns change rarely (a follow-up starts or ends) while the live
  // timeline changes per token: keyed by content, the cards re-render only then.
  const turnsKey = JSON.stringify([...turns]);
  const context = useMemo<WorkflowBuildsContextValue>(() => {
    const stable = new Map<string, WorkflowBuildTurn>(JSON.parse(turnsKey) as [string, WorkflowBuildTurn][]);
    return { userId, turnOf: (id) => stable.get(id) ?? null, onStop };
  }, [userId, turnsKey, onStop]);
  const composerMode = useMemo<ComposerAgentMode | null>(
    () =>
      target
        ? {
            command: WORKFLOW_COMMAND,
            agentId: target.agentId,
            label: target.agentName,
            icon: WorkflowIcon,
            placeholder: t("workflowBuilder.askAgent", { agent: target.agentName }),
            onExit: leave,
          }
        : armed
          ? {
              command: WORKFLOW_COMMAND,
              agentId: null,
              // The chip's name before the builder has answered (its answers carry their own).
              label: t("workflowBuilder.name"),
              icon: WorkflowIcon,
              placeholder: t("workflowBuilder.describe"),
              onExit: leave,
            }
          : null,
    [target, armed, leave, t],
  );
  const toggle = useMemo<ComposerModeToggle>(
    () => ({
      on,
      unavailableReason: busy && !on ? t("workflowBuilder.availableAfter") : null,
      toggle: flip,
    }),
    [on, busy, flip, t],
  );
  const command = useMemo<CommandRef | null>(() => (armed ? { name: WORKFLOW_COMMAND } : null), [armed]);
  return { target, composerMode, toggle, command, context };
}
