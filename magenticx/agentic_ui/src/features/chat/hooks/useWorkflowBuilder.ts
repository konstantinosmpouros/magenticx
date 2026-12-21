import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Workflow as WorkflowIcon } from "lucide-react";

import {
  useAgentCommandMode,
  type AgentCommandConfig,
  type AgentCommandModeArgs,
} from "@/features/chat/hooks/useAgentCommandMode";
import {
  messageBuild,
  WORKFLOW_COMMAND_SPEC,
  workflowTargetOf,
  workflowTurnOf,
  type WorkflowFollowUpTarget,
} from "@/features/chat/lib/workflowBuilds";
import type { WorkflowBuildsContextValue } from "@/features/chat/lib/workflowBuildContext";
import type { CommandRef, ComposerAgentMode, ComposerModeToggle, WorkflowBuildBlock } from "@/shared/lib/types";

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
  /** Leaves builder mode (the chip's ✕); Deep research calls it when it turns on. */
  leave: () => void;
  /** For the cards (WorkflowBuildsContext). */
  context: WorkflowBuildsContextValue;
};

/**
 * The Workflow builder in the open conversation (plan 50 R10, §3.8.1): the
 * shared agent-command mode (`useAgentCommandMode`) configured with the
 * builder's cards, icon and words. While its answer is the last message, a
 * send without a command patches its draft; the "+" menu arms `/workflow`.
 */
export function useWorkflowBuilder(args: AgentCommandModeArgs): WorkflowBuilderMode {
  const { t } = useTranslation("chat");
  const config = useMemo<AgentCommandConfig<WorkflowBuildBlock>>(
    () => ({
      ...WORKFLOW_COMMAND_SPEC,
      cardOf: messageBuild,
      icon: WorkflowIcon,
      armedLabel: t("workflowBuilder.name"),
      armedPlaceholder: t("workflowBuilder.describe"),
      followUpPlaceholder: (target) => t("workflowBuilder.askAgent", { agent: target.agentName }),
      menuLabel: t("composer.plus.workflow"),
      menuAriaLabel: t("composer.plus.workflowAria"),
      availableAfter: t("workflowBuilder.availableAfter"),
    }),
    [t],
  );
  const mode = useAgentCommandMode(config, args);
  const { context: shared } = mode;
  const context = useMemo<WorkflowBuildsContextValue>(
    () => ({
      userId: shared.userId,
      onStop: shared.onStop,
      turnOf: (id) => {
        const turn = shared.turnOf(id);
        return turn ? workflowTurnOf(turn) : null;
      },
    }),
    [shared],
  );
  const target = useMemo(() => (mode.target ? workflowTargetOf(mode.target) : null), [mode.target]);
  return {
    target,
    composerMode: mode.composerMode,
    toggle: mode.toggle,
    command: mode.command,
    leave: mode.leave,
    context,
  };
}
