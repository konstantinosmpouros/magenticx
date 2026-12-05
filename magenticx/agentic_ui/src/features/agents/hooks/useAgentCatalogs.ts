import { useCallback, useEffect, useMemo, useState } from "react";

import { getBuiltinTools } from "@/shared/lib/api";
import { useProviderList, useProviderModels } from "@/shared/hooks/useProviderData";
import type { AgentModelOption, BuiltinToolInfo, Provider, ProviderModelGroup } from "@/shared/lib/types";

export type AgentCatalogs = {
  /** The models an agent may run on, flat (for labels and the YAML help); empty until the list answers. */
  models: AgentModelOption[];
  /** The same models grouped by provider, for the picker (plan 47 §3.3). */
  modelGroups: ProviderModelGroup[];
  /** Every provider with the user's state, for the chip of a saved model whose provider is off. */
  providers: Provider[];
  /** The model a new agent starts on: the newest model of the first active provider, or "" with none. */
  defaultModel: string;
  /** Every built-in tool with its approval rules; empty when the bridge predates the route. */
  builtins: BuiltinToolInfo[];
  /** False until the models and built-ins answered (or failed). */
  loaded: boolean;
  /** False until the models answered (or failed) — what a new agent waits for. */
  modelsLoaded: boolean;
  /** True when the models could not be read. An empty list is not a failure: no provider is on. */
  modelsFailed: boolean;
  /** Read the models again, after a failure. */
  retryModels: () => void;
};

/**
 * What the builder offers to pick from, read from the server rather than kept
 * in the UI (plan 37 §0, decision 3). The models follow the picker rule (plan
 * 47 §3.3): only those of the user's active providers, as their own lists and
 * the model catalogue describe them, so nothing here is curated by hand. If
 * they can't be read the Model field says so and offers to try again. The
 * built-in list fails quietly: the builder explains an empty list where it
 * shows one, and the server re-checks every save anyway.
 */
export function useAgentCatalogs(userId: string | null): AgentCatalogs {
  const modelsQuery = useProviderModels(userId);
  const providersQuery = useProviderList(userId);
  const [builtins, setBuiltins] = useState<{ list: BuiltinToolInfo[]; loaded: boolean }>({
    list: [],
    loaded: false,
  });

  useEffect(() => {
    let cancelled = false;
    getBuiltinTools()
      .then((list) => {
        if (!cancelled) setBuiltins({ list, loaded: true });
      })
      .catch(() => {
        if (!cancelled) setBuiltins({ list: [], loaded: true });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const modelGroups = useMemo(() => modelsQuery.data ?? [], [modelsQuery.data]);
  const models = useMemo<AgentModelOption[]>(
    () =>
      modelGroups.flatMap((group, groupIndex) =>
        group.models.map((model, index) => ({
          id: model.spec,
          label: model.name,
          default: groupIndex === 0 && index === 0,
        })),
      ),
    [modelGroups],
  );
  // Without a signed-in user nothing will ever load: count that as answered.
  const modelsLoaded = !userId || !modelsQuery.isPending;
  const { refetch } = modelsQuery;
  const retryModels = useCallback(() => void refetch(), [refetch]);

  return {
    models,
    modelGroups,
    providers: providersQuery.data ?? [],
    defaultModel: models[0]?.id ?? "",
    builtins: builtins.list,
    loaded: modelsLoaded && builtins.loaded,
    modelsLoaded,
    modelsFailed: modelsQuery.isError,
    retryModels,
  };
}
