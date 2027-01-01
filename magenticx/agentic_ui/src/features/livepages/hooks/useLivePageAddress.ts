import { useQuery } from "@tanstack/react-query";

import { openLivePage } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import type { LivePageAddress, LivePageAddressState, LivePageTarget } from "@/shared/lib/types";

/** Asked for again this long before it expires. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Never sooner than this after the last answer, whatever this device's clock says. */
const RENEW_AT_LEAST_MS = 60_000;

const renewIn = (address: LivePageAddress, from: number): number =>
  Math.max(RENEW_AT_LEAST_MS, address.expiresAt - RENEW_BEFORE_MS - from);

/** A refusal (gone, not theirs) stays one; only a failure on the way is tried again. */
const retryOnce = (failures: number, error: Error): boolean =>
  failures < 1 && !(error instanceof ApiError && error.status >= 400 && error.status < 500);

/**
 * The address one version is served at, one for the card and the panel alike.
 * It lives in the query cache only (memory). A new address would load the page
 * again, so nothing but its coming end asks for another: a timer while the tab
 * is in view, else the return to it.
 */
export function useLivePageAddress(
  { userId, conversationId, versionId }: LivePageTarget,
  enabled: boolean,
): LivePageAddressState {
  const query = useQuery({
    queryKey: ["live-page-address", userId, conversationId, versionId],
    queryFn: ({ signal }) => openLivePage({ userId, conversationId, versionId }, signal),
    enabled,
    staleTime: ({ state }) => (state.data ? renewIn(state.data, state.dataUpdatedAt) : 0),
    refetchInterval: ({ state }) => (state.data ? renewIn(state.data, Date.now()) : false),
    refetchOnWindowFocus: true,
    gcTime: 30 * 60_000,
    retry: retryOnce,
  });
  // A failed renewal keeps the address until it really ends.
  const address = query.data && !(query.isError && query.data.expiresAt <= Date.now()) ? query.data : null;
  return { address, failed: query.isError && !query.isFetching && !address, retry: () => void query.refetch() };
}
