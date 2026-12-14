import { useCallback, useMemo, useState } from "react";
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
import type { ComposerAgentMode, MessageOut, RunTimeline, WorkflowBuildBlock } from "@/shared/lib/types";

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
  /** The composer's chip while `target` is set; its ✕ leaves builder mode. */
  composerMode: ComposerAgentMode | null;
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
 * answer turns the mode back on. No chip while a run goes: a message typed
 * then is queued for the conversation's agent, not the builder.
 */
export function useWorkflowBuilder({
  userId,
  messages,
  liveTimeline,
  liveMessageId,
  busy,
  onStop,
}: {
  userId: string | null;
  /** The branch on screen. */
  messages: MessageOut[];
  liveTimeline: RunTimeline | null;
  /** The answer streaming now, if any. */
  liveMessageId: string | null;
  busy: boolean;
  onStop: (() => void) | null;
}): WorkflowBuilderMode {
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
  const target = useMemo(
    () => workflowFollowUpTarget(messages, builds, { busy, leftFor }),
    [messages, builds, busy, leftFor],
  );
  const targetId = target?.messageId ?? null;
  const leave = useCallback(() => setLeftFor(targetId), [targetId]);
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
            placeholder: `Ask the ${target.agentName} for changes...`,
            onExit: leave,
          }
        : null,
    [target, leave],
  );
  return { target, composerMode, context };
}
