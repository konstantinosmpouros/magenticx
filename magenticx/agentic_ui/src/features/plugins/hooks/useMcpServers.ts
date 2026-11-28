import { useCallback, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { getMcpServers, installMcpServer, removeMcpServer } from "@/shared/lib/api";
import { toast } from "@/shared/hooks/use-toast";
import { toastError } from "@/shared/lib/toast";
import type { McpServer, McpServersResponse } from "@/shared/lib/types";
import { withServerInstalled } from "@/features/plugins/lib/mcpServers";

/** The query key of the user's MCP server list (Plugins → MCP servers). */
export const mcpServersKey = (userId: string | null) => ["plugins", "mcp-servers", userId] as const;

/**
 * The MCP servers the platform offers, and Install / Remove for each (plan 39).
 *
 * The list is one TanStack query per user. An install or a remove is written
 * optimistically — the card flips at once — then replaced by the refreshed list
 * the bridge answers with, or rolled back with a toast if the write fails.
 *
 * Two writes can be in flight at once (different servers). The answer to the
 * first is the server's list from *before* the second landed, so the intent of
 * every write still in flight is laid back over each list that arrives; without
 * that, the second card would flip back until its own answer came.
 */
export function useMcpServers(userId: string | null) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: mcpServersKey(userId),
    queryFn: () => getMcpServers(userId as string),
    enabled: Boolean(userId),
  });

  // Synchronous mirrors: a double click must not send two writes, and a list
  // arriving mid-flight must see every pending intent, whatever has rendered.
  const pendingRef = useRef<Map<string, boolean>>(new Map());
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());

  const syncBusy = useCallback(() => setBusyIds(new Set(pendingRef.current.keys())), []);

  const withPending = useCallback((response: McpServersResponse): McpServersResponse => {
    let next = response;
    for (const [serverId, installed] of pendingRef.current) {
      next = withServerInstalled(next, serverId, installed);
    }
    return next;
  }, []);

  const setInstalled = useCallback(
    async (server: McpServer, installed: boolean) => {
      if (!userId || pendingRef.current.has(server.id)) return;
      const queryKey = mcpServersKey(userId);
      pendingRef.current.set(server.id, installed);
      syncBusy();
      // A refetch landing now would overwrite the optimistic flip with stale data.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<McpServersResponse>(queryKey, (prev) =>
        prev ? withServerInstalled(prev, server.id, installed) : prev,
      );
      try {
        const next = installed
          ? await installMcpServer(userId, server.id)
          : await removeMcpServer(userId, server.id);
        pendingRef.current.delete(server.id);
        queryClient.setQueryData<McpServersResponse>(queryKey, withPending(next));
      } catch (error) {
        pendingRef.current.delete(server.id);
        // Undo only this server, against whatever the list holds now.
        queryClient.setQueryData<McpServersResponse>(queryKey, (prev) =>
          prev ? withServerInstalled(prev, server.id, !installed) : prev,
        );
        toastError(
          toast,
          installed ? `Could not install ${server.name}` : `Could not remove ${server.name}`,
          error,
        );
      } finally {
        syncBusy();
      }
    },
    [userId, queryClient, syncBusy, withPending],
  );

  const install = useCallback((server: McpServer) => setInstalled(server, true), [setInstalled]);
  const remove = useCallback((server: McpServer) => setInstalled(server, false), [setInstalled]);
  const isBusy = useCallback((serverId: string) => busyIds.has(serverId), [busyIds]);
  const { refetch } = query;
  const retry = useCallback(() => void refetch(), [refetch]);

  return {
    /** The list, once loaded (also while a refetch runs). */
    data: query.data ?? null,
    /** True only for the first load — later refetches keep the list on screen. */
    loading: Boolean(userId) && query.isPending,
    error: query.error ? query.error.message || "Could not load the MCP servers." : null,
    retry,
    install,
    remove,
    isBusy,
  };
}
