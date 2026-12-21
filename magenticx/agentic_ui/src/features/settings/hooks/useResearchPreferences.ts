import { useCallback, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getResearchPreferences, updateResearchPreferences } from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { ResearchPreferences } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";

const researchKey = (userId: string | null) => ["research-preferences", userId] as const;

/**
 * Settings → Research (plan 06): the user's source policy, read once per
 * open and saved **optimistically** — the form shows the change at once, the
 * bridge's normalised answer replaces it, and a refused save rolls it back
 * with a toast. Saves go one after the other: each sends the whole section
 * built on the latest value, so two quick edits never undo each other.
 */
export function useResearchPreferences(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: researchKey(userId),
    queryFn: () => getResearchPreferences(userId as string),
    enabled: Boolean(userId),
    staleTime: 60_000,
  });
  const chain = useRef<Promise<unknown>>(Promise.resolve());

  const save = useCallback(
    (change: (current: ResearchPreferences) => ResearchPreferences): Promise<boolean> => {
      if (!userId) return Promise.resolve(false);
      const key = researchKey(userId);
      const run = async (): Promise<boolean> => {
        const before = queryClient.getQueryData<ResearchPreferences>(key);
        if (!before) return false;
        const next = change(before);
        queryClient.setQueryData<ResearchPreferences>(key, next);
        try {
          const saved = await updateResearchPreferences(userId, next);
          queryClient.setQueryData<ResearchPreferences>(key, saved);
          return true;
        } catch (error) {
          queryClient.setQueryData<ResearchPreferences>(key, before);
          toastError(toast, i18n.t("settings:research.saveFailed"), error);
          return false;
        }
      };
      const result = chain.current.then(run, run);
      chain.current = result;
      return result;
    },
    [queryClient, userId],
  );

  return { query, preferences: query.data ?? null, save };
}
