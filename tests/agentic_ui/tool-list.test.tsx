// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { ToolList } from "@/features/agents/components/detail/ToolList";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { AgentToolRow, McpServer } from "@/shared/lib/types";

/**
 * The agent page's Tools tab, drawn with the builder's cards: one card per
 * connector (its whole-connector switch one batch request), search and filter in one
 * bar, and the built-ins folded into one card without switches.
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

const rows = [
  tool({ key: "tavily/search", description: "Search the web. Returns ten results." }),
  tool({ key: "tavily/extract", enabled: false }),
  tool({ key: "arxiv/search_papers" }),
  tool({ key: "read_file", kind: "builtin", group: "Filesystem" }),
];

const renderList = (ui: ReactElement) =>
  render(
    <MemoryRouter>
      <TooltipProvider>{ui}</TooltipProvider>
    </MemoryRouter>,
  );

const exa: McpServer = {
  id: "exa", kind: "catalogue", catalogueId: "exa", name: "Exa", url: "https://mcp.exa.ai/mcp",
  transport: "streamable_http", authType: "none", authHeader: null, enabled: false, trusted: false,
  webSearch: true, health: "ok", lastCheckedAt: null, lastErrorCode: null,
  tools: [{ name: "web_search_exa", description: "Search with Exa", readOnly: true, destructive: false }],
  secret: null, oauth: null, pendingToolChange: null, key: null, logoHost: null, disabledTools: [], lastLatencyMs: null,
};

describe("ToolList", () => {
  it("draws one card per server with its count, closed until opened", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    expect(screen.getByText("2 on")).toBeTruthy();
    expect(screen.getByText("1 of 2 on")).toBeTruthy();
    expect(screen.queryByText("extract")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show tavily's tools" }));
    expect(screen.getByText("extract")).toBeTruthy();
    expect(screen.getByText("Search the web. Returns ten results.")).toBeTruthy();
  });

  it("turns a whole server on in one call, sending only the rows that change", () => {
    const onSetAll = vi.fn();
    renderList(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={onSetAll} />);
    // On only when every tool is: with one of two on it stands off, never half-way.
    const whole = screen.getByRole("switch", { name: "tavily: switch every tool on" });
    expect(whole).toHaveAttribute("aria-checked", "false");
    fireEvent.click(whole);
    expect(onSetAll).toHaveBeenCalledTimes(1);
    const [busyKey, sent, on] = onSetAll.mock.calls[0];
    expect(busyKey).toBe("source:tavily");
    expect(sent.map((r: AgentToolRow) => r.key)).toEqual(["tavily/extract"]);
    expect(on).toBe(true);
  });

  it("keys the whole-server switch by the server's id, and shows a busy card", () => {
    const mine = [
      ...rows,
      tool({ key: "r-7f3a/delete_page", group: "My Notion", enabled: true, serverId: "r-7f3a", serverKind: "remote" }),
    ];
    const onSetAll = vi.fn();
    const { rerender } = renderList(<ToolList tools={mine} onToggle={vi.fn()} onSetAll={onSetAll} />);
    fireEvent.click(screen.getByRole("switch", { name: "My Notion: switch every tool off" }));
    expect(onSetAll.mock.calls[0]?.[0]).toBe("source:r-7f3a");
    rerender(
      <MemoryRouter>
        <TooltipProvider>
          <ToolList tools={mine} onToggle={vi.fn()} onSetAll={onSetAll} togglingKey="source:r-7f3a" />
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole("switch", { name: "My Notion: switch every tool off" })).toBeDisabled();
  });

  it("shows a server that is off as such, with a link to Plugins and no live switch", () => {
    renderList(<ToolList tools={rows} servers={[exa]} onToggle={vi.fn()} pluginsHref="/plugins" />);
    expect(screen.getByText("Off in Plugins")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Open Plugins/ }).getAttribute("href")).toBe("/plugins");
    expect(screen.getByRole("switch", { name: "Exa: switch every tool on" })).toBeDisabled();
  });

  it("folds the built-ins into one card, without switches", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={vi.fn()} />);
    expect(screen.getByText("1 tool every agent has")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /read_file/ })).toBeNull();
  });

  it("searches across every server, opening each to its matches", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "search" } });
    expect(screen.getByRole("switch", { name: "search: on for this agent" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "search_papers: on for this agent" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: /extract/ })).toBeNull();
  });

  it("filters to the tools that are off from the filter in the search bar", async () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Filter tools" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Off" }));
    expect(screen.getByRole("button", { name: "Filter tools (1 on)" })).toBeTruthy();
    expect(screen.getByText(/Showing tools that are off · 1 tool/)).toBeTruthy();
    expect(screen.getByRole("switch", { name: "extract: off for this agent" })).toBeTruthy();
  });

  it("toggles one tool through its switch", () => {
    const onToggle = vi.fn();
    renderList(<ToolList tools={rows} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: "Show arxiv's tools" }));
    fireEvent.click(screen.getByRole("switch", { name: "search_papers: on for this agent" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ key: "arxiv/search_papers" }));
  });

  it("keeps every connector in one section, whichever way it is let in, and lets this agent give a tool up", () => {
    const gmail: McpServer = { ...exa, id: "gmail", catalogueId: "gmail", name: "Gmail", authType: "oauth", enabled: true, webSearch: false, oauth: { state: "connected" } };
    const mail = [tool({ key: "gmail/search_threads", serverId: "gmail", declared: false }), tool({ key: "gmail/get_thread", serverId: "gmail", declared: false })];
    const onToggle = vi.fn();
    renderList(<ToolList tools={[...rows, ...mail]} servers={[gmail]} onToggle={onToggle} pluginsHref="/plugins" />);
    const section = screen.getByRole("region", { name: "Connectors" });
    expect(within(section).getByText("Gmail")).toBeTruthy();
    expect(within(section).getByText("tavily")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "MCP servers" })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Show Gmail's tools" }));
    fireEvent.click(within(section).getByRole("switch", { name: /get_thread/ }));
    expect(onToggle).toHaveBeenCalledWith(mail[1]);
  });

});
