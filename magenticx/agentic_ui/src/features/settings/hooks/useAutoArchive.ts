import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getAutoArchive, saveAutoArchive } from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type { AutoArchiveMonths } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";

/**
 * Settings → Data controls: after how many months an unused chat is archived.
 * A choice shows at once and goes back if the save fails.
 */
export function useAutoArchive(userId: string | null) {
  const queryClient = useQueryClient();
  const queryKey = ["auto-archive", userId] as const;
  const query = useQuery({ queryKey, queryFn: () => getAutoArchive(userId!), enabled: Boolean(userId) });

  const save = useMutation({
    mutationFn: (months: AutoArchiveMonths) => saveAutoArchive(userId!, months),
    onMutate: async (months) => {
      await queryClient.cancelQueries({ queryKey });
      const before = queryClient.getQueryData<AutoArchiveMonths>(queryKey);
      queryClient.setQueryData(queryKey, months);
      return before;
    },
    onError: (error, _months, before) => {
      queryClient.setQueryData(queryKey, before);
      toastError(toast, i18n.t("settings:dataControls.autoArchiveFailed"), error);
    },
  });

  return { months: query.data, saving: save.isPending, change: (months: AutoArchiveMonths) => save.mutate(months) };
}
