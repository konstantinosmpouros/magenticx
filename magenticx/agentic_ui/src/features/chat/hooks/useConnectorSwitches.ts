import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { updateMcpServer } from "@/shared/lib/api";
import { isConnectorSignedIn } from "@/shared/lib/connectors";
import { mcpServersKey, useMcpServerList } from "@/shared/hooks/useMcpServerList";
import type { ConnectorSwitch, McpServersResponse } from "@/shared/lib/types";

export type ConnectorSwitches = {
  connectors: ConnectorSwitch[];
  toggle: (serverId: string) => void;
};

/**
 * The user's connectors for the composer's "+" menu (plan 53), each with the
 * one switch it has: the same as on its page in Plugins, so off here is off
 * for every agent and every chat. It shows at once and is saved behind it; a
 * failed save puts it back.
 */
export function useConnectorSwitches(userId: string | null, onError: (error: unknown) => void): ConnectorSwitches {
  const queryClient = useQueryClient();
  const { data } = useMcpServerList(userId);

  const toggle = useCallback(
    (serverId: string) => {
      const key = mcpServersKey(userId);
      const server = queryClient.getQueryData<McpServersResponse>(key)?.servers.find((row) => row.id === serverId);
      if (!userId || !server) return;
      const show = (enabled: boolean) =>
        queryClient.setQueryData<McpServersResponse>(
          key,
          (list) => list && { ...list, servers: list.servers.map((row) => (row.id === serverId ? { ...row, enabled } : row)) },
        );
      const next = !server.enabled;
      show(next);
      updateMcpServer(userId, serverId, { enabled: next }).catch((error: unknown) => {
        show(!next);
        onError(error);
      });
    },
    [onError, queryClient, userId],
  );

  const connectors = useMemo(
    () =>
      (data?.servers ?? [])
        .filter(isConnectorSignedIn)
        .map((server) => ({ id: server.id, name: server.name, logoHost: server.logoHost, on: server.enabled })),
    [data],
  );
  return { connectors, toggle };
}
