import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { setAgentModelChoice } from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { AgentModelChoice, AgentModelChoiceUpdate } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";
import {
  agentModelChoiceKey,
  useAgentModelChoice,
  useProviderList,
  useProviderModels,
} from "@/shared/hooks/useProviderData";

/**
 * An agent's model choice for this user (plan 47 §3.5): its slots (main, each
 * sub-agent, the summarizer) with the default and the user's pick, whether it
 * can run, and the writes — one slot, every slot at once, or back to the
 * default. Every agent has it, platform ones included; the choice is this
 * user's only. The picker lists come from the shared provider queries.
 */
export function useAgentModelSlots(userId: string | null, agentId: string | null) {
  const queryClient = useQueryClient();
  const choice = useAgentModelChoice(userId, agentId);
  const models = useProviderModels(userId);
  const providers = useProviderList(userId);
  // The slot being saved ("*" for every slot), so its row shows the wait.
  const [saving, setSaving] = useState<string | null>(null);

  const save = useCallback(
    async (update: AgentModelChoiceUpdate, savingKey: string) => {
      if (!userId || !agentId || saving) return;
      setSaving(savingKey);
      try {
        const saved = await setAgentModelChoice(userId, agentId, update);
        queryClient.setQueryData<AgentModelChoice>(agentModelChoiceKey(userId, agentId), saved);
      } catch (error) {
        toastError(toast, i18n.t("agents:model.toast.changeFailed"), error);
      } finally {
        setSaving(null);
      }
    },
    [userId, agentId, saving, queryClient],
  );

  const setSlot = useCallback(
    (slot: string, spec: string | null) => save({ slots: { [slot]: spec } }, slot),
    [save],
  );
  const setAll = useCallback((spec: string | null) => save({ all: spec }, "*"), [save]);
  const { refetch } = choice;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    choice: choice.data ?? null,
    loading: Boolean(userId && agentId) && choice.isPending,
    error: choice.error ? choice.error.message || i18n.t("agents:model.loadFailed") : null,
    retry,
    groups: models.data ?? [],
    modelsLoading: Boolean(userId) && models.isPending,
    providers: providers.data ?? [],
    saving,
    setSlot,
    setAll,
  };
}
