/**
 * Plugins → MCP servers (plan 46): the user's own MCP servers, the catalogue
 * to add from, connection tests, OAuth, and the universal `mcp.json` view.
 *
 * The wire is snake_case (validated by the Zod schemas in `../schemas`); this
 * module maps it to the camelCase app types both ways, field by field. Every
 * write is CSRF-protected. A write that carries or removes a secret may answer
 * `403 {detail: {code: "step_up_required"}}`; `shared/hooks/useStepUp` turns
 * that into the fresh sign-in and the one retry, so nothing here retries.
 *
 * Secrets: a token or header value travels only in the body of the request
 * that saves it, and is never logged, cached or put in a URL here. No response
 * carries one back.
 */
import type {
  ConnectorAccess,
  ConnectorActivityItem,
  McpAddServerBody,
  McpCatalogueEntry,
  McpConfigPreview,
  McpConfigView,
  McpKeyInfo,
  McpServer,
  McpServerTool,
  McpServersResponse,
  McpTestResult,
  McpUpdateServerBody,
} from "../types";
import { requestJson, requestVoid } from "../http";
import { siteHost } from "../siteIcons";
import {
  ConnectorActivityWireSchema,
  McpConfigPreviewWireSchema,
  McpConfigViewWireSchema,
  McpOAuthStartWireSchema,
  McpServerWireSchema,
  McpServersResponseWireSchema,
  McpTestResultWireSchema,
  type McpCatalogueEntryWire,
  type McpServerWire,
  type McpToolWire,
} from "../schemas";
import { PLUGINS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

const mcpServersUrl = (userId: string, ...rest: string[]) =>
  [`${PLUGINS_BASE_PATH}/${encodeURIComponent(userId)}/mcp-servers`, ...rest.map(encodeURIComponent)].join(
    "/",
  );

// Statuses whose own words beat the bridge's generic ones. A 403 that is a
// step-up is caught by useStepUp before it is ever shown.
// Getters: read when an error is shown, in the interface language of that moment.
const SECRET_ERRORS: Partial<Record<number, string>> = {
  get 429() {
    return i18n.t("common:errors.api.tooManyTriesPleaseWait");
  },
  get 503() {
    return i18n.t("common:errors.api.savedKeysCanTReached");
  },
};

const toTool = (tool: McpToolWire): McpServerTool => ({
  name: tool.name,
  description: tool.description,
  readOnly: tool.read_only,
  destructive: tool.destructive,
  rule: tool.rule,
});

const toServer = (server: McpServerWire): McpServer => ({
  id: server.id,
  kind: server.kind,
  catalogueId: server.catalogue_id,
  // A server with no display name still needs a heading: its id.
  name: server.name.trim() || server.id,
  url: server.url,
  transport: server.transport,
  authType: server.auth_type,
  authHeader: server.auth_header,
  enabled: server.enabled,
  trusted: server.trusted,
  webSearch: server.web_search,
  health: server.health,
  lastCheckedAt: server.last_checked_at,
  lastErrorCode: server.last_error_code,
  tools: server.tools.map(toTool),
  secret: server.secret
    ? {
        state: server.secret.state,
        hint: server.secret.hint,
        createdAt: server.secret.created_at,
        lastUsedAt: server.secret.last_used_at,
        usesToday: server.secret.uses_today,
      }
    : null,
  oauth: server.oauth
    ? { state: server.oauth.state, account: server.oauth.account, access: server.oauth.access }
    : null,
  pendingToolChange: server.pending_tool_change
    ? {
        added: server.pending_tool_change.added,
        removed: server.pending_tool_change.removed,
        changed: server.pending_tool_change.changed,
      }
    : null,
  key: toKey(server.key),
  logoHost: logoHost(server.logo_host),
  disabledTools: server.disabled_tools,
  lastLatencyMs: server.last_latency_ms,
  replaced: server.replaced
    ? {
        serverId: server.replaced.server_id,
        keyCarried: server.replaced.key_carried,
        keyRequired: server.replaced.key_required,
      }
    : null,
});

// A logo is drawn as an <img>: only a same-origin path survives (the CSP
// allows no other image host, and a `javascript:`/remote URL must never land).
const sameOriginPath = (value: string | null): string | null =>
  value && /^\/(?!\/)[^\s]*$/.test(value) ? value : null;

// A logo host only ever names an icon our own origin serves (`faviconUrl`):
// a bare hostname is kept, anything else is dropped (the initial stands in).
const logoHost = (value: string | null): string | null => (value ? siteHost(value) || null : null);

// The vendor's "get a key" page is a link the user opens: only an https URL is kept.
const httpsUrl = (value: string | null): string | null =>
  value && /^https:\/\/[^\s]+$/.test(value) ? value : null;

const toKey = (key: McpServerWire["key"]): McpKeyInfo | null =>
  key ? { header: key.header, optional: key.optional, url: httpsUrl(key.url) } : null;

const toCatalogueEntry = (entry: McpCatalogueEntryWire): McpCatalogueEntry => ({
  id: entry.id,
  kind: entry.kind,
  name: entry.name.trim() || entry.id,
  description: entry.description,
  logo: sameOriginPath(entry.logo),
  url: entry.url,
  authType: entry.auth_type,
  toolsHint: entry.tools_hint,
  webSearch: entry.web_search,
  key: toKey(entry.key),
  logoHost: logoHost(entry.logo_host),
  category: entry.category,
  added: entry.added,
  addedServerId: entry.added_server_id,
  addedByUrl: entry.added_by_url,
  toolsPreview: entry.tools_preview.map(toTool),
  accessLevels: entry.access_levels,
  accessBySignIn: entry.access_by_sign_in,
  reviewed: entry.reviewed,
  repositoriesUrl: httpsUrl(entry.repositories_url),
  endsAtProvider: entry.ends_at_provider,
  available: entry.available,
});

/** The body of an add (and of a test of an unsaved server), in the wire's words. */
const addBody = (body: McpAddServerBody): Record<string, unknown> => {
  if ("catalogueId" in body) {
    return {
      catalogue_id: body.catalogueId,
      ...(body.replaceServerId ? { replace_server_id: body.replaceServerId } : {}),
    };
  }
  return {
    name: body.name,
    url: body.url,
    ...(body.authorizationToken ? { authorization_token: body.authorizationToken } : {}),
    ...(body.customHeader ? { custom_header: body.customHeader } : {}),
    ...(body.webSearch !== undefined ? { web_search: body.webSearch } : {}),
  };
};

/** The user's servers, the catalogue, and whether the fresh-sign-in window is open. */
export async function getMcpServers(userId: string): Promise<McpServersResponse> {
  const wire = await requestJson(mcpServersUrl(userId), {
    schema: McpServersResponseWireSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadMcpServers"),
  });
  return {
    servers: wire.servers.map(toServer),
    catalogue: wire.catalogue.map(toCatalogueEntry),
    secretsWindow: wire.secrets_window,
  };
}

/** The newest things the agents did with one connector. */
export async function getConnectorActivity(userId: string, serverId: string): Promise<ConnectorActivityItem[]> {
  const wire = await requestJson(mcpServersUrl(userId, serverId, "activity"), {
    schema: ConnectorActivityWireSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadMcpServers"),
  });
  return wire.items.map((item) => ({
    id: item.id,
    tool: item.tool,
    calls: item.calls,
    errors: item.errors,
    at: item.at,
    conversationId: item.conversation_id,
    conversationTitle: item.conversation_title,
  }));
}

/** Add a server (a catalogue pick, or a custom one); it arrives enabled, every tool off on every agent. */
export async function addMcpServer(userId: string, body: McpAddServerBody): Promise<McpServer> {
  const wire = await requestJson(mcpServersUrl(userId), {
    method: "POST",
    csrf: true,
    body: addBody(body),
    schema: McpServerWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedAddConnector"),
  });
  return toServer(wire);
}

/** Change a server: name, URL, key (null clears it), on/off, Trusted, web search, or accept a tool change. */
export async function updateMcpServer(
  userId: string,
  serverId: string,
  body: McpUpdateServerBody,
): Promise<McpServer> {
  const wire = await requestJson(mcpServersUrl(userId, serverId), {
    method: "PATCH",
    csrf: true,
    body: {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.url !== undefined ? { url: body.url } : {}),
      ...(body.authorizationToken !== undefined
        ? { authorization_token: body.authorizationToken }
        : {}),
      ...(body.customHeader !== undefined ? { custom_header: body.customHeader } : {}),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      ...(body.trusted !== undefined ? { trusted: body.trusted } : {}),
      ...(body.webSearch !== undefined ? { web_search: body.webSearch } : {}),
      ...(body.acceptToolChange ? { accept_tool_change: true } : {}),
      ...(body.disabledTools !== undefined ? { disabled_tools: body.disabledTools } : {}),
      ...(body.access !== undefined ? { access: body.access } : {}),
    },
    schema: McpServerWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedSaveConnector"),
  });
  return toServer(wire);
}

/** Remove a server with its saved keys (OAuth tokens revoked) and its per-agent choices. */
export async function deleteMcpServer(userId: string, serverId: string): Promise<void> {
  await requestVoid(mcpServersUrl(userId, serverId), {
    method: "DELETE",
    csrf: true,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedRemoveConnector"),
  });
}

const toTestResult = (wire: {
  ok: boolean;
  error_code: McpTestResult["errorCode"];
  transport: McpTestResult["transport"];
  tools: McpToolWire[];
  latency_ms: number | null;
  auth_hint: McpTestResult["authHint"];
}): McpTestResult => ({
  ok: wire.ok,
  errorCode: wire.ok ? null : wire.error_code,
  transport: wire.transport,
  tools: wire.tools.map(toTool),
  latencyMs: wire.latency_ms,
  authHint: wire.auth_hint,
});

/** Test a custom server before it is saved: the tools it offers, or why it can't be reached. */
export async function testNewMcpServer(
  userId: string,
  body: Extract<McpAddServerBody, { url: string }>,
): Promise<McpTestResult> {
  const wire = await requestJson(mcpServersUrl(userId, "test"), {
    method: "POST",
    csrf: true,
    body: addBody(body),
    schema: McpTestResultWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.testCouldNotRun"),
  });
  return toTestResult(wire);
}

/** Test a saved server again (Details → Test connection). */
export async function testMcpServer(userId: string, serverId: string): Promise<McpTestResult> {
  const wire = await requestJson(mcpServersUrl(userId, serverId, "test"), {
    method: "POST",
    csrf: true,
    schema: McpTestResultWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.testCouldNotRun"),
  });
  return toTestResult(wire);
}

const toConfigView = (wire: {
  json: string;
  variables: {
    name: string;
    server_id: string;
    state: "saved" | "missing";
    hint: string | null;
    last_used_at: string | null;
  }[];
}): McpConfigView => ({
  json: wire.json,
  variables: wire.variables.map((variable) => ({
    name: variable.name,
    serverId: variable.server_id,
    state: variable.state,
    hint: variable.hint,
    lastUsedAt: variable.last_used_at,
  })),
});

/** The user's servers as the universal `mcp.json` (keys as `${VARIABLE}`), and its variables. */
export async function getMcpConfig(userId: string): Promise<McpConfigView> {
  const wire = await requestJson(mcpServersUrl(userId, "config"), {
    schema: McpConfigViewWireSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadMcpJson"),
  });
  return toConfigView(wire);
}

/** Review an edited `mcp.json`: what each server would do, errors by line, variables still needed. */
export async function previewMcpConfig(userId: string, json: string): Promise<McpConfigPreview> {
  const wire = await requestJson(mcpServersUrl(userId, "config", "preview"), {
    method: "POST",
    csrf: true,
    body: { json },
    schema: McpConfigPreviewWireSchema,
    fallbackMessage: i18n.t("common:errors.api.changesCouldNotReviewed"),
  });
  return {
    changes: wire.changes,
    errors: wire.errors,
    needsVariables: wire.needs_variables,
    needsStepUp: wire.needs_step_up,
  };
}

/**
 * Apply an edited `mcp.json` in one transaction, with the values of the
 * variables the review asked for (write-only: sent here, never returned).
 */
export async function applyMcpConfig(
  userId: string,
  json: string,
  variables: Record<string, string>,
): Promise<McpConfigView> {
  const wire = await requestJson(mcpServersUrl(userId, "config"), {
    method: "PUT",
    csrf: true,
    body: { json, variables },
    schema: McpConfigViewWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.changesCouldNotApplied"),
  });
  return toConfigView(wire);
}

/**
 * Start an OAuth connection: the provider's authorize URL. `popup` tells the
 * bridge how the sign-in ends: on a page that answers this window and closes
 * (`/mcp-oauth-done.html`), or, in this window, back on the Plugins page.
 * `access` is what the user allows, for a connector that offers the choice.
 * A connected server only takes the same account back, unless `switchAccount`.
 */
export async function startMcpOAuth(
  userId: string,
  serverId: string,
  { popup, access, switchAccount }: { popup: boolean; access?: ConnectorAccess; switchAccount?: boolean },
): Promise<string> {
  const params = new URLSearchParams({
    ...(popup ? { popup: "1" } : {}),
    ...(access ? { access } : {}),
    ...(switchAccount ? { switch_account: "true" } : {}),
  });
  const query = params.size ? `?${params}` : "";
  const wire = await requestJson(`${mcpServersUrl(userId, serverId, "oauth", "start")}${query}`, {
    method: "POST",
    csrf: true,
    schema: McpOAuthStartWireSchema,
    errorMessages: SECRET_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.couldNotStartSign"),
  });
  // Checked again here, not only by the schema: in production a schema
  // mismatch fails open (http.ts), and this URL becomes a window's location.
  const url = (wire as { authorize_url?: unknown }).authorize_url;
  if (typeof url !== "string" || !/^https:\/\/[^\s]+$/.test(url)) {
    throw new Error("The sign-in address the server sent isn't a secure one.");
  }
  return url;
}
