import { useCallback } from "react";

import { useMcpServerList } from "@/shared/hooks/useMcpServerList";
import { useSessionUserId } from "@/shared/hooks/useSessionUserId";
import { findMcpToolOrigin, type McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";

/**
 * Names the MCP server behind a tool call, from the user's server list (the
 * same cached query Plugins → MCP servers uses). Until the list loads, or for
 * a guest, every lookup is null and cards keep their generic look.
 */
export function useMcpToolOrigins(): McpToolOriginOf {
  const userId = useSessionUserId();
  const { data } = useMcpServerList(userId);
  return useCallback((name: string) => findMcpToolOrigin(name, data), [data]);
}
