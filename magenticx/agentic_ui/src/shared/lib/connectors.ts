import type { McpCatalogueEntry, McpServer } from "@/shared/lib/types";

/**
 * Connectors (plan 58): every service whose tools the agents use, whichever
 * way it is let in — the user's own sign-in, a key, or nothing — and whether
 * we list it or the user added it by its URL. One rule for all: a connector is
 * on for every agent until the user takes it off one. What differs is only how
 * the user gets in, asked here because Plugins, an agent's page and the chat's
 * "+" menu all need it.
 */

/** A catalogue entry the user connects by signing in with their own account. */
export const entrySignsIn = (entry: McpCatalogueEntry): boolean => entry.authType === "oauth";

/** A catalogue connector signed in to with the user's account: the ones with an account to disconnect. */
export const signsInWithAccount = (server: McpServer): boolean =>
  server.kind === "catalogue" && server.authType === "oauth";

/**
 * A connector that runs once it is switched on (the bridge's `mcp_registry.runnable`, apart from the
 * switch itself): its way in is set up, it was checked, and no tool change waits for a review.
 */
export const isConnectorSetUp = (server: McpServer): boolean =>
  (!server.oauth || server.oauth.state === "connected") &&
  server.secret?.state !== "missing" &&
  !server.pendingToolChange &&
  (server.health === "ok" || server.health === "unreachable");
