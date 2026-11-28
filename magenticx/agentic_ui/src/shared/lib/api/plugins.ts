/**
 * The Plugins page (plan 39): the MCP servers the platform offers and which of
 * them this user installed.
 *
 * Every call answers with the whole list, refreshed, so the page never has to
 * guess what an install changed. Install and remove are CSRF-protected writes.
 */
import type { McpServersResponse } from "../types";
import { requestJson } from "../http";
import { McpServersResponseSchema } from "../schemas";
import { PLUGINS_BASE_PATH } from "./paths";

const mcpServersUrl = (userId: string, serverId?: string) =>
  `${PLUGINS_BASE_PATH}/${encodeURIComponent(userId)}/mcp-servers` +
  (serverId ? `/${encodeURIComponent(serverId)}` : "");

/** Every server the platform offers, with this user's installed flag and its tools. */
export async function getMcpServers(userId: string): Promise<McpServersResponse> {
  return requestJson(mcpServersUrl(userId), {
    schema: McpServersResponseSchema,
    fallbackMessage: "Failed to load MCP servers",
  });
}

/** Install one server into the user's Plugins; returns the refreshed list. */
export async function installMcpServer(
  userId: string,
  serverId: string,
): Promise<McpServersResponse> {
  return requestJson(mcpServersUrl(userId, serverId), {
    method: "PUT",
    csrf: true,
    schema: McpServersResponseSchema,
    fallbackMessage: "Failed to install the server",
  });
}

/**
 * Remove one server from the user's Plugins; returns the refreshed list. The
 * per-tool choices on each agent are kept, so a reinstall brings them back.
 */
export async function removeMcpServer(
  userId: string,
  serverId: string,
): Promise<McpServersResponse> {
  return requestJson(mcpServersUrl(userId, serverId), {
    method: "DELETE",
    csrf: true,
    schema: McpServersResponseSchema,
    fallbackMessage: "Failed to remove the server",
  });
}
