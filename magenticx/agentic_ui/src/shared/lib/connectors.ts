import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";

/**
 * What a connector is (plan 53), in one place because Plugins and the chat's
 * "+" menu both ask: a service of the catalogue the user signs in to with
 * their own account (Notion, Linear, Stripe). A server that takes a key, or
 * nothing, or one the user added by its URL, is an MCP server. The bridge
 * draws the same line (`mcp_registry.is_connector`).
 */

export const isConnectorEntry = (entry: McpCatalogueEntry): boolean => entry.authType === "oauth";

export const isConnector = (server: McpServer): boolean => server.kind === "catalogue" && server.authType === "oauth";

/** A connector the user is signed in to, on or off, and not waiting for a review. */
export const isConnectorSignedIn = (server: McpServer): boolean =>
  isConnector(server) &&
  server.oauth?.state === "connected" &&
  !server.pendingToolChange &&
  server.health !== "changed" &&
  server.health !== "blocked";
