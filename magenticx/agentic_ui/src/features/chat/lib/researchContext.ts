import { createContext, useContext } from "react";

import type { AgentCommandContextValue } from "@/features/chat/hooks/useAgentCommandMode";

/**
 * What Deep research's cards read from the conversation around them (plan
 * 06): whether their answer is a follow-up or is being followed up
 * (`turnOf`, by answer id), who the user is, and Stop for a research that is
 * running. Provided by the chat shell around the chat body
 * (both research modes' contexts, `useComposerCommandModes`); absent elsewhere (the agent map, a shared
 * chat), where a card shows its own state only and offers no Stop.
 */
export const ResearchRunsContext = createContext<AgentCommandContextValue | null>(null);

export const useResearchRuns = (): AgentCommandContextValue | null => useContext(ResearchRunsContext);
