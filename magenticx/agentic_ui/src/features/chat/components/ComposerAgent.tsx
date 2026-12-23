import { useMemo, type ComponentProps } from "react";
import { HelpCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AgentPicker } from "@/features/chat/components/AgentPicker";
import type { Agent } from "@/shared/lib/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

type ComposerAgentProps = ComponentProps<typeof AgentPicker> & {
  /** The conversation's agent when it is no longer in the catalogue: still listed and named. */
  inactiveAgent?: Agent | null;
};

/** Who answers, at the left of the composer's footer: the agent picker and its "might be inactive" mark. */
export function ComposerAgent({ agents, inactiveAgent = null, ...picker }: ComposerAgentProps) {
  const { t } = useTranslation("chat");
  const listed = useMemo(
    () =>
      inactiveAgent && !agents.some((agent) => agent.id === inactiveAgent.id)
        ? [...agents, inactiveAgent]
        : agents,
    [agents, inactiveAgent],
  );
  // Keyed to the agent the picker shows, not to the conversation's: the mark
  // sits next to the name and describes it.
  const inactive = listed.find((agent) => agent.id === picker.selectedId)?.isActive === false;

  return (
    <>
      <AgentPicker agents={listed} {...picker} />
      {inactive ? (
        <Tooltip delayDuration={0}>
          <TooltipTrigger asChild>
            <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-amber-500">
              <HelpCircle size={16} />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" align="start">
            <p>{t("header.inactive")}</p>
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  );
}
