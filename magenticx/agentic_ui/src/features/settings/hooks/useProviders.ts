import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { removeProvider, saveProviderKey, setProviderEnabled, testProvider } from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { isProviderKeyRejected, providerRejectionMessage } from "@/shared/lib/providers";
import { toastError } from "@/shared/lib/toast";
import type { Provider, ProviderState } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";
import { providersKey, useInvalidateProviderData, useProviderList } from "@/shared/hooks/useProviderData";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { useBusyIds } from "@/features/settings/hooks/useBusyIds";
import { useProviderListCache } from "@/features/settings/hooks/useProviderListCache";
import {
  providerRemovedDescription,
  windowKnownClosed,
} from "@/features/settings/lib/providerRows";

/**
 * What a key save came to, for the form: close it, or say the provider refused
 * the key — in the provider's own words when it gave any.
 */
export type SaveKeyOutcome =
  | { kind: "saved" | "cancelled" | "failed" }
  | { kind: "rejected"; providerMessage: string | null };

/**
 * Settings → Providers (plan 47 §3.2): the user's providers and every
 * write on them. Save and Remove need the fresh Microsoft sign-in (plan 46's
 * window, through `useStepUp`); Test and on/off do not, and turning off is
 * optimistic so it is never slowed down.
 *
 * Nothing here holds a key: `saveKey` takes it from the form for the one
 * request and drops it; the list only ever has the bridge's hint.
 */
export function useProviders(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useProviderList(userId);
  const invalidate = useInvalidateProviderData(userId);
  const stepUp = useStepUp();
  const { withBusy, isBusy } = useBusyIds();
  const { setList, put } = useProviderListCache(userId);

  /**
   * Save or replace a key; the bridge tests it at once and turns a key that
   * passes on. `workspaceId` (Anthropic only) goes with it; null clears it.
   */
  const saveKey = useCallback(
    async (provider: Provider, apiKey: string, workspaceId?: string | null): Promise<SaveKeyOutcome> => {
      if (!userId) return { kind: "failed" };
      const required = windowKnownClosed(query.data ?? []);
      const outcome = await withBusy(provider.id, async (): Promise<SaveKeyOutcome> => {
        try {
          const saved = await stepUp.run(
            () =>
              workspaceId === undefined
                ? saveProviderKey(userId, provider.id, apiKey)
                : saveProviderKey(userId, provider.id, apiKey, workspaceId),
            { required },
          );
          put(saved);
          toast({
            title: i18n.t("settings:providers.toast.keySaved", { name: provider.name }),
            description:
              saved.state === "configured"
                ? i18n.t("settings:providers.toast.keySavedUnreachable", { name: provider.name })
                : saved.state === "active"
                  ? i18n.t("settings:providers.toast.keySavedActive")
                  : i18n.t("settings:providers.toast.keySavedTested"),
          });
          return { kind: "saved" };
        } catch (error) {
          if (isQuietPopupOutcome(error)) return { kind: "cancelled" };
          if (isProviderKeyRejected(error)) return { kind: "rejected", providerMessage: providerRejectionMessage(error) };
          toastError(toast, i18n.t("settings:providers.toast.keySaveFailed", { name: provider.name }), error);
          return { kind: "failed" };
        }
      });
      // Also the embedding model: the bridge picks one when a provider turns on.
      void invalidate();
      return outcome ?? { kind: "failed" };
    },
    [userId, query.data, withBusy, stepUp, put, invalidate],
  );

  /** Run the test call again; the row shows the new state. */
  const test = useCallback(
    async (provider: Provider) => {
      if (!userId) return;
      await withBusy(provider.id, async () => {
        try {
          const saved = await testProvider(userId, provider.id);
          put(saved);
          toast({
            title:
              saved.state === "broken"
                ? i18n.t("settings:providers.toast.testRejected", { name: provider.name })
                : saved.state === "configured"
                  ? i18n.t("settings:providers.toast.testUnreachable", { name: provider.name })
                  : i18n.t("settings:providers.toast.testWorks", { name: provider.name }),
            description:
              saved.state === "broken"
                ? i18n.t("settings:providers.toast.testRejectedBody")
                : saved.state === "configured"
                  ? i18n.t("settings:providers.toast.testUnreachableBody")
                  : i18n.t("settings:providers.toast.testWorksBody", { count: saved.modelCount }),
            ...(saved.state === "broken" ? { variant: "destructive" as const } : {}),
          });
        } catch (error) {
          toastError(toast, i18n.t("settings:providers.toast.testFailed", { name: provider.name }), error);
        }
      });
      void invalidate();
    },
    [userId, withBusy, put, invalidate],
  );

  /** On or off; optimistic, rolled back with a toast. Off never waits for a sign-in. */
  const setEnabled = useCallback(
    async (provider: Provider, enabled: boolean) => {
      if (!userId) return;
      const before: ProviderState = provider.state;
      await withBusy(provider.id, async () => {
        await queryClient.cancelQueries({ queryKey: providersKey(userId) });
        setList((prev) =>
          prev.map((item) =>
            item.id === provider.id ? { ...item, state: enabled ? "active" : "inactive" } : item,
          ),
        );
        try {
          put(await setProviderEnabled(userId, provider.id, enabled));
        } catch (error) {
          setList((prev) => prev.map((item) => (item.id === provider.id ? { ...item, state: before } : item)));
          toastError(
            toast,
            enabled
              ? i18n.t("settings:providers.toast.turnOnFailed", { name: provider.name })
              : i18n.t("settings:providers.toast.turnOffFailed", { name: provider.name }),
            error,
          );
        }
      });
      void invalidate();
    },
    [userId, withBusy, queryClient, setList, put, invalidate],
  );

  /**
   * Remove the key and the row. True once removed; false when the sign-in was
   * cancelled. Throws on failure so the confirmation stays open for another try.
   */
  const remove = useCallback(
    async (provider: Provider): Promise<boolean> => {
      if (!userId) return false;
      const required = windowKnownClosed(query.data ?? []);
      try {
        await stepUp.run(() => removeProvider(userId, provider.id), { required });
      } catch (error) {
        if (isQuietPopupOutcome(error)) return false;
        toastError(toast, i18n.t("settings:providers.toast.removeFailed", { name: provider.name }), error);
        throw error;
      }
      setList((prev) =>
        prev.map((item) =>
          item.id === provider.id
            ? {
                ...item,
                state: "not_configured",
                brokenReason: null,
                validatedAt: null,
                lastCheckedAt: null,
                modelCount: 0,
                keyHint: null,
                createdAt: null,
              }
            : item,
        ),
      );
      toast({
        title: i18n.t("settings:providers.toast.removed", { name: provider.name }),
        description: providerRemovedDescription(),
      });
      void invalidate();
      return true;
    },
    [userId, query.data, stepUp, setList, invalidate],
  );

  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    providers: query.data ?? null,
    /** True only for the first load; a refetch keeps the list on screen. */
    loading: Boolean(userId) && query.isPending,
    error: query.error ? query.error.message || i18n.t("settings:providers.toast.loadFailed") : null,
    retry,
    saveKey,
    test,
    setEnabled,
    remove,
    isBusy,
    /** The fresh sign-in a key write started, while it waits (for the notice and its Cancel). */
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
