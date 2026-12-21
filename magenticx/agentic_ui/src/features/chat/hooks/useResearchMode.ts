import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  useAgentCommandMode,
  type AgentCommandConfig,
  type AgentCommandMode,
  type AgentCommandModeArgs,
} from "@/features/chat/hooks/useAgentCommandMode";
import { messageResearchIn, researchCommandSpec } from "@/features/chat/lib/researchRuns";
import { RESEARCH_MODE_ICONS } from "@/features/chat/lib/researchView";
import type { ResearchCardRef, ResearchMode } from "@/shared/lib/types";

/**
 * One of Deep research's two modes in the open conversation (plan 06): the
 * shared agent-command mode (`useAgentCommandMode`) configured with
 * `/research` (Research, the standard budget) or `/deep-research` (Deep
 * research, the larger one), its icon and its words. Armed from the "+" menu,
 * the next send runs that command; while one of its answers is the last
 * message, a send revises that report in the same mode.
 */
export function useResearchMode(mode: ResearchMode, args: AgentCommandModeArgs): AgentCommandMode {
  const { t } = useTranslation("chat");
  const config = useMemo<AgentCommandConfig<ResearchCardRef>>(() => {
    const name = mode === "deep" ? t("research.mode.deep") : t("research.mode.research");
    const ask = mode === "deep" ? t("deepResearch.askDeep") : t("deepResearch.ask");
    return {
      ...researchCommandSpec(mode),
      // The stored card events, or the live answer's folded card — this mode's answers only.
      cardOf: messageResearchIn(mode),
      icon: RESEARCH_MODE_ICONS[mode],
      armedLabel: name,
      armedPlaceholder: ask,
      // "Ask for changes to the report" only once there is a report; before it, the mode's own ask.
      followUpPlaceholder: (target) => (target.resultId ? t("deepResearch.followUp") : ask),
      menuLabel: name,
      menuAriaLabel: mode === "deep" ? t("composer.plus.deepResearchAria") : t("composer.plus.researchAria"),
      availableAfter: t("workflowBuilder.availableAfter"),
    };
  }, [mode, t]);
  return useAgentCommandMode(config, args);
}
