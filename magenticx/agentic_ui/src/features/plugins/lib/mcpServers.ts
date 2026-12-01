import type {
  McpCatalogueEntry,
  McpSecretInfo,
  McpServer,
  McpServerTool,
  McpServersResponse,
  McpTestErrorCode,
} from "@/shared/lib/types";
import { formatRelative } from "@/shared/lib/schedule";

/**
 * Pure helpers for Plugins → MCP servers (plan 46): a server's one-line tool
 * summary and status, the words for each test failure, the saved-key line,
 * and the cached list's optimistic edits.
 */

/** A server's tools in one line, e.g. "4 tools". */
export const toolSummary = (tools: McpServerTool[]): string =>
  `${tools.length} tool${tools.length === 1 ? "" : "s"}`;

/** A tool's access as the server declares it, in words. */
export const toolAccess = (tool: McpServerTool): string =>
  tool.readOnly && !tool.destructive ? "Read-only" : "Changes things";

/** The host a server's URL points at ("tools.example.com"), or null when there is none. */
export const serverHost = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
};

/** What a server's chip says, and in which tone. Text first: colour is never the only signal. */
export type McpServerStatus = {
  label: string;
  tone: "ok" | "attention" | "error" | "neutral";
};

/**
 * One status per server, the most pressing first: something the user must do
 * (review changed tools, connect, add a key) before something that went wrong
 * on its own, before "all good".
 */
export function serverStatus(server: McpServer): McpServerStatus {
  if (!server.enabled) return { label: "Off", tone: "neutral" };
  if (server.pendingToolChange || server.health === "changed") {
    return { label: "Tools changed", tone: "attention" };
  }
  if (server.oauth?.state === "reconnect_needed") return { label: "Reconnect needed", tone: "attention" };
  if (server.oauth?.state === "connect_needed") return { label: "Connect needed", tone: "attention" };
  if (server.secret?.state === "missing") return { label: "Key needed", tone: "attention" };
  if (server.health === "blocked") return { label: "Address not allowed", tone: "error" };
  if (server.health === "unreachable") return { label: "Unreachable", tone: "error" };
  if (server.health === "auth_required") return { label: "Sign-in failed", tone: "error" };
  if (server.oauth?.state === "connected") return { label: "Connected", tone: "ok" };
  if (server.health === "ok") return { label: "Ready", tone: "ok" };
  return { label: "Not checked yet", tone: "neutral" };
}

/** Connect or Reconnect for an OAuth server that needs it; null otherwise. */
export const connectAction = (server: McpServer): "connect" | "reconnect" | null => {
  if (server.oauth?.state === "connect_needed") return "connect";
  if (server.oauth?.state === "reconnect_needed") return "reconnect";
  return null;
};

/** Whether a server holds a saved key or OAuth tokens (removing it then needs the fresh sign-in). */
export const holdsSecret = (server: McpServer): boolean =>
  server.secret?.state === "saved" || server.oauth?.state === "connected";

/** The friendly line for each reason a connection test can fail. */
export const TEST_ERROR_TEXT: Record<McpTestErrorCode, string> = {
  unreachable: "Couldn't reach the server. Check the URL and that the server is up.",
  address_not_allowed:
    "That address isn't allowed. Use a public https:// address (port 443), not a local or private one.",
  sign_in_failed: "The server turned the key down. Check the authorization token or header.",
  oauth_required: "This server signs you in with your account. Connect to continue.",
  not_mcp: "Something answered, but it isn't an MCP server. Check the URL's path (often /mcp).",
  too_many_tools: "This server offers more tools than we allow (100 per server).",
  bad_tool_names: "Some of this server's tool names aren't allowed, so it can't be added.",
  timeout: "The server took too long to answer (over 10 seconds).",
};

/** A test failure in words, for a code the page may not know yet too. */
export const testErrorText = (code: string | null): string =>
  (code && (TEST_ERROR_TEXT as Record<string, string>)[code]) ||
  "The test didn't pass. Please check the server and try again.";

/**
 * The saved-key line: "Saved · ends in abcd · last used 2 h ago" inside the
 * fresh-sign-in window (the bridge sends the hint and dates only then),
 * "Saved" outside it, "Not set" when there is none.
 */
export function secretLine(secret: McpSecretInfo | null, now: Date = new Date()): string {
  if (!secret || secret.state === "missing") return "Not set";
  const parts = ["Saved"];
  if (secret.hint) parts.push(`ends in ${secret.hint}`);
  if (secret.lastUsedAt) {
    const used = new Date(secret.lastUsedAt);
    if (!Number.isNaN(used.getTime())) parts.push(`last used ${formatRelative(used, now)}`);
  }
  return parts.join(" · ");
}

/** "Checked 5 min ago", or null when the server was never checked. */
export function lastCheckedLine(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : `Checked ${formatRelative(date, now)}`;
}

/** A URL the form accepts as worth testing (the bridge has the real rules). */
export const looksLikeHttpsUrl = (value: string): boolean => /^https:\/\/[^\s/]+\.[^\s]+$/i.test(value.trim());

/** The list with one server replaced (or added at the end). */
export const withServer = (response: McpServersResponse, server: McpServer): McpServersResponse => {
  const exists = response.servers.some((row) => row.id === server.id);
  return {
    ...response,
    servers: exists
      ? response.servers.map((row) => (row.id === server.id ? server : row))
      : [...response.servers, server],
    catalogue: server.catalogueId
      ? response.catalogue.map((entry) =>
          entry.id === server.catalogueId ? { ...entry, added: true } : entry,
        )
      : response.catalogue,
  };
};

/** The list with one server's fields changed — an optimistic write and its rollback. */
export const withServerPatch = (
  response: McpServersResponse,
  serverId: string,
  patch: Partial<Pick<McpServer, "enabled" | "trusted">>,
): McpServersResponse => ({
  ...response,
  servers: response.servers.map((server) => (server.id === serverId ? { ...server, ...patch } : server)),
});

/** The list without one server; its catalogue entry can be added again. */
export const withoutServer = (response: McpServersResponse, server: McpServer): McpServersResponse => ({
  ...response,
  servers: response.servers.filter((row) => row.id !== server.id),
  catalogue: server.catalogueId
    ? response.catalogue.map((entry) =>
        entry.id === server.catalogueId ? { ...entry, added: false } : entry,
      )
    : response.catalogue,
});

/** The catalogue in the add dialog's order: what you can still add first, then what you have. */
export const catalogueOrder = (entries: McpCatalogueEntry[]): McpCatalogueEntry[] =>
  [...entries].sort((a, b) => Number(a.added) - Number(b.added));

/** What picking a catalogue entry does next: connect with OAuth, add with a key, or just add. */
export const catalogueActionLabel = (entry: McpCatalogueEntry): string =>
  entry.authType === "oauth" ? "Connect" : entry.authType === "token" ? "Add key" : "Add";
