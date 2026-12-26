import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getNotificationSettings, saveNotificationSettings } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { NotificationChoices, NotificationSettings } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";

/**
 * Settings → Notifications: what is told and the phones that are.
 *
 * A choice moves at once and goes back if the save fails. A 404 is an older
 * bridge without the feature, the same to the person as one not set up for it.
 */
export function useNotificationSettings(userId: string | null) {
  const queryClient = useQueryClient();
  const queryKey = ["notifications", userId] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => getNotificationSettings(userId!),
    enabled: Boolean(userId),
    staleTime: 30_000,
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });

  const save = useMutation({
    mutationFn: (changes: Partial<NotificationChoices>) => saveNotificationSettings(userId!, changes),
    onMutate: async (changes) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<NotificationSettings>(queryKey);
      if (before) queryClient.setQueryData<NotificationSettings>(queryKey, { ...before, ...changes });
      return before;
    },
    onSuccess: (stored) => queryClient.setQueryData(queryKey, stored),
    onError: (error, _changes, before) => {
      queryClient.setQueryData(queryKey, before);
      toastError(toast, i18n.t("settings:notifications.saveFailed"), error);
    },
  });

  const missing = query.error instanceof ApiError && query.error.status === 404;
  return {
    settings: query.data ?? null,
    loading: query.isPending && Boolean(userId),
    // A refresh that failed keeps what is already on screen.
    error: query.isError && !query.data && !missing,
    unavailable: missing || query.data?.available === false,
    saving: save.isPending,
    retry: () => void query.refetch(),
    change: (changes: Partial<NotificationChoices>) => save.mutate(changes),
  };
}
