/**
 * Which of the user's MCP servers a tool call came from, so the approval card
 * can show that server (its logo or site icon, "via GitHub") instead of a
 * generic wrench.
 *
 * A tool reaches the UI under its model-facing name only: a catalogue server's
 * tools keep their served names (`search_repositories`), a custom server's are
 * `<prefix>__<tool>` (plan 46 naming, `agents/utils/mcp_sessions.py`). The
 * user's server list (Plugins → MCP servers, already cached by TanStack Query)
 * carries every server's id and tools, so a `<prefix>__` name is matched by the
 * prefix the bridge derives from the server's id (`toolPrefix`), and a bare
 * name by the server that serves it. Two catalogue servers serving the same
 * name are both prefixed by the agents, so a bare name has one owner. A name
 * cut to 64 characters with a hash suffix still matches by its prefix.
 *
 * Pure functions only; the hook is `hooks/useMcpToolOrigins.ts`.
 */
import type { McpServer, McpServersResponse } from "@/shared/lib/types";
import { siteHost } from "@/shared/lib/siteIcons";

/** The server behind a tool call, as the card shows it. */
export type McpToolOrigin = {
  serverName: string;
  /** A same-origin logo path from the catalogue, when it has one. */
  logo: string | null;
  /** The host whose site icon stands for the server (`github.com`). */
  site: string | null;
  /** The tool's own name on that server (no prefix). */
  tool: string;
  /** The server's own hints, shown only for a server the user trusts. */
  readOnly: boolean;
  destructive: boolean;
};

/** Looks up the server behind a tool name; null when it is not an MCP tool. */
export type McpToolOriginOf = (toolName: string) => McpToolOrigin | null;

/**
 * A vendor's MCP endpoint often lives on another domain than its product
 * (`api.githubcopilot.com`): the product's site gives the icon people know.
 */
const CATALOGUE_SITES: Record<string, string> = { github: "github.com" };

/**
 * `mcp.linear.app` → `linear.app`, `crm.acme.dev` → `acme.dev`: the endpoint's
 * subdomain is not the brand. Keeps three labels for a two-part suffix
 * (`acme.co.uk`).
 */
const brandHost = (url: string | null): string | null => {
  const host = url ? siteHost(url) : "";
  if (!host) return null;
  const labels = host.split(".");
  if (labels.length <= 2 || /^\d+$/.test(labels[labels.length - 1])) return host;
  const twoPartSuffix =
    labels[labels.length - 1].length === 2 && /^(?:co|com|org|net|gov|ac|edu)$/i.test(labels[labels.length - 2]);
  const keep = twoPartSuffix ? 3 : 2;
  return labels.slice(-keep).join(".");
};

/**
 * The model-facing prefix of a server's tools. Mirrors the bridge's
 * `engine/agents/mcp_registry.tool_prefix`: the id without `r-`, every
 * character outside `[A-Za-z0-9_]` as `_`, at most 40 characters.
 */
export const toolPrefix = (serverId: string): string =>
  serverId.replace(/^r-/, "").replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40) || "server";

const originOf = (server: McpServer, tool: string, data: McpServersResponse): McpToolOrigin => {
  const entry = server.catalogueId ? data.catalogue.find((item) => item.id === server.catalogueId) : undefined;
  const served = server.tools.find((item) => item.name === tool);
  return {
    serverName: server.name,
    logo: entry?.logo ?? null,
    site: (server.catalogueId && CATALOGUE_SITES[server.catalogueId]) || brandHost(server.url ?? entry?.url ?? null),
    tool,
    readOnly: Boolean(server.trusted && served?.readOnly),
    destructive: Boolean(served?.destructive),
  };
};

/** The server a tool name belongs to in the user's list, or null. */
export const findMcpToolOrigin = (
  name: string,
  data: McpServersResponse | null | undefined,
): McpToolOrigin | null => {
  if (!name || !data?.servers.length) return null;
  const at = name.indexOf("__");
  if (at > 0) {
    const prefix = name.slice(0, at);
    const prefixed = data.servers.find((server) => toolPrefix(server.id) === prefix);
    if (prefixed) return originOf(prefixed, name.slice(at + 2), data);
  }
  const serving = data.servers.find((server) => server.tools.some((item) => item.name === name));
  return serving ? originOf(serving, name, data) : null;
};
