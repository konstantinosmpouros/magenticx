/**
 * Titles, meta notes and result parsers for MCP tools (Tavily, and any server a
 * user adds).
 *
 * MCP tools reach the UI under their model-facing names (`tavily-search`,
 * `my_tools__search`); which server a name belongs to comes from the tool
 * catalog the workspace already loads (`ToolMetadata.serverId`). With it, every
 * MCP step is titled **Server · Tool** and gets a view for its content: result
 * cards for a web search, an extracted page as Markdown, a crawl as a list.
 *
 * Everything here reads semi-trusted, possibly truncated text (the bridge cuts
 * a stored tool result at 16,000 characters), and every parser returns `null`
 * for a shape it does not recognise so the step falls back to the generic view.
 * Pure functions only; rendering is `message_parts/McpToolViews.tsx`.
 */

import { escapeRegExp } from "@/shared/lib/utils";

export type ToolArgs = Record<string, unknown>;

const str = (args: ToolArgs | null, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

const clip = (text: string, max = 50): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const plural = (count: number, one: string, many = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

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
  let server = serverId ?? "";
  let tool = name;
  if (!server && name.includes("/")) {
    server = name.slice(0, name.indexOf("/"));
    tool = name.slice(name.indexOf("/") + 1);
  }
  const base = server.replace(/[-_]?mcp([-_]server)?$/i, "");
  tool = tool
    .replace(new RegExp(`^${escapeRegExp(base)}[-_]`, "i"), "")
    .replace(/[-_]+/g, " ")
    .trim();
  const serverTitle = server ? mcpServerTitle(server) : "";
  if (!serverTitle) return capitalise(tool);
  return tool ? `${serverTitle} · ${capitalise(tool)}` : serverTitle;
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
export const shortUrl = (value: string): string => {
  try {
    const url = new URL(value);
    return `${url.host}${url.pathname}`.replace(/\/+$/, "");
  } catch {
    return value;
  }
};

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

/** Parse JSON, or return null. */
export const parseJson = (text: string | undefined): unknown => {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Tavily
// ---------------------------------------------------------------------------

export type WebResult = { title?: string; url?: string; content?: string };

/**
 * `tavily-search` / `tavily-extract`: `Title: … / URL: … / Content: … /
 * Raw Content: …` blocks under a `Detailed Results:` heading. Content runs over
 * many lines until the next `Title:`; `Content: undefined` (extract) is dropped
 * in favour of `Raw Content`.
 */
export const parseTavilyResults = (result: string | undefined): WebResult[] | null => {
  if (!result || !/^Title: /m.test(result)) return null;
  const items: (WebResult & { raw?: string })[] = [];
  let field: "content" | "raw" | null = null;
  for (const line of result.split("\n")) {
    const title = /^Title: (.*)$/.exec(line);
    const url = /^URL: (.*)$/.exec(line);
    const content = /^Content: (.*)$/.exec(line);
    const raw = /^Raw Content: (.*)$/.exec(line);
    if (title) {
      items.push({ title: title[1].trim() });
      field = null;
    } else if (!items.length) {
      continue;
    } else if (url && !field) {
      items[items.length - 1].url = url[1].trim();
    } else if (content) {
      items[items.length - 1].content = content[1];
      field = "content";
    } else if (raw) {
      items[items.length - 1].raw = raw[1];
      field = "raw";
    } else if (field) {
      const item = items[items.length - 1];
      item[field] = `${item[field] ?? ""}\n${line}`;
    }
  }
  return items.map(({ raw, content, ...rest }) => {
    const body = content && content.trim() !== "undefined" ? content : raw;
    return { ...rest, content: body?.trim() || undefined };
  });
};

export type WebPage = { url: string; content?: string };

/**
 * `tavily-crawl` (`[1] URL: … / Content: …`) and `tavily-map` (URLs under
 * `Mapped Pages:`). Bare URL lines and `[n] URL:` lines are both accepted.
 */
export const parseTavilyPages = (result: string | undefined): { base?: string; pages: WebPage[] } | null => {
  if (!result || !/^(Crawl|Site Map) Results:/.test(result.trim())) return null;
  const base = /^Base URL: (.*)$/m.exec(result)?.[1]?.trim();
  const pages: WebPage[] = [];
  let inContent = false;
  for (const line of result.split("\n")) {
    const numbered = /^\[\d+\] URL: (.*)$/.exec(line);
    const bare = /^(?:- )?(https?:\/\/\S+)$/.exec(line.trim());
    const content = /^Content: (.*)$/.exec(line);
    if (numbered || (bare && !inContent)) {
      pages.push({ url: (numbered?.[1] ?? bare?.[1] ?? "").trim() });
      inContent = false;
    } else if (content && pages.length) {
      pages[pages.length - 1].content = content[1];
      inContent = true;
    } else if (inContent && pages.length) {
      const page = pages[pages.length - 1];
      page.content = `${page.content ?? ""}\n${line}`;
    }
  }
  return { base, pages: pages.map((page) => ({ ...page, content: page.content?.trim() || undefined })) };
};

// ---------------------------------------------------------------------------
// Meta (the muted note after the title)
// ---------------------------------------------------------------------------

export const mcpMeta = (name: string, args: ToolArgs | null, result: string | undefined): string | undefined => {
  const parts: string[] = [];
  switch (name) {
    case "tavily-search": {
      if (str(args, "query")) parts.push(quoted(clip(str(args, "query"))));
      const results = parseTavilyResults(result);
      if (results) parts.push(plural(results.length, "result"));
      break;
    }
    case "tavily-extract": {
      const urls = Array.isArray(args?.urls) ? (args?.urls as unknown[]).filter((u): u is string => typeof u === "string") : [];
      if (urls.length) parts.push(`${shortUrl(urls[0])}${urls.length > 1 ? ` +${urls.length - 1}` : ""}`);
      break;
    }
    case "tavily-crawl":
    case "tavily-map": {
      if (str(args, "url")) parts.push(shortUrl(str(args, "url")));
      const pages = parseTavilyPages(result);
      if (pages) parts.push(plural(pages.pages.length, "page"));
      break;
    }
    default:
      return undefined;
  }
  return parts.length ? parts.join(" · ") : undefined;
};
