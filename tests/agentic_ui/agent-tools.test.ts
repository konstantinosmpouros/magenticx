import { describe, expect, it } from "vitest";

import { serverIdOf, serverLabelOf } from "@/features/agents/lib/agentTools";
import { gateRowsFromTools } from "@/features/agents/lib/approvalGates";
import { BUILT_IN_GROUP, agentToolGroups, gateTabGroups, visibleGroups } from "@/features/agents/lib/toolGroups";
import { summarizeDescription } from "@/shared/lib/utils";
import type { AgentToolRow, McpServer } from "@/shared/lib/types";

/**
 * The agent page's Tools and Approvals cards (`toolGroups.ts`): one card per
 * MCP server the user has (then any only the definition names), the built-ins
 * apart; and the source helpers they key on.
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

const server = (over: Partial<McpServer> & { id: string }): McpServer => ({
  kind: "catalogue",
  catalogueId: over.id,
  name: over.id,
  url: `https://${over.id}.example.com/mcp`,
  transport: "streamable_http",
  authType: "none",
  authHeader: null,
  enabled: true,
  trusted: false,
  webSearch: false,
  health: "ok",
  lastCheckedAt: null,
  lastErrorCode: null,
  tools: [],
  secret: null,
  oauth: null,
  pendingToolChange: null,
  key: null,
  logoHost: null,
  disabledTools: [],
  lastLatencyMs: null,
  ...over,
});

describe("sources", () => {
  it("keys your own servers by id and labels them by name (an unnamed remote one by its id without `r-`)", () => {
    const rows = [
      tool({ key: "r-7f3a/a", group: "Notion", serverId: "r-7f3a", serverKind: "remote" }),
      tool({ key: "r-9c1d/c", group: "r-9c1d", serverId: "r-9c1d", serverKind: "remote" }),
      tool({ key: "github/d", group: "GitHub", serverId: "github", serverKind: "catalogue" }),
    ];
    expect(rows.map((row) => [serverIdOf(row), serverLabelOf(row)])).toEqual([
      ["r-7f3a", "Notion"],
      ["r-9c1d", "9c1d"],
      ["github", "GitHub"],
    ]);
  });
});

describe("the agent page's Tools cards", () => {
  const rows = [
    tool({ key: "tavily/search", group: "Tavily", serverId: "tavily" }),
    tool({ key: "tavily/extract", group: "Tavily", serverId: "tavily", enabled: false }),
    tool({ key: "rag/lookup", group: "rag", available: false, unavailableReason: "Server not installed" }),
    tool({ key: "read_file", kind: "builtin" }),
  ];
  const servers = [
    server({ id: "tavily", name: "Tavily" }),
    server({ id: "exa", name: "Exa", enabled: false, tools: [{ name: "web_search", description: "", readOnly: true, destructive: false }] }),
  ];

  it("lists every server you have, in your order, then one only the definition names; never the built-ins", () => {
    const groups = agentToolGroups(rows, servers);
    expect(groups.map((group) => group.id)).toEqual(["tavily", "exa", "rag"]);
    expect(groups[0].rows.map((row) => [row.name, row.on])).toEqual([
      ["extract", false],
      ["search", true],
    ]);
    // A server that is off lists its own tools, can't be switched, and says why.
    expect(groups[1].block?.label).toBe("Off in Plugins");
    expect(groups[1].rows).toEqual([expect.objectContaining({ key: "exa/web_search", on: false })]);
    // A tool the agent can't use now is held, with the reason in its line.
    expect(groups[2].rows[0]).toMatchObject({ locked: true, lockLabel: "Server not installed" });
  });

  it("narrows to the tools a search or Show filter keeps, opening each card to them", () => {
    const groups = agentToolGroups(rows, servers);
    const shown = visibleGroups(groups, { query: "", show: "off", picked: new Set() });
    expect(shown.map((group) => [group.id, group.visible.map((row) => row.name)])).toEqual([
      ["tavily", ["extract"]],
      ["exa", ["web_search"]],
    ]);
    expect(shown.every((group) => group.narrowed)).toBe(true);
  });
});

describe("the agent page's Approvals cards", () => {
  it("puts each server's tools in its card and the built-ins apart: execute always asks, a helper never does", () => {
    const gates = gateRowsFromTools([
      tool({ key: "tavily/search", group: "Tavily", serverId: "tavily", approval: true }),
      tool({ key: "execute", kind: "builtin", category: "execute", approval: true, approvalLocked: true }),
      tool({ key: "write_todos", kind: "builtin", category: "ux", approvalLocked: true }),
      tool({ key: "write_file", kind: "builtin", category: "change" }),
    ]);
    const { servers, builtin } = gateTabGroups(gates, [server({ id: "tavily", name: "Tavily" })]);
    expect(servers.map((group) => [group.name, group.rows.map((row) => row.key)])).toEqual([["Tavily", ["tavily/search"]]]);
    expect(builtin?.id).toBe(BUILT_IN_GROUP);
    expect(builtin?.rows.map((row) => [row.key, row.on, row.locked, row.lockLabel ?? null])).toEqual([
      ["execute", true, true, "Always asks"],
      ["write_todos", false, true, "Never asks"],
      ["write_file", false, false, null],
    ]);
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
