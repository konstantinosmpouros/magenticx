// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { addMcpServer, getMcpServers, updateMcpServer } from "@/shared/lib/api";

/**
 * The "web search server" flag on the MCP API boundary (citations come only
 * from web search servers' tools).
 *
 * Pinned: the bridge's snake_case `web_search` maps to `webSearch` on servers
 * and catalogue entries, a missing or malformed flag reads as false (never
 * claim citations the bridge did not); an add sends `web_search` only when
 * asked, and a PATCH carries it as given.
 */

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const wireServer = (over: Record<string, unknown> = {}) => ({
  id: "r-search",
  kind: "remote",
  catalogue_id: null,
  name: "Search",
  url: "https://search.example.com/mcp",
  transport: "streamable_http",
  auth_type: "none",
  auth_header: null,
  enabled: true,
  trusted: false,
  web_search: true,
  health: "ok",
  last_checked_at: null,
  last_error_code: null,
  tools: [],
  secret: null,
  oauth: null,
  pending_tool_change: null,
  ...over,
});

const wireEntry = (over: Record<string, unknown> = {}) => ({
  id: "tavily",
  kind: "builtin",
  name: "Tavily",
  description: "Web search",
  logo: null,
  url: null,
  auth_type: "none",
  tools_hint: [],
  web_search: true,
  added: true,
  ...over,
});

const sentBody = (index: number) => JSON.parse(String(fetchMock.mock.calls[index][1]?.body ?? "{}"));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "mx_csrf=tok";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("web_search on the wire", () => {
  it("maps web_search to webSearch on servers and catalogue entries; missing or junk reads false", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        servers: [
          wireServer(),
          wireServer({ id: "r-plain", web_search: false }),
          wireServer({ id: "r-old", web_search: undefined }),
          wireServer({ id: "r-junk", web_search: "yes" }),
        ],
        catalogue: [wireEntry(), wireEntry({ id: "notion", kind: "vendor_remote", web_search: false })],
        secrets_window: false,
      }),
    );
    const list = await getMcpServers("u1");
    expect(Object.fromEntries(list.servers.map((s) => [s.id, s.webSearch]))).toEqual({
      "r-search": true,
      "r-plain": false,
      "r-old": false,
      "r-junk": false,
    });
    expect(Object.fromEntries(list.catalogue.map((e) => [e.id, e.webSearch]))).toEqual({
      tavily: true,
      notion: false,
    });
  });

  it("sends web_search on an add only when it is on", async () => {
    fetchMock.mockImplementation(async () => json(wireServer()));
    await addMcpServer("u1", { name: "Search", url: "https://search.example.com/mcp", webSearch: true });
    await addMcpServer("u1", { name: "Plain", url: "https://plain.example.com/mcp" });
    expect(sentBody(0)).toEqual({ name: "Search", url: "https://search.example.com/mcp", web_search: true });
    expect(sentBody(1)).toEqual({ name: "Plain", url: "https://plain.example.com/mcp" });
  });

  it("sends web_search on a PATCH as given, and leaves it out when not changed", async () => {
    fetchMock.mockImplementation(async () => json(wireServer({ web_search: false })));
    const saved = await updateMcpServer("u1", "r-search", { webSearch: false });
    await updateMcpServer("u1", "r-search", { enabled: true });
    expect(sentBody(0)).toEqual({ web_search: false });
    expect(sentBody(1)).toEqual({ enabled: true });
    expect(saved.webSearch).toBe(false);
  });
});

describe("a catalogue server's key on the wire", () => {
  it("maps key on servers and entries; a missing or junk key is null, a non-https key page dropped", async () => {
    const exa = { header: "x-api-key", optional: true, url: "https://dashboard.exa.ai/api-keys" };
    fetchMock.mockResolvedValueOnce(
      json({
        servers: [
          wireServer({ id: "exa", kind: "catalogue", catalogue_id: "exa", key: exa }),
          wireServer({ id: "r-plain" }),
        ],
        catalogue: [
          wireEntry({ id: "exa", kind: "vendor_remote", auth_type: "token", key: exa }),
          wireEntry({ id: "hf", kind: "vendor_remote", auth_type: "token",
            key: { header: null, optional: true, url: "javascript:alert(1)" } }),
          wireEntry({ id: "junk", kind: "vendor_remote", key: "yes" }),
        ],
        secrets_window: false,
      }),
    );
    const list = await getMcpServers("u1");
    expect(Object.fromEntries(list.servers.map((s) => [s.id, s.key]))).toEqual({ exa, "r-plain": null });
    expect(Object.fromEntries(list.catalogue.map((e) => [e.id, e.key]))).toEqual({
      exa,
      hf: { header: null, optional: true, url: null },
      junk: null,
    });
  });

  it("maps logo_host and category; a logo host that is not a bare hostname is dropped", async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        servers: [
          wireServer({ id: "r-figma", logo_host: "figma.com" }),
          wireServer({ id: "r-evil", logo_host: "javascript:alert(1)" }),
          wireServer({ id: "r-none" }),
        ],
        catalogue: [
          wireEntry({ id: "notion", kind: "vendor_remote", logo_host: "notion.com", category: "productivity" }),
          wireEntry({ id: "odd", kind: "vendor_remote", logo_host: "https://odd.example.com/x", category: "games" }),
        ],
        secrets_window: false,
      }),
    );
    const list = await getMcpServers("u1");
    expect(Object.fromEntries(list.servers.map((s) => [s.id, s.logoHost]))).toEqual({
      "r-figma": "figma.com",
      "r-evil": null,
      "r-none": null,
    });
    expect(list.catalogue.map((e) => [e.id, e.logoHost, e.category])).toEqual([
      ["notion", "notion.com", "productivity"],
      // A URL is cut to its host; an unknown kind (or the retired "work") reads as code.
      ["odd", "odd.example.com", "dev"],
    ]);
  });
});
