import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getDeviceSessions, signOutDevice } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { DeviceSessions } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";

/** One query per user, so switching accounts never shows the previous one's devices. */
const deviceSessionsKey = (userId: string | null) => ["auth", "sessions", userId] as const;

/**
 * Settings → Security → Your devices: where this account is signed in, and
 * signing one of them out.
 *
 * A device that signs out leaves the list at once and the list is then asked
 * again; one that was already gone (404, handled in the API call) counts as
 * done. A 404 on the list itself is an older bridge without the feature: the
 * card is then hidden rather than shown as an error.
 */
export function useDeviceSessions(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: deviceSessionsKey(userId),
    queryFn: getDeviceSessions,
    enabled: Boolean(userId),
    staleTime: 30_000,
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });

  const unsupported = query.error instanceof ApiError && query.error.status === 404;

  /** Rethrows on failure so the confirmation stays open for a retry. */
  const signOut = useCallback(
    async (id: string) => {
      try {
        await signOutDevice(id);
      } catch (error) {
        toastError(toast, i18n.t("settings:security.devices.signOutFailed"), error);
        throw error;
      }
      toast({ title: i18n.t("settings:security.devices.signedOut") });
      const queryKey = deviceSessionsKey(userId);
      queryClient.setQueryData<DeviceSessions>(queryKey, (current) =>
        current ? { sessions: current.sessions.filter((session) => session.id !== id) } : current,
      );
      // Not awaited: the row is already gone, so the dialog need not wait for it.
      void queryClient.invalidateQueries({ queryKey });
    },
    [queryClient, userId],
  );

  return {
    sessions: query.data?.sessions ?? null,
    loading: query.isPending && Boolean(userId),
    // A refresh that failed keeps the list already on screen.
    error: query.isError && !query.data && !unsupported,
    unsupported,
    retry: () => void query.refetch(),
    signOut,
  };
}
