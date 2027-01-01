import { useMemo } from "react";

import type { AgentCommandModeArgs } from "@/features/chat/hooks/useAgentCommandMode";
import type { WorkflowBuildsContextValue } from "@/features/chat/lib/workflowBuildContext";
import { messageBuilds, workflowBuildTurns, type WorkflowBuildTurn } from "@/features/chat/lib/workflowBuilds";

/** What the workflow cards of the open conversation read from it (`WorkflowBuildsContext`). */
export function useWorkflowBuildTurns({
  userId,
  messages,
  liveTimeline,
  liveMessageId,
  busy,
  onStop,
}: Omit<AgentCommandModeArgs, "conversationId" | "onTurnOn">): WorkflowBuildsContextValue {
  const turns = useMemo(
    () =>
      workflowBuildTurns(
        messages
          .filter((message) => message.sender !== "user")
          .map((message) => {
            const live = message.id === liveMessageId;
            return { live: live && busy, builds: messageBuilds(message, live ? liveTimeline : null) };
          }),
      ),
    [messages, liveMessageId, liveTimeline, busy],
  );
  // The turns change rarely while the live timeline changes per token: keyed by
  // content, the cards re-render only then.
  const turnsKey = JSON.stringify([...turns]);
  return useMemo(() => {
    const stable = new Map(JSON.parse(turnsKey) as [string, WorkflowBuildTurn][]);
    return { userId, turnOf: (buildId) => stable.get(buildId) ?? null, onStop };
  }, [userId, turnsKey, onStop]);
}
