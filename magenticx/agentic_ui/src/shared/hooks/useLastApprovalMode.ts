import { useQuery } from "@tanstack/react-query";

import { getLastApprovalMode } from "@/shared/lib/api";
import type { ApprovalMode } from "@/shared/lib/types";

/** The query key the composer's chip and the agent page share. */
export const lastApprovalModeKey = (userId: string | null) => ["approval-mode-last", userId] as const;

/**
 * The approval mode you last used (plan 39): a new chat starts in it. Loaded
 * once and kept — every switch updates it in place.
 */
export function useLastApprovalMode(userId: string | null): ApprovalMode | undefined {
  const query = useQuery({
    queryKey: lastApprovalModeKey(userId),
    queryFn: () => getLastApprovalMode(userId as string),
    enabled: Boolean(userId),
    staleTime: Infinity,
    retry: 1,
  });
  return query.data;
}
