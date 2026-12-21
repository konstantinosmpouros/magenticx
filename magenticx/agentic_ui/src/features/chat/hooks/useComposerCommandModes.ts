import { useMemo, useRef } from "react";

import type {
  AgentCommandContextValue,
  AgentCommandMode,
  AgentCommandModeArgs,
} from "@/features/chat/hooks/useAgentCommandMode";
import { useResearchMode } from "@/features/chat/hooks/useResearchMode";
import { useWorkflowBuilder, type WorkflowBuilderMode } from "@/features/chat/hooks/useWorkflowBuilder";
import type { CommandRef, ComposerAgentMode, ComposerModeToggle } from "@/shared/lib/types";

export type ComposerCommandModes = {
  workflowBuilder: WorkflowBuilderMode;
  research: AgentCommandMode;
  deepResearch: AgentCommandMode;
  /** What the research cards read of the conversation: both research modes' turns. */
  researchContext: AgentCommandContextValue;
  /** The chip of the mode that is on, or null (at most one is on). */
  composerMode: ComposerAgentMode | null;
  /** The "+" menu's mode rows, in menu order (Research, Deep research, then Workflow). */
  toggles: ComposerModeToggle[];
  /** The hidden agent a send without a command follows up, or null. */
  followUpAgentId: string | null;
  /** The command an armed mode adds to the next send, or null. */
  command: CommandRef | null;
};

type ModeKey = "workflow" | "research" | "deep";

/**
 * Every agent-command mode of the composer (plan 06): the Workflow builder,
 * Research and Deep research, **one at a time** — switching one on from the
 * "+" menu leaves the others. Their chip, rows, follow-up agent and armed
 * command collapse into what the composer and the send need. The two research
 * modes run the same agent; each follows up the answers of its own mode.
 */
export function useComposerCommandModes(args: AgentCommandModeArgs): ComposerCommandModes {
  // Each mode leaves the others when it turns on; refs, since each is made after the others.
  const leaveRef = useRef<Record<ModeKey, () => void>>({
    workflow: () => undefined,
    research: () => undefined,
    deep: () => undefined,
  });
  const leaveOthers = (keep: ModeKey) => () => {
    for (const key of Object.keys(leaveRef.current) as ModeKey[]) if (key !== keep) leaveRef.current[key]();
  };
  const onWorkflowOn = useRef(leaveOthers("workflow")).current;
  const onResearchOn = useRef(leaveOthers("research")).current;
  const onDeepOn = useRef(leaveOthers("deep")).current;
  const workflowBuilder = useWorkflowBuilder({ ...args, onTurnOn: onWorkflowOn });
  const research = useResearchMode("research", { ...args, onTurnOn: onResearchOn });
  const deepResearch = useResearchMode("deep", { ...args, onTurnOn: onDeepOn });
  leaveRef.current = { workflow: workflowBuilder.leave, research: research.leave, deep: deepResearch.leave };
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
    workflowBuilder,
    research,
    deepResearch,
    researchContext,
    composerMode: workflowBuilder.composerMode ?? research.composerMode ?? deepResearch.composerMode,
    toggles: [research.toggle, deepResearch.toggle, workflowBuilder.toggle],
    followUpAgentId:
      workflowBuilder.target?.agentId ?? research.target?.agentId ?? deepResearch.target?.agentId ?? null,
    command: workflowBuilder.command ?? research.command ?? deepResearch.command,
  };
}
