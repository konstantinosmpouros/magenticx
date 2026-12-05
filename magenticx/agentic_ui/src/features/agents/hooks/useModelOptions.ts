import { useMemo } from "react";

import { useProviderModels } from "@/shared/hooks/useProviderData";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import type { AgentModelOption } from "@/shared/lib/types";

/**
 * The user's pickable models, for labelling a model id ("GPT-5" rather than
 * `openai:gpt-5`): the picker list of plan 47, one shared query. Empty until
 * the list loads, if it can't be read, or for a model whose provider is off —
 * then `modelLabel` falls back to the id without its provider prefix.
 */
export function useModelOptions(): AgentModelOption[] {
  const userId = useWorkspaceStore((s) => s.userId);
  const { data } = useProviderModels(userId);
  return useMemo(
    () =>
      (data ?? []).flatMap((group) =>
        group.models.map((model) => ({ id: model.spec, label: model.name, default: false })),
      ),
    [data],
  );
}
