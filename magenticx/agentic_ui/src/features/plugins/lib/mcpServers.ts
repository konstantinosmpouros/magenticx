import type { McpServerTool, McpServersResponse } from "@/shared/lib/types";

/**
 * Pure helpers for the Plugins page's MCP servers tab: a server's one-line
 * tool summary, and the optimistic install / remove applied to the cached list.
 */

/**
 * A server's tools in one line, e.g. "4 tools". Only the count: whether a tool
 * asks before it runs is the approval mode's business, set per agent and per
 * chat, so the library does not repeat it.
 */
export const toolSummary = (tools: McpServerTool[]): string =>
  `${tools.length} tool${tools.length === 1 ? "" : "s"}`;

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
