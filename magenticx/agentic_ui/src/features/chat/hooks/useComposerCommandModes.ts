import { useMemo, useRef } from "react";

import type {
  AgentCommandContextValue,
  AgentCommandMode,
  AgentCommandModeArgs,
} from "@/features/chat/hooks/useAgentCommandMode";
import { useResearchMode } from "@/features/chat/hooks/useResearchMode";
import type { CommandRef, ComposerAgentMode, ComposerModeToggle } from "@/shared/lib/types";

type ComposerCommandModes = {
  research: AgentCommandMode;
  deepResearch: AgentCommandMode;
  /** What the research cards read of the conversation: both modes' turns. */
  researchContext: AgentCommandContextValue;
  /** The chip of the mode that is on, or null (at most one is on). */
  composerMode: ComposerAgentMode | null;
  /** The "+" menu's mode rows, in menu order (Research, then Deep research). */
  toggles: ComposerModeToggle[];
  /** The hidden agent a send without a command follows up, or null. */
  followUpAgentId: string | null;
  /** The command an armed mode adds to the next send, or null. */
  command: CommandRef | null;
};

/**
 * The agent-command modes of the composer (plan 06): Research and Deep
 * research, **one at a time** — switching one on from the "+" menu leaves the
 * other. Their chip, rows, follow-up agent and armed command collapse into what
 * the composer and the send need. Both run the same agent; each follows up the
 * answers of its own mode.
 */
export function useComposerCommandModes(args: AgentCommandModeArgs): ComposerCommandModes {
  // Each mode leaves the other when it turns on; a ref, since the second is made after the first.
  const leaveDeep = useRef<() => void>(() => undefined);
  const onResearchOn = useRef(() => leaveDeep.current()).current;
  const research = useResearchMode("research", { ...args, onTurnOn: onResearchOn });
  const deepResearch = useResearchMode("deep", { ...args, onTurnOn: research.leave });
  leaveDeep.current = deepResearch.leave;
  // A research card is a turn of one mode or the other.
  const researchContext = useMemo<AgentCommandContextValue>(
    () => ({
      userId: research.context.userId,
      turnOf: (id) => research.context.turnOf(id) ?? deepResearch.context.turnOf(id),
      onStop: research.context.onStop,
    }),
    [research.context, deepResearch.context],
  );
  return {
    research,
    deepResearch,
    researchContext,
    composerMode: research.composerMode ?? deepResearch.composerMode,
    toggles: [research.toggle, deepResearch.toggle],
    followUpAgentId: research.target?.agentId ?? deepResearch.target?.agentId ?? null,
    command: research.command ?? deepResearch.command,
  };
}
