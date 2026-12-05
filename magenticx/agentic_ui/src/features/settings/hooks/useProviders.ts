import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { removeProvider, saveProviderKey, setProviderEnabled, testProvider } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { Provider, ProviderState } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";
import {
  providersKey,
  useInvalidateProviderData,
  useProviderList,
} from "@/shared/hooks/useProviderData";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { windowKnownClosed } from "@/features/settings/lib/providerRows";
import { providerRejectionMessage } from "@/shared/lib/providers";

/**
 * What a key save came to, for the form: close it, or say the provider refused
 * the key — in the provider's own words when it gave any.
 */
export type SaveKeyOutcome =
  | { kind: "saved" | "cancelled" | "failed" }
  | { kind: "rejected"; providerMessage: string | null };

const isKeyRejected = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 422 && error.detailObject?.code === "provider_key_rejected";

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
  // A synchronous mirror, so a double click never sends two writes for one provider.
  const busyRef = useRef<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  const setList = useCallback(
    (update: (prev: Provider[]) => Provider[]) =>
      queryClient.setQueryData<Provider[]>(providersKey(userId), (prev) => (prev ? update(prev) : prev)),
    [queryClient, userId],
  );
  const put = useCallback(
    (saved: Provider) => setList((prev) => prev.map((item) => (item.id === saved.id ? saved : item))),
    [setList],
  );

  const withBusy = useCallback(async <T,>(id: string, work: () => Promise<T>): Promise<T | undefined> => {
    if (busyRef.current.has(id)) return undefined;
    busyRef.current.add(id);
    setBusyIds(new Set(busyRef.current));
    try {
      return await work();
    } finally {
      busyRef.current.delete(id);
      setBusyIds(new Set(busyRef.current));
    }
  }, []);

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
            title: `${provider.name} key saved`,
            description:
              saved.state === "configured"
                ? `${provider.name} could not be reached to test it. Try Test in a moment.`
                : saved.state === "active"
                  ? "Tested and turned on: its models are ready to pick."
                  : "Tested. Turn it on to use its models.",
          });
          return { kind: "saved" };
        } catch (error) {
          if (isQuietPopupOutcome(error)) return { kind: "cancelled" };
          if (isKeyRejected(error)) return { kind: "rejected", providerMessage: providerRejectionMessage(error) };
          toastError(toast, `Could not save the ${provider.name} key`, error);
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
                ? `${provider.name} rejected the key`
                : saved.state === "configured"
                  ? `${provider.name} could not be reached`
                  : `${provider.name} works`,
            description:
              saved.state === "broken"
                ? "Replace the key to use its models again."
                : saved.state === "configured"
                  ? "The key is kept. Try again in a moment."
                  : `${saved.modelCount} model${saved.modelCount === 1 ? "" : "s"} to pick from.`,
            ...(saved.state === "broken" ? { variant: "destructive" as const } : {}),
          });
        } catch (error) {
          toastError(toast, `Could not test ${provider.name}`, error);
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
          toastError(toast, `Could not turn ${provider.name} ${enabled ? "on" : "off"}`, error);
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
        toastError(toast, `Could not remove ${provider.name}`, error);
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
      toast({ title: `${provider.name} removed`, description: "Its key is deleted and its models stop working." });
      void invalidate();
      return true;
    },
    [userId, query.data, stepUp, setList, invalidate],
  );

  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);
  const isBusy = useCallback((id: string) => busyIds.has(id), [busyIds]);

  return {
    providers: query.data ?? null,
    /** True only for the first load; a refetch keeps the list on screen. */
    loading: Boolean(userId) && query.isPending,
    error: query.error ? query.error.message || "Could not load your providers." : null,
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
