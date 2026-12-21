import { useRef } from "react";

import type { AgentCommandMode, AgentCommandModeArgs } from "@/features/chat/hooks/useAgentCommandMode";
import { useDeepResearch } from "@/features/chat/hooks/useDeepResearch";
import { useWorkflowBuilder, type WorkflowBuilderMode } from "@/features/chat/hooks/useWorkflowBuilder";
import type { CommandRef, ComposerAgentMode, ComposerModeToggle } from "@/shared/lib/types";

export type ComposerCommandModes = {
  workflowBuilder: WorkflowBuilderMode;
  deepResearch: AgentCommandMode;
  /** The chip of the mode that is on, or null (at most one is on). */
  composerMode: ComposerAgentMode | null;
  /** The "+" menu's mode rows, in menu order (Deep research, then Workflow). */
  toggles: ComposerModeToggle[];
  /** The hidden agent a send without a command follows up, or null. */
  followUpAgentId: string | null;
  /** The command an armed mode adds to the next send, or null. */
  command: CommandRef | null;
};

/**
 * Every agent-command mode of the composer (plan 06 P0): the Workflow builder
 * and Deep research, **one at a time** — switching one on from the "+" menu
 * leaves the other. Their chip, rows, follow-up agent and armed command
 * collapse into what the composer and the send need.
 */
export function useComposerCommandModes(args: AgentCommandModeArgs): ComposerCommandModes {
  // Each mode leaves the other when it turns on; refs, since each is made after the other.
  const leaveRef = useRef<{ workflow: () => void; research: () => void }>({
    workflow: () => undefined,
    research: () => undefined,
  });
  const onWorkflowOn = useRef(() => leaveRef.current.research()).current;
  const onResearchOn = useRef(() => leaveRef.current.workflow()).current;
  const workflowBuilder = useWorkflowBuilder({ ...args, onTurnOn: onWorkflowOn });
  const deepResearch = useDeepResearch({ ...args, onTurnOn: onResearchOn });
  leaveRef.current = { workflow: workflowBuilder.leave, research: deepResearch.leave };
  return {
    workflowBuilder,
    deepResearch,
    composerMode: workflowBuilder.composerMode ?? deepResearch.composerMode,
    toggles: [deepResearch.toggle, workflowBuilder.toggle],
    followUpAgentId: workflowBuilder.target?.agentId ?? deepResearch.target?.agentId ?? null,
    command: workflowBuilder.command ?? deepResearch.command,
  };
}
