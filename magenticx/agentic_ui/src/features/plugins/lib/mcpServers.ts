import type {
  McpAttention,
  McpCatalogueCategory,
  McpDuplicate,
  McpKeyInfo,
  McpSecretInfo,
  McpServer,
  McpServerTool,
  McpServersResponse,
  McpTestErrorCode,
} from "@/shared/lib/types";
import { ApiError } from "@/shared/lib/http";
import { formatRelative } from "@/shared/lib/schedule";

/**
 * Pure helpers for Plugins → MCP servers (plan 46): a server's one-line tool
 * summary (its status and host live in `shared/lib/mcpStatus`, which the agent
 * builder reads too), the words for each test failure, the saved-key line,
 * and the cached list's optimistic edits.
 */

/** A server's tools in one line, e.g. "4 tools". */
export const toolSummary = (tools: McpServerTool[]): string =>
  `${tools.length} tool${tools.length === 1 ? "" : "s"}`;

/**
 * Whether a tool changes data, as its server claims (`readOnlyHint` /
 * `destructiveHint`): display only, approvals never relax on it (plan 46).
 */
export const changesData = (tool: McpServerTool): boolean => !tool.readOnly || tool.destructive;

/** A tool's access as the server declares it, in words. */
export const toolAccess = (tool: McpServerTool): string => (changesData(tool) ? "Changes data" : "Read-only");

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
  patch: Partial<Pick<McpServer, "enabled" | "disabledTools">>,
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

/** Each category's words (migration 0076): a card's line under its name, and the server page's chip. */
export const CATALOGUE_CATEGORIES: { kind: McpCatalogueCategory; label: string }[] = [
  { kind: "docs", label: "Docs" },
  { kind: "search", label: "Web search" },
  { kind: "dev", label: "Developer" },
  { kind: "data", label: "Analytics" },
  { kind: "observability", label: "Observability" },
  { kind: "productivity", label: "Productivity" },
  { kind: "comms", label: "Comms" },
  { kind: "content", label: "Content" },
  { kind: "image", label: "Image" },
  { kind: "video", label: "Video" },
  { kind: "audio", label: "Audio" },
  { kind: "3d", label: "3D" },
  { kind: "finance", label: "Finance" },
  { kind: "automation", label: "Automation" },
  { kind: "maps", label: "Maps & travel" },
];

export const categoryLabel = (kind: McpCatalogueCategory): string =>
  CATALOGUE_CATEGORIES.find((c) => c.kind === kind)?.label ?? "";

/** The key field's hint: where a catalogue server's key goes, and whether it can be left out. */
export const keyHint = (key: McpKeyInfo | null): string => {
  const where = key?.header ? `“${key.header}: …”` : "“Authorization: Bearer …”";
  return key?.optional
    ? `Optional: without a key it runs at its free limits. Sent as ${where} to this server only.`
    : `Sent as ${where} to this server only.`;
};

/**
 * The duplicate an add was refused for (`409 mcp_server_duplicate`), or null
 * for any other error. Read field by field: the detail is untrusted input.
 */
export function mcpDuplicateOf(error: unknown): McpDuplicate | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detailObject;
  if (!detail || detail.code !== "mcp_server_duplicate") return null;
  const text = (value: unknown): string | null => (typeof value === "string" && value ? value : null);
  const existingServerId = text(detail.existingServerId);
  if (!existingServerId) return null;
  return {
    message: text(detail.message) ?? "You already have this server.",
    existingServerId,
    existingKind: detail.existingKind === "catalogue" ? "catalogue" : "remote",
    name: text(detail.name) ?? existingServerId,
    catalogueId: text(detail.catalogueId),
  };
}

/**
 * Why an added server needs the user (Installed's "N need you"), or null when
 * it can run as it is. An unreachable server is not counted: it keeps its
 * approved tools and still joins runs (plan 46); its row warns instead.
 */
export function serverAttention(server: McpServer): McpAttention | null {
  if (server.pendingToolChange || server.health === "changed") return "review";
  if (
    server.oauth?.state === "connect_needed" ||
    server.oauth?.state === "reconnect_needed" ||
    server.secret?.state === "missing" ||
    server.health === "auth_required"
  ) {
    return "sign_in";
  }
  if (server.health === "blocked") return "blocked";
  if (server.health === "unknown") return "untested";
  return null;
}

/** How many of a server's tools are on for agents (not switched off on its page). */
export const toolsOn = (server: McpServer): number =>
  server.tools.filter((tool) => !server.disabledTools.includes(tool.name)).length;

/** The line under a server in "N need you": what is wrong, in words. */
export function attentionLine(server: McpServer, attention: McpAttention): string {
  if (attention === "review") {
    const change = server.pendingToolChange;
    const count = change ? change.added.length + change.changed.length + change.removed.length : 0;
    return count
      ? `${count} tool change${count === 1 ? "" : "s"} to review, its tools are paused`
      : "Its tools changed, they are paused until you review them";
  }
  if (attention === "sign_in") {
    if (server.oauth?.state === "reconnect_needed") return "Sign-in expired, its tools are paused";
    if (server.oauth?.state === "connect_needed") return "Not signed in yet";
    if (server.secret?.state === "missing") return "Needs its API key";
    return "The server turned the sign-in down";
  }
  if (attention === "blocked") return "Its address is not allowed";
  return "Not checked yet: test it so agents can use it";
}
