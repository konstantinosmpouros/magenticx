import { useCallback, useRef, useState } from "react";
import { i18n } from "@/shared/lib/i18n";
import { useQueryClient } from "@tanstack/react-query";

import { deleteMcpServer, testMcpServer, updateMcpServer } from "@/shared/lib/api";
import { mcpServersKey, useMcpServerList } from "@/shared/hooks/useMcpServerList";
import { toast } from "@/shared/hooks/use-toast";
import { useStepUp } from "@/shared/hooks/useStepUp";
import { isQuietPopupOutcome } from "@/shared/lib/popupAuth";
import { toastError } from "@/shared/lib/toast";
import type { ConnectorAccess, McpServer, McpServersResponse, McpTestResult } from "@/shared/lib/types";
import {
  holdsSecret,
  withServer,
  withServerPatch,
  withoutServer,
} from "@/features/plugins/lib/mcpServers";

/** The query key of the user's `mcp.json` view. */
export const mcpConfigKey = (userId: string | null) => ["plugins", "mcp-config", userId] as const;

type Flag = "enabled";

/**
 * The user's MCP servers and the writes on a saved server (plan 46): on/off
 * (optimistic, rolled back with a toast), accept a tool change,
 * test again, remove (behind the fresh sign-in when it holds a key).
 *
 * The list is one TanStack query per user. It never holds a secret value:
 * the bridge sends at most a 4-character hint. Any write that may have changed
 * what the `mcp.json` view shows invalidates that query too.
 *
 * Two flag writes can be in flight at once (different servers). A
 * reply is the server as it was saved by that write; the intent of every write
 * still in flight is laid back over it, so a second switch never flips back
 * until its own reply lands.
 */
export function useMcpServers(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useMcpServerList(userId);
  const stepUp = useStepUp();

  // Synchronous mirrors: a double click must not send two writes, and a reply
  // arriving mid-flight must see every pending intent, whatever has rendered.
  const pendingRef = useRef<Map<string, Partial<Record<Flag, boolean>>>>(new Map());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef<Set<string>>(new Set());
  const syncBusy = useCallback(
    () => setBusyIds(new Set([...pendingRef.current.keys(), ...busyRef.current])),
    [],
  );

  const setList = useCallback(
    (update: (prev: McpServersResponse) => McpServersResponse) =>
      queryClient.setQueryData<McpServersResponse>(mcpServersKey(userId), (prev) =>
        prev ? update(prev) : prev,
      ),
    [queryClient, userId],
  );

  /** Refetch the list and the JSON view: a write changed what the bridge knows. */
  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: mcpServersKey(userId) }),
      queryClient.invalidateQueries({ queryKey: mcpConfigKey(userId) }),
    ]);
  }, [queryClient, userId]);

  const setFlag = useCallback(
    async (server: McpServer, flag: Flag, value: boolean) => {
      if (!userId) return;
      const pending = pendingRef.current.get(server.id) ?? {};
      if (flag in pending) return;
      pendingRef.current.set(server.id, { ...pending, [flag]: value });
      syncBusy();
      await queryClient.cancelQueries({ queryKey: mcpServersKey(userId) });
      setList((prev) => withServerPatch(prev, server.id, { [flag]: value }));
      try {
        const saved = await updateMcpServer(userId, server.id, { [flag]: value });
        const rest = { ...(pendingRef.current.get(server.id) ?? {}) };
        delete rest[flag];
        if (Object.keys(rest).length) pendingRef.current.set(server.id, rest);
        else pendingRef.current.delete(server.id);
        setList((prev) => withServer(prev, { ...saved, ...rest }));
      } catch (error) {
        const rest = { ...(pendingRef.current.get(server.id) ?? {}) };
        delete rest[flag];
        if (Object.keys(rest).length) pendingRef.current.set(server.id, rest);
        else pendingRef.current.delete(server.id);
        // Undo only this flag, against whatever the list holds now.
        setList((prev) => withServerPatch(prev, server.id, { [flag]: !value }));
        toastError(
          toast,
          value
            ? i18n.t("plugins:toasts.turnOnFailed", { name: server.name })
            : i18n.t("plugins:toasts.turnOffFailed", { name: server.name }),
          error,
        );
      } finally {
        syncBusy();
      }
    },
    [userId, queryClient, setList, syncBusy],
  );

  /** Run one non-optimistic write on a server, marking it busy meanwhile. */
  const withBusy = useCallback(
    async <T,>(serverId: string, work: () => Promise<T>): Promise<T | undefined> => {
      if (busyRef.current.has(serverId)) return undefined;
      busyRef.current.add(serverId);
      syncBusy();
      try {
        return await work();
      } finally {
        busyRef.current.delete(serverId);
        syncBusy();
      }
    },
    [syncBusy],
  );

  const acceptToolChange = useCallback(
    async (server: McpServer) => {
      if (!userId) return;
      await withBusy(server.id, async () => {
        try {
          const saved = await updateMcpServer(userId, server.id, { acceptToolChange: true });
          setList((prev) => withServer(prev, saved));
          toast({
            title: i18n.t("plugins:toasts.toolsAccepted", { name: server.name }),
            description: i18n.t("plugins:toasts.toolsAcceptedBody"),
          });
        } catch (error) {
          toastError(toast, i18n.t("plugins:toasts.acceptFailed", { name: server.name }), error);
        }
      });
    },
    [userId, withBusy, setList],
  );

  /** What a connector may be used for, where that is ours to keep: its tools change with it, so the saved server is shown. */
  const setAccess = useCallback(
    async (server: McpServer, access: ConnectorAccess) => {
      if (!userId) return;
      await withBusy(server.id, async () => {
        try {
          const saved = await updateMcpServer(userId, server.id, { access });
          setList((prev) => withServer(prev, saved));
        } catch (error) {
          toastError(toast, i18n.t("plugins:toasts.accessChangeFailed", { name: server.name }), error);
        }
      });
    },
    [userId, withBusy, setList],
  );

  /** Test a saved server again; the list is refetched for its new health and tools. */
  const test = useCallback(
    async (server: McpServer): Promise<McpTestResult | null> => {
      if (!userId) return null;
      const result = await withBusy(server.id, async () => {
        try {
          return await testMcpServer(userId, server.id);
        } catch (error) {
          toastError(toast, i18n.t("plugins:toasts.testFailed", { name: server.name }), error);
          return null;
        }
      });
      void refresh();
      return result ?? null;
    },
    [userId, withBusy, refresh],
  );

  /**
   * Remove a server with its keys and per-agent choices. True once removed;
   * false when the sign-in was cancelled. Throws on failure so the
   * confirmation dialog stays open for another try.
   */
  const remove = useCallback(
    async (server: McpServer): Promise<boolean> => {
      if (!userId) return false;
      const secretsWindow = query.data?.secretsWindow ?? false;
      try {
        await stepUp.run(() => deleteMcpServer(userId, server.id), {
          required: holdsSecret(server) && !secretsWindow,
        });
      } catch (error) {
        if (isQuietPopupOutcome(error)) return false;
        toastError(toast, i18n.t("plugins:toasts.removeFailed", { name: server.name }), error);
        throw error;
      }
      setList((prev) => withoutServer(prev, server));
      toast({ title: i18n.t("plugins:toasts.removed", { name: server.name }) });
      void refresh();
      return true;
    },
    [userId, query.data?.secretsWindow, stepUp, setList, refresh],
  );

  const setEnabled = useCallback(
    (server: McpServer, enabled: boolean) => setFlag(server, "enabled", enabled),
    [setFlag],
  );

  // Per-tool switches (plan 51): each flip shows at once, and the server's
  // writes go one after another, each sending the whole off-list as it stands
  // when it leaves, so quick flips never undo one another. Only the last
  // reply of a run is laid over the list; a failure restores the list the
  // run started from.
  const toolWrites = useRef<Map<string, { chain: Promise<void>; queued: number; before: string[] }>>(new Map());
  const setToolEnabled = useCallback(
    (server: McpServer, toolNames: string | readonly string[], on: boolean) => {
      if (!userId) return;
      const disabledOf = (list: McpServersResponse | undefined) =>
        list?.servers.find((row) => row.id === server.id)?.disabledTools ?? server.disabledTools;
      const current = disabledOf(queryClient.getQueryData<McpServersResponse>(mcpServersKey(userId)));
      const names = typeof toolNames === "string" ? [toolNames] : toolNames;
      const next = on ? current.filter((name) => !names.includes(name)) : [...new Set([...current, ...names])];
      const entry = toolWrites.current.get(server.id) ?? { chain: Promise.resolve(), queued: 0, before: current };
      if (entry.queued === 0) entry.before = current;
      entry.queued += 1;
      setList((prev) => withServerPatch(prev, server.id, { disabledTools: next }));
      entry.chain = entry.chain.then(async () => {
        const list = disabledOf(queryClient.getQueryData<McpServersResponse>(mcpServersKey(userId)));
        try {
          const saved = await updateMcpServer(userId, server.id, { disabledTools: list });
          if (entry.queued === 1) setList((prev) => withServer(prev, saved));
        } catch (error) {
          setList((prev) => withServerPatch(prev, server.id, { disabledTools: entry.before }));
          toastError(toast, i18n.t("plugins:toasts.toolsChangeFailed", { name: server.name }), error);
        } finally {
          entry.queued -= 1;
          if (entry.queued === 0) toolWrites.current.delete(server.id);
        }
      });
      toolWrites.current.set(server.id, entry);
    },
    [userId, queryClient, setList],
  );
  /** Put a server the bridge just answered with into the list (after an add or an edit). */
  const upsert = useCallback(
    (server: McpServer) => {
      setList((prev) => withServer(prev, server));
      void refresh();
    },
    [setList, refresh],
  );
  const isBusy = useCallback((serverId: string) => busyIds.has(serverId), [busyIds]);
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    /** The list, once loaded (also while a refetch runs). */
    data: query.data ?? null,
    /** True only for the first load — later refetches keep the list on screen. */
    loading: Boolean(userId) && query.isPending,
    error: query.error ? query.error.message || i18n.t("plugins:errors.loadServers") : null,
    retry,
    refresh,
    setEnabled,
    setToolEnabled,
    setAccess,
    acceptToolChange,
    test,
    remove,
    upsert,
    isBusy,
    /** The fresh sign-in a remove started, while it waits (for the notice and its Cancel). */
    stepUp: { pending: stepUp.pending, cancel: stepUp.cancel },
  };
}
