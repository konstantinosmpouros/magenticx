import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getSignInMethods, removeSignInMethod, startSignInLink } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import { toast } from "@/shared/hooks/use-toast";

/** One query per user, so switching accounts never shows the previous one's methods. */
export const signInMethodsKey = (userId: string | null) => ["auth", "identities", userId] as const;

// Only http(s) leaves the app: the URL comes from our own bridge, but a value
// that is not a web address is never handed to the browser (fail closed).
function isWebUrl(raw: string): boolean {
  try {
    const url = new URL(raw, window.location.origin);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Settings → Security → Sign-in methods: the ways this account can sign in,
 * and the two writes on them.
 *
 * Link is a full-page trip: the bridge returns the provider's authorize URL,
 * the browser goes there, and the callback lands back on `/?link=…`
 * (`useSignInLinkReturn` reads it). Remove asks the bridge and refreshes the
 * list. A 404 on the list is an older bridge without the feature: the card is
 * then hidden rather than shown as an error.
 */
export function useSignInMethods(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: signInMethodsKey(userId),
    queryFn: getSignInMethods,
    enabled: Boolean(userId),
    staleTime: 30_000,
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });
  // The provider being handed to; it stays set while the page unloads.
  const [linking, setLinking] = useState<string | null>(null);

  const unsupported = query.error instanceof ApiError && query.error.status === 404;

  // Back from the provider restores this page from the back-forward cache,
  // frozen mid-hand-off: re-arm the Link chips, or the one clicked keeps
  // spinning and the others stay disabled.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setLinking(null);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  const link = useCallback(async (provider: string, label: string) => {
    setLinking(provider);
    try {
      const url = await startSignInLink(provider);
      if (!isWebUrl(url)) throw new Error(i18n.t("common:errors.api.failedLinkSignInMethod"));
      window.location.assign(url);
    } catch (error) {
      setLinking(null);
      toastError(toast, i18n.t("settings:security.methods.linkStartFailed", { label }), error);
    }
  }, []);

  /** Rethrows on failure so the confirmation stays open for a retry. */
  const remove = useCallback(
    async (id: string) => {
      try {
        await removeSignInMethod(id);
      } catch (error) {
        toastError(toast, i18n.t("settings:security.methods.removeFailed"), error);
        throw error;
      }
      toast({ title: i18n.t("settings:security.methods.removed") });
      await queryClient.invalidateQueries({ queryKey: signInMethodsKey(userId) });
    },
    [queryClient, userId],
  );

  return {
    data: query.data ?? null,
    loading: query.isPending && Boolean(userId),
    error: query.isError && !unsupported,
    unsupported,
    retry: () => void query.refetch(),
    linking,
    link,
    remove,
  };
}
