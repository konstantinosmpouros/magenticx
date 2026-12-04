import { plainSnippet } from "@/shared/lib/citations";
import { describe, expect, it } from "vitest";

import { mcpMeta, mcpServerTitle, safeHttpUrl } from "@/features/chat/lib/mcpToolPresentation";

/**
 * MCP tool steps, whatever the server: the server's title, the meta note read
 * from the arguments alone, and untrusted links refused unless they are http(s).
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

describe("the meta note", () => {
  it("is the query a search ran, not wrapped twice when it carries quotes", () => {
    expect(mcpMeta({ query: "rust async" })).toBe('"rust async"');
    expect(mcpMeta({ query: '"large language models" OR "AI agents"' })).toBe('"large language models" OR "AI agents"');
  });

  it("is the page a tool read, and how many more", () => {
    expect(mcpMeta({ url: "https://example.com/" })).toBe("example.com");
    expect(mcpMeta({ urls: ["https://a.com/x", "https://b.com"] })).toBe("a.com/x +1");
  });

  it("is nothing for arguments that name neither", () => {
    expect(mcpMeta({ owner: "octo", repo: "x" })).toBeUndefined();
    expect(mcpMeta(null)).toBeUndefined();
  });
});

describe("safety", () => {
  it("strips markdown for a card snippet", () => {
    expect(plainSnippet("## Heading\n\n**bold** [link](https://x.com) ![img](https://x.com/a.png)")).toBe(
      "Heading bold link",
    );
  });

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
