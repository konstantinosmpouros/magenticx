// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { ToolList } from "@/features/agents/components/detail/ToolList";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { AgentToolRow } from "@/shared/lib/types";

/**
 * The agent page's Tools tab: sources on the left, the chosen source's tools
 * on the right, one search across all of them, and "Turn all on / off" per
 * MCP server. Built-ins are always on and never get a switch.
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

/** The filter is the shared toolbar button, whose tooltip needs the app's provider. */
const renderList = (ui: ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);

describe("ToolList", () => {
  it("filters on or off from the toolbar filter menu, each choice with its count", async () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter tools" }), { key: "Enter" });
    const off = await screen.findByRole("menuitemradio", { name: /Off/ });
    expect(within(off).getByText("1")).toBeTruthy();
    fireEvent.click(off);
    expect(screen.getByText("extract")).toBeTruthy();
    expect(screen.queryByText("search")).toBeNull();
    expect(screen.getByRole("button", { name: "Filter: Off" })).toBeTruthy();
  });


  it("opens on the first MCP server and shows only its tools", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    expect(screen.getByText("search_papers")).toBeTruthy();
    expect(screen.queryByText("search")).toBeNull();
  });

  it("turns a whole server off in one call, sending only that server's rows", () => {
    const onSetAll = vi.fn();
    renderList(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={onSetAll} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    fireEvent.click(screen.getByRole("button", { name: "Turn all off" }));
    expect(onSetAll).toHaveBeenCalledTimes(1);
    const [busyKey, sent, on] = onSetAll.mock.calls[0];
    expect(busyKey).toBe("source:tavily");
    expect(sent.map((r: AgentToolRow) => r.key)).toEqual(["tavily/search", "tavily/extract"]);
    expect(on).toBe(false);
  });

  it("disables Turn all on when everything is already on", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Turn all on" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows built-ins as always on, without a switch or bulk actions", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("Built-in"));
    expect(screen.getByText("read_file")).toBeTruthy();
    expect(screen.getAllByText("Always on").length).toBeGreaterThan(0);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn all off" })).toBeNull();
  });

  it("searches across every source", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "search" } });
    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.getByText("search_papers")).toBeTruthy();
  });

  it("shows the first sentence and the rest on request", () => {
    renderList(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    expect(screen.getByText("Search the web.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Search the web. Returns ten results.")).toBeTruthy();
  });

  it("groups your own servers under their name and shows an untrusted tool's locked gate with the reason", () => {
    const mine = [
      ...rows,
      tool({
        key: "r-7f3a/delete_page", group: "My Notion", category: "destructive", enabled: false,
        approval: true, approvalLocked: true, serverId: "r-7f3a", serverKind: "remote", trusted: false,
        approvalReason: "Asks: server not trusted", serverInstalled: true,
      }),
      // No display name: the bridge sends the id as the group.
      tool({ key: "r-9c1d/list", group: "r-9c1d", serverId: "r-9c1d", serverKind: "remote", trusted: true }),
    ];
    const onSetAll = vi.fn();
    renderList(<ToolList tools={mine} onToggle={vi.fn()} onSetAll={onSetAll} />);

    const nav = screen.getByRole("navigation", { name: "Sources" });
    expect(within(nav).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "9c1d1/1", "arxiv1/1", "My Notion0/1", "tavily1/2", "Built-in",
    ]);
    fireEvent.click(within(nav).getByText("My Notion"));
    expect(screen.getByRole("heading", { name: "My Notion" })).toBeTruthy();
    const item = screen.getByText("delete_page").closest("li")!;
    expect(within(item).getByText("Asks: server not trusted")).toBeTruthy();
    expect(within(item).queryByText("Asks first")).toBeNull();
    // Whether the agent may use it is still yours to switch.
    expect(within(item).getByRole("switch", { name: "Enable delete_page" })).toBeTruthy();

    // The bulk switch is keyed by the server's id, not its name.
    fireEvent.click(screen.getByRole("button", { name: "Turn all on" }));
    expect(onSetAll.mock.calls[0]?.[0]).toBe("source:r-7f3a");
  });

  it("toggles one tool through its switch", () => {
    const onToggle = vi.fn();
    renderList(<ToolList tools={rows} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("switch", { name: "Disable search_papers" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ key: "arxiv/search_papers" }));
  });
});
