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
import { i18n } from "@/shared/lib/i18n";
import { formatRelativeTime } from "@/shared/lib/i18n/format";

/**
 * Pure helpers for Plugins → MCP servers (plan 46): a server's one-line tool
 * summary (its status and host live in `shared/lib/mcpStatus`, which the agent
 * builder reads too), the words for each test failure, the saved-key line,
 * and the cached list's optimistic edits.
 */

/** A server's tools in one line, e.g. "4 tools". */
export const toolSummary = (tools: McpServerTool[]): string =>
  i18n.t("plugins:tools.count", { count: tools.length });

/**
 * Whether a tool changes data, as its server claims (`readOnlyHint` /
 * `destructiveHint`): display only, approvals never relax on it (plan 46).
 */
export const changesData = (tool: McpServerTool): boolean => !tool.readOnly || tool.destructive;

/** A tool's access as the server declares it, in words. */
export const toolAccess = (tool: McpServerTool): string => 
  changesData(tool) ? i18n.t("plugins:tools.changesData") : i18n.t("plugins:tools.readOnly");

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
export const TEST_ERROR_TEXT = {
  unreachable: "testErrors.unreachable",
  address_not_allowed: "testErrors.address_not_allowed",
  sign_in_failed: "testErrors.sign_in_failed",
  oauth_required: "testErrors.oauth_required",
  not_mcp: "testErrors.not_mcp",
  too_many_tools: "testErrors.too_many_tools",
  bad_tool_names: "testErrors.bad_tool_names",
  timeout: "testErrors.timeout",
} as const satisfies Record<McpTestErrorCode, string>;

/** A test failure in words, for a code the page may not know yet too. */
export const testErrorText = (code: string | null): string => {
  const key = code ? (TEST_ERROR_TEXT as Record<string, (typeof TEST_ERROR_TEXT)[McpTestErrorCode]>)[code] : undefined;
  return key ? i18n.t(`plugins:${key}`) : i18n.t("plugins:testErrors.generic");
};

/**
 * The saved-key line: "Saved · ends in abcd · last used 2 h ago" inside the
 * fresh-sign-in window (the bridge sends the hint and dates only then),
 * "Saved" outside it, "Not set" when there is none.
 */
export function secretLine(secret: McpSecretInfo | null, now: Date = new Date()): string {
  if (!secret || secret.state === "missing") return i18n.t("plugins:secret.notSet");
  const parts = [i18n.t("plugins:secret.saved")];
  if (secret.hint) parts.push(i18n.t("plugins:secret.endsIn", { hint: secret.hint }));
  if (secret.lastUsedAt) {
    const used = new Date(secret.lastUsedAt);
    if (!Number.isNaN(used.getTime()))
      parts.push(i18n.t("plugins:secret.lastUsed", { when: formatRelativeTime(used, now) }));
  }
  return parts.join(" · ");
}

/** "Checked 5 min ago", or null when the server was never checked. */
export function lastCheckedLine(iso: string | null, now: Date = new Date()): string | null {
  const when = lastCheckedWhen(iso, now);
  return when === null ? null : i18n.t("plugins:server.checked", { when });
}

/** When the server was last checked ("5 minutes ago"), or null when never. */
export function lastCheckedWhen(iso: string | null, now: Date = new Date()): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : formatRelativeTime(date, now);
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
/** The categories; each one's label is the "plugins" key `categories.<kind>`. */
export const CATALOGUE_CATEGORIES: { kind: McpCatalogueCategory }[] = [
  { kind: "docs" },
  { kind: "search" },
  { kind: "dev" },
  { kind: "data" },
  { kind: "observability" },
  { kind: "productivity" },
  { kind: "comms" },
  { kind: "content" },
  { kind: "image" },
  { kind: "video" },
  { kind: "audio" },
  { kind: "3d" },
  { kind: "finance" },
  { kind: "automation" },
  { kind: "maps" },
];

export const categoryLabel = (kind: McpCatalogueCategory): string =>
  CATALOGUE_CATEGORIES.some((c) => c.kind === kind) ? i18n.t(`plugins:categories.${kind}`) : "";

/** The key field's hint: where a catalogue server's key goes, and whether it can be left out. */
export const keyHint = (key: McpKeyInfo | null): string => {
  const header = key?.header ? `${key.header}: …` : "Authorization: Bearer …";
  return key?.optional
    ? i18n.t("plugins:key.hintOptional", { header })
    : i18n.t("plugins:key.hint", { header });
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
    message: text(detail.message) ?? i18n.t("plugins:duplicate.fallback"),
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

/** The servers that need the user, each with why. */
export const serversNeedingYou = (servers: readonly McpServer[]): { server: McpServer; attention: McpAttention }[] =>
  servers.flatMap((server) => {
    const attention = serverAttention(server);
    return attention ? [{ server, attention }] : [];
  });

/** How many of a server's tools are on for agents (not switched off on its page). */
export const toolsOn = (server: McpServer): number =>
  server.tools.filter((tool) => !server.disabledTools.includes(tool.name)).length;

/** The line under a server in "N need you": what is wrong, in words. */
export function attentionLine(server: McpServer, attention: McpAttention): string {
  if (attention === "review") {
    const change = server.pendingToolChange;
    const count = change ? change.added.length + change.changed.length + change.removed.length : 0;
    return count
      ? i18n.t("plugins:attention.review", { count })
      : i18n.t("plugins:attention.reviewUnknown");
  }
  if (attention === "sign_in") {
    if (server.oauth?.state === "reconnect_needed") return i18n.t("plugins:attention.expired");
    if (server.oauth?.state === "connect_needed") return i18n.t("plugins:attention.notSignedIn");
    if (server.secret?.state === "missing") return i18n.t("plugins:attention.needsKey");
    return i18n.t("plugins:attention.signInRefused");
  }
  if (attention === "blocked") return i18n.t("plugins:attention.blocked");
  return i18n.t("plugins:attention.untested");
}
