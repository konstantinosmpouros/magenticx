/**
 * Titles and meta notes for MCP tools (any server a user adds).
 *
 * MCP tools reach the UI under their model-facing names (`tavily__tavily_search`,
 * `my_tools__search`); which server a name belongs to comes from the user's
 * server list (`lib/mcpToolDirectory.ts`), and with it a step is titled
 * **Server · Tool**. A legacy `server/tool` name carries its server itself.
 *
 * No view here is keyed on a tool's name: a step of a server marked "Searches
 * the web" shows its pages as source cards (plan 42), and any other result
 * goes to the generic view (JSON as rows, text as Markdown). Pure functions
 * only.
 */

import { escapeRegExp } from "@/shared/lib/utils";

type ToolArgs = Record<string, unknown>;

const str = (args: ToolArgs | null, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

const clip = (text: string, max = 50): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** Wrap a query in quotes — unless it carries its own (`"a" OR "b"`). */
const quoted = (text: string): string => (/["“”]/.test(text) ? text : `"${text}"`);

// ---------------------------------------------------------------------------
// Server · Tool
// ---------------------------------------------------------------------------

/** Brand spellings a plain capitalise would get wrong. */
const SERVER_NAMES: Record<string, string> = { tavily: "Tavily" };

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);


/** `tavily-mcp-server` → `Tavily`, `brave` → `Brave`. */
export const mcpServerTitle = (serverId: string): string => {
  const base = serverId.replace(/[-_]?mcp([-_]server)?$/i, "").replace(/^mcp[-_]/i, "") || serverId;
  return SERVER_NAMES[base.toLowerCase()] ?? capitalise(base);
};

/**
 * `tavily-search` on `tavily` → `Tavily · Search`; `search_issues` on `github`
 * → `Github · Search issues`. Also accepts a `server/tool` name with no server
 * id. A tool name repeating its server drops the prefix.
 */
export const mcpToolTitle = (name: string, serverId?: string): string => {
  const { server, tool } = splitToolName(name, serverId);
  if (!server) return tool;
  return tool ? `${server} · ${tool}` : server;
};

/** The tool alone, in words: `search_threads` → `Search threads`. */
export const mcpToolName = (name: string, serverId?: string): string => splitToolName(name, serverId).tool;

/** The server a tool's name carries: `tavily__tavily_search` → `Tavily`; empty when it carries none. */
export const mcpServerOf = (name: string): string => splitToolName(name).server;

const splitToolName = (name: string, serverId?: string): { server: string; tool: string } => {
  let server = serverId ?? "";
  let tool = name;
  if (!server && name.includes("/")) {
    server = name.slice(0, name.indexOf("/"));
    tool = name.slice(name.indexOf("/") + 1);
  } else if (!server && name.indexOf("__") > 0) {
    // A model-facing `<prefix>__tool` name with no server list to name it.
    server = name.slice(0, name.indexOf("__"));
    tool = name.slice(name.indexOf("__") + 2);
  }
  const base = server.replace(/[-_]?mcp([-_]server)?$/i, "");
  tool = tool
    .replace(new RegExp(`^${escapeRegExp(base)}[-_]`, "i"), "")
    .replace(/[-_]+/g, " ")
    .trim();
  return { server: server ? mcpServerTitle(server) : "", tool: capitalise(tool) };
};

// ---------------------------------------------------------------------------
// Links and hosts
// ---------------------------------------------------------------------------

/** The URL if it is http(s) — anything else (javascript:, file:, data:) is refused. */
export const safeHttpUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
};

/** `https://docs.python.org/3/` → `docs.python.org/3`. */
const shortUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return value;
  }
};

// ---------------------------------------------------------------------------
// Meta (the muted note after the title)
// ---------------------------------------------------------------------------

/**
 * What an MCP step ran on, from its arguments alone, whatever the tool: the
 * query it searched, else the page(s) it read (`a.com/x +1`).
 */
export const mcpMeta = (args: ToolArgs | null): string | undefined => {
  const query = str(args, "query").trim();
  if (query) return quoted(clip(query));
  const urls = [
    str(args, "url"),
    ...(Array.isArray(args?.urls) ? args.urls.filter((u): u is string => typeof u === "string") : []),
  ].filter(Boolean);
  if (!urls.length) return undefined;
  return `${shortUrl(urls[0])}${urls.length > 1 ? ` +${urls.length - 1}` : ""}`;
};
