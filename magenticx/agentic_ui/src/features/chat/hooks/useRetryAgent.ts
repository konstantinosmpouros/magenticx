import { rerunAgent } from "@/features/inference";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import type { Agent, MessageOut } from "@/shared/lib/types";

/**
 * The agent "Try again" hands an answer to when it is not the one that wrote
 * it, else null. A retry runs on the header picker's agent, like a send
 * (`createRetryHandlers`), so when the picker has moved to another agent the
 * button says so ("Try again with <name>") instead of implying a plain redo.
 * Same rule as the handler: `rerunAgent` over the picker and the answer's
 * agent (the conversation's for an answer from before per-message agents).
 */
export function useRetryAgent(message: MessageOut): Agent | null {
  const pickerAgent = useWorkspaceStore(
    (s) => s.agents.find((a) => a.id === s.selectedAgent) ?? null,
  );
  const conversationAgentId = useWorkspaceStore((s) => s.currentConversation?.agent?.id ?? null);
  const { changed } = rerunAgent(pickerAgent?.id, message.agentId ?? conversationAgentId);
  return changed ? pickerAgent : null;
}
