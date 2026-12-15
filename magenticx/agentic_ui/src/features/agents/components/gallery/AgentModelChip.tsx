import { useTranslation } from "react-i18next";

import { useAgentModelChoice, useProviderList } from "@/shared/hooks/useProviderData";
import { agentModelStatus } from "@/shared/lib/providers";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { StatusChip } from "@/shared/ui/status-chip";

/**
 * An agent card's chip when the agent cannot run for this user (plan 47
 * §3.4–3.5): "Needs OpenAI · off", "Needs OpenAI · key rejected", or, for a
 * platform agent on a default whose provider is off, "Choose a model". Each
 * card reads its agent's model choice through the shared query, so the
 * agent's page opens on the answer already cached. Nothing while loading or
 * when the agent can run.
 */
export function AgentModelChip({ agentId, platform }: { agentId: string; platform: boolean }) {
  const { t } = useTranslation("agents");
  const userId = useWorkspaceStore((s) => s.userId);
  const choice = useAgentModelChoice(userId, agentId);
  const providers = useProviderList(userId);
  const status = agentModelStatus(choice.data, providers.data ?? [], { platform });
  if (!status) return null;
  return (
    <StatusChip
      tone="destructive"
      label={status.reason === "choose_model" ? t("model.chooseModel") : status.label}
      providerId={status.provider}
      className="mt-1"
    />
  );
}
