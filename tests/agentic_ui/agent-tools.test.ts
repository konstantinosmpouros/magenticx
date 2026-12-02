import { describe, expect, it } from "vitest";

import {
  BUILT_IN_SOURCE,
  countEnabled,
  toolSources,
  groupTools,
  isToolLocked,
  isToolOn,
  matchesToolQuery,
  passesToolFilter,
} from "@/features/agents/lib/agentTools";
import { summarizeDescription } from "@/shared/lib/utils";
import type { AgentToolRow } from "@/shared/lib/types";

/**
 * The agent page's Tools list: whether the agent may use each tool. A prebuilt
 * tool is constructed by the framework downstream of the tool list the runtime
 * is handed, so nothing stored could switch it off; an MCP tool can be. ("Ask
 * first" is its own table — approval-gates.test.ts.)
 */

const tool = (over: Partial<AgentToolRow> & { key: string }): AgentToolRow => ({
  name: over.key.split("/").pop() ?? over.key,
  description: "",
  category: "read",
  kind: over.key.includes("/") ? "mcp" : "builtin",
  group: over.key.includes("/") ? (over.key.split("/")[0] ?? "mcp") : "Filesystem",
  declared: true,
  available: true,
  unavailableReason: null,
  enabled: true,
  approval: false,
  approvalLocked: false,
  serverInstalled: null,
  ...over,
});

describe("on and locked", () => {
  it("reads whether the agent may use the tool", () => {
    expect(isToolOn(tool({ key: "rag/a", enabled: true }))).toBe(true);
    expect(isToolOn(tool({ key: "rag/a", enabled: false, approval: true }))).toBe(false);
  });

  it("locks a prebuilt tool and never an MCP one", () => {
    expect(isToolLocked(tool({ key: "write_file", kind: "builtin" }))).toBe(true);
    expect(isToolLocked(tool({ key: "rag/a" }))).toBe(false);
  });
});

describe("filtering", () => {
  it("filters on whether the tool is on, never on its gate", () => {
    const gatedButOff = tool({ key: "rag/x", enabled: false, approval: true });
    expect(passesToolFilter(gatedButOff, "on")).toBe(false);
    expect(passesToolFilter(gatedButOff, "off")).toBe(true);
  });

  it("passes everything on 'all'", () => {
    expect(passesToolFilter(tool({ key: "rag/x", enabled: false }), "all")).toBe(true);
  });

  it("matches name and description, case-insensitively", () => {
    const row = tool({ key: "rag/sql_query", description: "Runs a READ-ONLY query" });
    expect(matchesToolQuery(row, "SQL")).toBe(true);
    expect(matchesToolQuery(row, "read-only")).toBe(true);
    expect(matchesToolQuery(row, "nope")).toBe(false);
    expect(matchesToolQuery(row, "  ")).toBe(true);
  });
});

describe("grouping", () => {
  const rows = [
    tool({ key: "arxiv/search_papers" }),
    tool({ key: "write_file", kind: "builtin", group: "Filesystem" }),
    tool({ key: "task", kind: "builtin", group: "Delegation" }),
    tool({ key: "rag/sql_query" }),
  ];

  it("puts prebuilt families before MCP servers", () => {
    const groups = groupTools(rows);
    expect(groups.map((g) => g.id)).toEqual(["Delegation", "Filesystem", "arxiv", "rag"]);
    expect(groups.filter((g) => g.builtin).map((g) => g.id)).toEqual([
      "Delegation",
      "Filesystem",
    ]);
  });

  it("groups MCP tools by their server", () => {
    const arxiv = groupTools(rows).find((g) => g.id === "arxiv");
    expect(arxiv?.tools.map((t) => t.name)).toEqual(["search_papers"]);
    expect(arxiv?.builtin).toBe(false);
  });

  it("counts the tools that are on", () => {
    const mixed = [
      tool({ key: "rag/a", enabled: true, approval: false }),
      tool({ key: "rag/b", enabled: false, approval: true }),
    ];
    const [group] = groupTools(mixed);
    expect(group.enabled).toBe(1);
  });

  it("drops a group whose every tool was filtered out", () => {
    // A server with nothing on screen is noise, not information.
    const groups = groupTools(rows, { query: "search_papers" });
    expect(groups.map((g) => g.id)).toEqual(["arxiv"]);
  });
});

describe("sources", () => {
  it("lists MCP servers alphabetically, then one Built-in entry", () => {
    const sources = toolSources([
      tool({ key: "write_file", kind: "builtin", group: "Filesystem" }),
      tool({ key: "tavily/search", enabled: false }),
      tool({ key: "arxiv/search_papers" }),
      tool({ key: "task", kind: "builtin", group: "Delegation" }),
    ]);
    expect(sources.map((s) => s.id)).toEqual(["arxiv", "tavily", BUILT_IN_SOURCE]);
    expect(sources.find((s) => s.id === "tavily")).toMatchObject({ enabled: 0, total: 1, builtin: false });
    expect(sources.at(-1)).toMatchObject({ label: "Built-in", total: 2, builtin: true });
  });

  it("keys your own servers by id and labels them by name (an unnamed remote one by its id without `r-`)", () => {
    const sources = toolSources([
      tool({ key: "r-7f3a/a", group: "Notion", serverId: "r-7f3a", serverKind: "remote" }),
      tool({ key: "r-0b2e/b", group: "Notion", serverId: "r-0b2e", serverKind: "remote" }),
      tool({ key: "r-9c1d/c", group: "r-9c1d", serverId: "r-9c1d", serverKind: "remote" }),
      tool({ key: "github/d", group: "GitHub", serverId: "github", serverKind: "catalogue" }),
    ]);
    expect(sources.map((s) => [s.id, s.label])).toEqual([
      ["r-9c1d", "9c1d"],
      ["github", "GitHub"],
      ["r-0b2e", "Notion"],
      ["r-7f3a", "Notion"],
    ]);
    expect(groupTools(sources.flatMap((s) => s.rows)).map((g) => g.label)).toEqual([
      "9c1d",
      "GitHub",
      "Notion",
      "Notion",
    ]);
  });

  it("has no Built-in entry when there are no built-ins", () => {
    expect(toolSources([tool({ key: "rag/a" })]).map((s) => s.id)).toEqual(["rag"]);
  });
});

describe("summarizeDescription", () => {
  it("keeps the first sentence and says there is more", () => {
    expect(summarizeDescription("Search the web. Returns up to ten results with snippets.")).toEqual({
      summary: "Search the web.",
      truncated: true,
    });
  });

  it("keeps a short description whole", () => {
    expect(summarizeDescription("  Reads a   file\n")).toEqual({ summary: "Reads a file", truncated: false });
  });

  it("cuts a long first sentence at a word boundary", () => {
    const long = `${"word ".repeat(60)}end.`;
    const { summary, truncated } = summarizeDescription(long);
    expect(truncated).toBe(true);
    expect(summary.endsWith("word…")).toBe(true);
    expect(summary.length).toBeLessThanOrEqual(141);
  });

  it("is empty for no description", () => {
    expect(summarizeDescription("")).toEqual({ summary: "", truncated: false });
  });
});

describe("countEnabled", () => {
  const rows = [
    tool({ key: "rag/a", enabled: true, approval: true }),
    tool({ key: "rag/b", enabled: false, approval: false }),
    tool({ key: "write_file", kind: "builtin", enabled: true, approval: true }),
  ];

  it("tallies the tools that are on, over the unfiltered set", () => {
    expect(countEnabled(rows)).toEqual({ enabled: 2, total: 3 });
  });
});
