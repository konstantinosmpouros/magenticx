import { useQuery } from "@tanstack/react-query";

import { getMcpServers } from "@/shared/lib/api";

/** The query key of the user's MCP servers (Plugins → MCP servers). */
export const mcpServersKey = (userId: string | null) => ["plugins", "mcp-servers", userId] as const;

/**
 * The user's MCP servers and the vendor catalogue, as one TanStack query per
 * user. Shared because two features read it: Plugins → MCP servers edits the
 * list (`useMcpServers`), and the chat names the server behind an MCP tool
 * call (`useMcpToolOrigins`). One key means one request and one cache, and an
 * edit in Plugins reaches the chat at once.
 */
export function useMcpServerList(userId: string | null) {
  return useQuery({
    queryKey: mcpServersKey(userId),
    queryFn: () => getMcpServers(userId as string),
    enabled: Boolean(userId),
  });
}
