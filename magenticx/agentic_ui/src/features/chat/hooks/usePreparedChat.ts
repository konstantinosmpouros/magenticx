import { useEffect } from "react";
import { useSearchParams } from "react-router-dom";

import type { Agent } from "@/shared/lib/types";

/** The new chat's query parameters: `/?agent=Omni-Agent&prompt=Plan%20my%20week`. */
export const PROMPT_PARAM = "prompt";
export const AGENT_PARAM = "agent";

/** Longer than any prompt worth a link; an address is not a place for a document. */
const MAX_PROMPT = 8000;

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * A link that opens a prepared chat: a new chat with the agent chosen and the
 * message written, for a bookmark, a document or an answer.
 *
 * It only ever fills the composer. A link can come from anyone, so what it says
 * is sent by the user or not at all. The parameters are dropped once used
 * (replace), so a refresh does not write over what the user changed.
 *
 * Call it after `useConversationRouting`: opening "/" empties the composer, and
 * effects run in order.
 */
export function usePreparedChat({
  ready,
  agents,
  selectAgent,
  writeDraft,
}: {
  /** On the new chat, signed in. */
  ready: boolean;
  agents: readonly Agent[];
  selectAgent: (agentId: string) => void;
  writeDraft: (text: string) => void;
}): void {
  const [params, setParams] = useSearchParams();
  const prompt = params.get(PROMPT_PARAM);
  const agentName = params.get(AGENT_PARAM);
  const hasAgents = agents.length > 0;

  useEffect(() => {
    if (!ready || (prompt === null && agentName === null)) return;
    if (agentName !== null) {
      // The picker's names arrive a moment after the page.
      if (!hasAgents) return;
      const agent = agents.find((one) => one.isActive && (one.id === agentName || same(one.name, agentName)));
      if (agent) selectAgent(agent.id);
    }
    if (prompt?.trim()) writeDraft(prompt.trim().slice(0, MAX_PROMPT));
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(PROMPT_PARAM);
        next.delete(AGENT_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [ready, prompt, agentName, hasAgents, agents, selectAgent, writeDraft, setParams]);
}
