import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getEmbeddingModel, setEmbeddingModel } from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { EmbeddingModelChoice } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";
import { embeddingModelKey, PROVIDER_STALE_MS } from "@/shared/hooks/useProviderData";

/** How often the indexing count is asked for again while messages still wait. */
const INDEXING_POLL_MS = 5_000;

/**
 * The search model of Settings → Personalization → Memory (plan 47 phase 4):
 * the embedding model conversation search runs on, its state, the models it
 * can be changed to, and the change itself.
 *
 * While the bridge's sweeper is still indexing (`pendingMessages` > 0 on a
 * ready model) the count is polled, so "Indexing N messages…" counts down
 * and the line disappears once everything is indexed, without a reload. A change
 * re-indexes everything, so the caller confirms it first; `choose` throws on
 * failure (after a toast) so that confirmation stays open for another try.
 */
export function useEmbeddingModel(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: embeddingModelKey(userId),
    queryFn: () => getEmbeddingModel(userId as string),
    enabled: Boolean(userId),
    staleTime: PROVIDER_STALE_MS,
    refetchInterval: (current) => {
      const data = current.state.data;
      return data && data.state === "ready" && data.pendingMessages > 0 ? INDEXING_POLL_MS : false;
    },
  });

  const choose = useCallback(
    async (spec: string): Promise<void> => {
      if (!userId) return;
      try {
        const next = await setEmbeddingModel(userId, spec);
        queryClient.setQueryData<EmbeddingModelChoice>(embeddingModelKey(userId), next);
      } catch (error) {
        toastError(toast, i18n.t("settings:searchModel.row.changeFailed"), error);
        throw error;
      }
    },
    [queryClient, userId],
  );

  return { query, choice: query.data ?? null, choose };
}
