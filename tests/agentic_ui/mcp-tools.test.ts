import { plainSnippet } from "@/shared/lib/citations";
import { describe, expect, it } from "vitest";

import {
  mcpMeta,
  mcpServerTitle,
  parseTavilyPages,
  parseTavilyResults,
  safeHttpUrl,
} from "@/features/chat/lib/mcpToolPresentation";

import { MCP_RESULTS } from "./fixtures/mcpToolResults";

/**
 * MCP tool steps (Tavily): every parser here runs on **real outputs**
 * captured from local runs, and untrusted links are refused unless they are
 * http(s).
 */

describe("server names", () => {
  it.each([
    ["tavily", "Tavily"],
    ["tavily-mcp-server", "Tavily"],
    ["brave", "Brave"],
  ])("%s → %s", (id, title) => {
    expect(mcpServerTitle(id)).toBe(title);
  });
});

describe("tavily-search", () => {
  it("reads Title / URL / Content blocks, multi-line content included", () => {
    const results = parseTavilyResults(MCP_RESULTS.search)!;
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].title).toBe("The Future of Large Language Models");
    expect(results[0].url).toBe("https://aimultiple.com/future-of-large-language-models");
    expect(results[0].content).toContain("## Limitations of large language models");
  });

  it("titles the step with the query and the result count", () => {
    // A query with its own quotes is not wrapped in a second pair.
    expect(mcpMeta("tavily-search", { query: '"large language models" OR "AI agents"' }, MCP_RESULTS.search)).toMatch(
      /^"large language models" OR "AI agents" · \d+ results?$/,
    );
    expect(mcpMeta("tavily-search", { query: "rust async" }, undefined)).toBe('"rust async"');
  });

  it("strips markdown for the card snippet", () => {
    expect(plainSnippet("## Heading\n\n**bold** [link](https://x.com) ![img](https://x.com/a.png)")).toBe(
      "Heading bold link",
    );
  });
});

describe("tavily-extract", () => {
  it("drops `Content: undefined` in favour of Raw Content", () => {
    const [page] = parseTavilyResults(MCP_RESULTS.extract)!;
    expect(page.title).toBe("Example Domain");
    expect(page.content).not.toBe("undefined");
    expect(page.content).toContain("This domain is for use in documentation examples");
  });

  it("puts the host in the meta", () => {
    expect(mcpMeta("tavily-extract", { urls: ["https://example.com"] }, MCP_RESULTS.extract)).toBe("example.com");
    expect(mcpMeta("tavily-extract", { urls: ["https://a.com/x", "https://b.com"] }, undefined)).toBe("a.com/x +1");
  });
});

describe("tavily-crawl / tavily-map", () => {
  it("reads crawled pages with their content", () => {
    const crawl = parseTavilyPages(MCP_RESULTS.crawl)!;
    expect(crawl.base).toBe("https://docs.python.org/3/");
    expect(crawl.pages[0].url).toBe("https://docs.python.org/3/index.html");
    expect(crawl.pages[0].content).toContain("Global module index");
  });

  it("reads an empty map", () => {
    expect(parseTavilyPages(MCP_RESULTS.mapEmpty)).toEqual({ base: "https://example.com", pages: [] });
    expect(mcpMeta("tavily-map", { url: "https://example.com" }, MCP_RESULTS.mapEmpty)).toBe("example.com · 0 pages");
  });

  it("reads mapped URLs, numbered or bare", () => {
    const text = "Site Map Results:\nBase URL: https://x.com\n\nMapped Pages:\nhttps://x.com/a\n[2] URL: https://x.com/b";
    expect(parseTavilyPages(text)?.pages.map((p) => p.url)).toEqual(["https://x.com/a", "https://x.com/b"]);
  });
});

describe("safety", () => {
  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["http://example.com", "http://example.com/"],
    ["javascript:alert(1)", null],
    ["file:///app/data/page.md", null],
    ["data:text/html,<script>", null],
    ["not a url", null],
  ])("%s → %s", (value, expected) => {
    expect(safeHttpUrl(value)).toBe(expected);
  });
});
