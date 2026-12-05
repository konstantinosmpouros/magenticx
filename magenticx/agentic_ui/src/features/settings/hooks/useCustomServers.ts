import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  createCustomServer,
  removeCustomServer,
  setCustomServerModelContext,
  updateCustomServer,
} from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { customServerId, providerRejectionMessage } from "@/shared/lib/providers";
import { toastError } from "@/shared/lib/toast";
import type { CustomServerCreate, CustomServerUpdate, Provider } from "@/shared/lib/types";
import { toast } from "@/shared/hooks/use-toast";
import { providersKey, useInvalidateProviderData } from "@/shared/hooks/useProviderData";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { windowKnownClosed } from "@/features/settings/lib/providerRows";

/** The form field a refusal belongs to, so the dialog can show it there. */
export type CustomServerField = "name" | "baseUrl" | "apiKey";

/** What an add or an edit came to, for the dialog: close it, show an error in a field, or stay quiet. */
export type CustomServerOutcome =
  | { kind: "saved"; provider: Provider }
  | { kind: "invalid"; field: CustomServerField | null; message: string; providerMessage?: string | null }
  | { kind: "cancelled" };

/** The bridge's refusal code → the field it is about (plan 47 §3.12's codes). */
const FIELD_OF_CODE: Record<string, CustomServerField> = {
  custom_server_url_invalid: "baseUrl",
  custom_server_name_taken: "name",
  provider_key_rejected: "apiKey",
};

const DEFAULT_MESSAGES: Record<CustomServerField, string> = {
  baseUrl: "This address can't be used. Use a public https:// address.",
  name: "You already have a server with this name.",
  apiKey: "The server rejected this key. Nothing was saved: check it and try again.",
};

/** A refusal the form shows in place (a bad URL, a taken name, a rejected key, the limit), or null. */
function invalidOutcome(error: unknown): CustomServerOutcome | null {
  if (!(error instanceof ApiError)) return null;
  const code = typeof error.detailObject?.code === "string" ? error.detailObject.code : "";
  const field = FIELD_OF_CODE[code];
  if (error.status === 422 && field) {
    if (field === "apiKey") {
      // Our sentence, and under it the server's own words when it gave any.
      return { kind: "invalid", field, message: DEFAULT_MESSAGES.apiKey, providerMessage: providerRejectionMessage(error) };
    }
    const message = typeof error.detailObject?.message === "string" ? error.detailObject.message : "";
    return { kind: "invalid", field, message: message || DEFAULT_MESSAGES[field] };
  }
  if (error.status === 409 && code === "custom_server_limit") {
    return { kind: "invalid", field: null, message: error.message };
  }
  return null;
}

/**
 * Settings → Providers → Custom servers (plan 47 §3.12): add, edit and
 * remove the user's own OpenAI-compatible servers, and enter the context
 * window of a model the server does not describe. Testing a server, turning
 * it on or off and its key go through `useProviders`, like any provider.
 *
 * Fresh sign-in (`useStepUp`): adding a server with a key, moving a server
 * that has a key to another address (the key would go there), and removing
 * one. A name change and a context window need none. The key typed into the
 * add form is held only by the form and by the one request that sends it.
 */
export function useCustomServers(userId: string | null, providers: readonly Provider[]) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateProviderData(userId);
  const stepUp = useStepUp();
  // A synchronous mirror, so a double submit never sends two writes.
  const busyRef = useRef<Set<string>>(new Set());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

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

  /** Add a server; the bridge tests it at once. */
  const create = useCallback(
    async (server: CustomServerCreate): Promise<CustomServerOutcome> => {
      if (!userId) return { kind: "cancelled" };
      const withKey = Boolean(server.apiKey);
      const required = withKey && windowKnownClosed(providers);
      const outcome = await withBusy("new", async (): Promise<CustomServerOutcome> => {
        try {
          const saved = withKey
            ? await stepUp.run(() => createCustomServer(userId, server), { required })
            : await createCustomServer(userId, server);
          put(saved);
          toast({
            title: `${saved.name} added`,
            description:
              saved.state === "configured"
                ? "It could not be reached to test it. Try Test in a moment."
                : saved.state === "active"
                  ? `Tested and turned on: ${saved.modelCount} model${saved.modelCount === 1 ? "" : "s"} ready to pick.`
                  : `${saved.modelCount} model${saved.modelCount === 1 ? "" : "s"}. Turn it on to use them.`,
          });
          return { kind: "saved", provider: saved };
        } catch (error) {
          if (isQuietPopupOutcome(error)) return { kind: "cancelled" };
          const invalid = invalidOutcome(error);
          if (invalid) return invalid;
          toastError(toast, "Could not add the server", error);
          return { kind: "invalid", field: null, message: "" };
        }
      });
      void invalidate();
      return outcome ?? { kind: "cancelled" };
    },
    [userId, providers, withBusy, stepUp, put, invalidate],
  );

  /** Rename a server or move it to another address (re-tested, and off until turned on again). */
  const update = useCallback(
    async (provider: Provider, change: CustomServerUpdate): Promise<CustomServerOutcome> => {
      if (!userId) return { kind: "cancelled" };
      const moving = change.baseUrl !== undefined && change.baseUrl !== provider.baseUrl;
      const required = moving && provider.needsKey && windowKnownClosed(providers);
      const outcome = await withBusy(provider.id, async (): Promise<CustomServerOutcome> => {
        try {
          const saved = await stepUp.run(() => updateCustomServer(userId, customServerId(provider.id), change), {
            required,
          });
          put(saved);
          toast({
            title: `${saved.name} saved`,
            description: moving
              ? saved.state === "configured"
                ? "The new address could not be reached to test it."
                : "Tested at its new address. Turn it on to use its models."
              : undefined,
          });
          return { kind: "saved", provider: saved };
        } catch (error) {
          if (isQuietPopupOutcome(error)) return { kind: "cancelled" };
          const invalid = invalidOutcome(error);
          if (invalid) return invalid;
          toastError(toast, `Could not save ${provider.name}`, error);
          return { kind: "invalid", field: null, message: "" };
        }
      });
      void invalidate();
      return outcome ?? { kind: "cancelled" };
    },
    [userId, providers, withBusy, stepUp, put, invalidate],
  );

  /** Enter (or clear, with null) one model's context window. True once saved. */
  const setContextWindow = useCallback(
    async (provider: Provider, model: string, contextWindow: number | null): Promise<boolean> => {
      if (!userId) return false;
      const done = await withBusy(`${provider.id}#${model}`, async () => {
        try {
          put(await setCustomServerModelContext(userId, customServerId(provider.id), model, contextWindow));
          return true;
        } catch (error) {
          toastError(toast, `Could not save the context window of ${model}`, error);
          return false;
        }
      });
      void invalidate();
      return done ?? false;
    },
    [userId, withBusy, put, invalidate],
  );

  /**
   * Remove a server and its key. True once removed; false when the sign-in
   * was cancelled. Throws on failure so the confirmation stays open.
   */
  const remove = useCallback(
    async (provider: Provider): Promise<boolean> => {
      if (!userId) return false;
      const required = windowKnownClosed(providers);
      try {
        await stepUp.run(() => removeCustomServer(userId, customServerId(provider.id)), { required });
      } catch (error) {
        if (isQuietPopupOutcome(error)) return false;
        toastError(toast, `Could not remove ${provider.name}`, error);
        throw error;
      }
      setList((prev) => prev.filter((item) => item.id !== provider.id));
      toast({ title: `${provider.name} removed`, description: "Its key is deleted and its models stop working." });
      void invalidate();
      return true;
    },
    [userId, providers, stepUp, setList, invalidate],
  );

  const isBusy = useCallback((id: string) => busyIds.has(id), [busyIds]);

  return {
    create,
    update,
    setContextWindow,
    remove,
    isBusy,
    /** The fresh sign-in a write started, while it waits (for the notice and its Cancel). */
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
