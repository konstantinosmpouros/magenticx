import type { McpServer, McpServerTool, McpServersResponse } from "@/shared/lib/types";

/**
 * Pure helpers for the Plugins page's MCP servers tab: a server card's counts,
 * and the optimistic install / remove applied to the cached list.
 */

/** A server's tools by what they do — the small Read / Change / Destructive counts on its card. */
export type McpCategoryCounts = { read: number; change: number; destructive: number };

/**
 * Count a server's tools per category. MCP hints only ever say read, change or
 * destructive; anything else (no hints at all) is counted as destructive, the
 * same cautious reading the approval modes give it.
 */
export const countToolCategories = (tools: McpServerTool[]): McpCategoryCounts => {
  const counts: McpCategoryCounts = { read: 0, change: 0, destructive: 0 };
  for (const tool of tools) {
    if (tool.category === "read") counts.read += 1;
    else if (tool.category === "change") counts.change += 1;
    else counts.destructive += 1;
  }
  return counts;
};

/** The list with one server's installed flag set — the optimistic write and its rollback. */
export const withServerInstalled = (
  response: McpServersResponse,
  serverId: string,
  installed: boolean,
): McpServersResponse => ({
  ...response,
  servers: response.servers.map((server) =>
    server.id === serverId ? { ...server, installed } : server,
  ),
});

/** How many of the offered servers are installed. */
export const installedCount = (servers: McpServer[]): number =>
  servers.filter((server) => server.installed).length;
