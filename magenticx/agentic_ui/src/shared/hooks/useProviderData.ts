import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getAgentModelChoice, getProviderModels, getProviders } from "@/shared/lib/api";
import { specStatus } from "@/shared/lib/providers";
import type { ModelSlotStatus } from "@/shared/lib/types";

/**
 * The three reads plan 47 adds, each one TanStack query per user so every
 * place that shows them shares one request and one cache: Settings →
 * Providers edits the list, and the model pickers, the agents pages, the
 * workflow builder and the composer read it. A change in Settings reaches all
 * of them at once (`useInvalidateProviderData`).
 */

/** How long a read is reused before it is asked for again (they change only on the user's own writes). */
export const PROVIDER_STALE_MS = 60_000;

export const providersKey = (userId: string | null) => ["providers", "list", userId] as const;
export const providerModelsKey = (userId: string | null) => ["providers", "models", userId] as const;
/** The search model (Settings → Personalization): a provider change can choose, move or pause it. */
export const embeddingModelKey = (userId: string | null) => ["providers", "embedding-model", userId] as const;
/** Every agent's model choice for a user shares this prefix, so one write can refresh them all. */
export const agentModelChoicePrefix = (userId: string | null) => ["providers", "agent-model", userId] as const;
export const agentModelChoiceKey = (userId: string | null, agentId: string | null) =>
  [...agentModelChoicePrefix(userId), agentId] as const;

/** Every provider the platform offers, with this user's state for each. */
export function useProviderList(userId: string | null) {
  return useQuery({
    queryKey: providersKey(userId),
    queryFn: () => getProviders(userId as string),
    enabled: Boolean(userId),
    staleTime: PROVIDER_STALE_MS,
  });
}

/** The picker list: models of the user's active providers, grouped by provider. */
export function useProviderModels(userId: string | null) {
  return useQuery({
    queryKey: providerModelsKey(userId),
    queryFn: () => getProviderModels(userId as string),
    enabled: Boolean(userId),
    staleTime: PROVIDER_STALE_MS,
  });
}

/** One agent's model slots with this user's choices, and whether it can run now. */
export function useAgentModelChoice(userId: string | null, agentId: string | null) {
  return useQuery({
    queryKey: agentModelChoiceKey(userId, agentId),
    queryFn: () => getAgentModelChoice(userId as string, agentId as string),
    enabled: Boolean(userId && agentId),
    staleTime: PROVIDER_STALE_MS,
    retry: 1,
  });
}

/**
 * Refetch everything a provider change can move: the list, the picker list,
 * every agent's availability and the search model. A provider turned off
 * makes agents blocked; one turned on makes models pickable.
 */
export function useInvalidateProviderData(userId: string | null) {
  const queryClient = useQueryClient();
  return useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: providersKey(userId) }),
        queryClient.invalidateQueries({ queryKey: providerModelsKey(userId) }),
        queryClient.invalidateQueries({ queryKey: agentModelChoicePrefix(userId) }),
        queryClient.invalidateQueries({ queryKey: embeddingModelKey(userId) }),
      ]).then(() => undefined),
    [queryClient, userId],
  );
}

/**
 * Why a saved model spec cannot run for this user ("Needs OpenAI · off"), or
 * null when it can — or while either list is still loading, so no chip
 * flashes on a page load.
 */
export function useModelSpecStatus(userId: string | null, spec: string | null | undefined): ModelSlotStatus | null {
  const models = useProviderModels(userId);
  const providers = useProviderList(userId);
  return useMemo(() => {
    if (!spec || !models.data || !providers.data) return null;
    return specStatus(spec, models.data, providers.data);
  }, [spec, models.data, providers.data]);
}
