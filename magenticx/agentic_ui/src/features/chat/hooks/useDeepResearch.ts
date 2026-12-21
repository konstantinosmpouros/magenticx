import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Telescope } from "lucide-react";

import {
  useAgentCommandMode,
  type AgentCommandConfig,
  type AgentCommandMode,
  type AgentCommandModeArgs,
} from "@/features/chat/hooks/useAgentCommandMode";
import { messageResearch, RESEARCH_COMMAND_SPEC } from "@/features/chat/lib/researchRuns";
import type { ResearchCardRef } from "@/shared/lib/types";

/**
 * Deep research in the open conversation (plan 06): the shared agent-command
 * mode (`useAgentCommandMode`) configured with `/research`, the Telescope
 * icon and its words. Armed from the "+" menu, the next send runs
 * `/research`; while its report is the last answer, a send revises it.
 */
export function useDeepResearch(args: AgentCommandModeArgs): AgentCommandMode {
  const { t } = useTranslation("chat");
  const config = useMemo<AgentCommandConfig<ResearchCardRef>>(
    () => ({
      ...RESEARCH_COMMAND_SPEC,
      // Read from stored events: a live answer needs only its agent id while it runs
      // (the card itself is the timeline's, plan 06 P2).
      cardOf: messageResearch,
      icon: Telescope,
      armedLabel: t("deepResearch.name"),
      armedPlaceholder: t("deepResearch.ask"),
      followUpPlaceholder: () => t("deepResearch.followUp"),
      menuLabel: t("composer.plus.research"),
      menuAriaLabel: t("composer.plus.researchAria"),
      availableAfter: t("workflowBuilder.availableAfter"),
    }),
    [t],
  );
  return useAgentCommandMode(config, args);
}
