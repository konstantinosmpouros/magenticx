import type { McpCatalogueEntry, McpServer, McpServerTool, PluginsNeed } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { serverHost } from "@/shared/lib/mcpStatus";
import { entryNeed } from "./browse";

/**
 * One MCP server's page (plan 51), read from what the bridge sends: the
 * user's server when they added it, its catalogue entry when there is one,
 * or both. A page id is a catalogue id or a server id (`r-<slug>`); a
 * catalogue server's id is its entry's id.
 */
export type ServerPageModel = {
  server: McpServer | null;
  entry: McpCatalogueEntry | null;
  name: string;
  /** The vendor's site (the logo's host) or the server's own host. */
  host: string | null;
  description: string;
  need: PluginsNeed;
  /** The tools to list: the approved list once added, else the entry's preview. */
  tools: McpServerTool[];
  /** The tools are the entry's preview: not added yet, or added and never signed in to. */
  preview: boolean;
  /** Tool names the entry gives until its own list is known, when it has no preview. */
  toolNames: string[];
};

/** The page's model, or null when the id is neither one of the user's servers nor in the catalogue. */
export function serverPageModel(
  id: string,
  servers: readonly McpServer[],
  catalogue: readonly McpCatalogueEntry[],
): ServerPageModel | null {
  const server = servers.find((row) => row.id === id) ?? null;
  const entry = catalogue.find((row) => row.id === (server?.catalogueId ?? id)) ?? null;
  if (!server && !entry) return null;
  const host = entry?.logoHost ?? server?.logoHost ?? serverHost(server?.url ?? null);
  const need: PluginsNeed = entry
    ? entryNeed(entry)
    : server?.authType === "oauth"
      ? "sign_in"
      : server?.authType === "token" || server?.authType === "header"
        ? "key"
        : "free";
  // A sign-in left half-way adds the server with no tools yet: the page still says what they will be.
  const preview = !server || (!!server.oauth && server.oauth.state !== "connected" && !server.tools.length);
  return {
    server,
    entry,
    name: server?.name ?? entry?.name ?? id,
    host,
    description: entry?.description || i18n.t("plugins:server.remoteDescription"),
    need,
    preview,
    tools: preview ? (entry?.toolsPreview ?? []) : (server?.tools ?? []),
    toolNames: preview && entry && !entry.toolsPreview.length ? entry.toolsHint : [],
  };
}

/** The words for how a server signs in, on the Connection card. */
export const authLabel = (model: ServerPageModel): string => {
  if (model.need === "sign_in") return i18n.t("plugins:server.auth.oauth");
  if (model.need === "key") return i18n.t("plugins:server.auth.key");
  return model.entry?.key?.optional ? i18n.t("plugins:server.auth.noneOptional") : i18n.t("plugins:server.auth.none");
};

/** The header a key is sent in ("Authorization: Bearer" unless the server names its own). */
export const keyHeaderOf = (model: ServerPageModel): string =>
  model.server?.authHeader ?? model.entry?.key?.header ?? "Authorization: Bearer";
