import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import type { Provider } from "@/shared/lib/types";
import { providersKey } from "@/shared/hooks/useProviderData";

/**
 * Writes into the cached provider list, so a row shows what the bridge
 * answered at once, before the refetch that follows every write. `put`
 * replaces the provider with its id, or appends it (a custom server just
 * added). Nothing is written before the list has loaded.
 */
export function useProviderListCache(userId: string | null) {
  const queryClient = useQueryClient();

  const setList = useCallback(
    (update: (prev: Provider[]) => Provider[]) =>
      queryClient.setQueryData<Provider[]>(providersKey(userId), (prev) => (prev ? update(prev) : prev)),
    [queryClient, userId],
  );

  const put = useCallback(
    (saved: Provider) =>
      setList((prev) =>
        prev.some((item) => item.id === saved.id)
          ? prev.map((item) => (item.id === saved.id ? saved : item))
          : [...prev, saved],
      ),
    [setList],
  );

  return { setList, put };
}
