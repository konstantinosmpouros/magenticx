// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ToolList } from "@/features/agents/components/detail/ToolList";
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

describe("ToolList", () => {
  it("opens on the first MCP server and shows only its tools", () => {
    render(<ToolList tools={rows} onToggle={vi.fn()} />);
    expect(screen.getByText("search_papers")).toBeTruthy();
    expect(screen.queryByText("search")).toBeNull();
    expect(screen.getByText("3 of 4 tools on.")).toBeTruthy();
  });

  it("turns a whole server off in one call, sending only that server's rows", () => {
    const onSetAll = vi.fn();
    render(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={onSetAll} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    fireEvent.click(screen.getByRole("button", { name: "Turn all off" }));
    expect(onSetAll).toHaveBeenCalledTimes(1);
    const [busyKey, sent, on] = onSetAll.mock.calls[0];
    expect(busyKey).toBe("source:tavily");
    expect(sent.map((r: AgentToolRow) => r.key)).toEqual(["tavily/search", "tavily/extract"]);
    expect(on).toBe(false);
  });

  it("disables Turn all on when everything is already on", () => {
    render(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Turn all on" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows built-ins as always on, without a switch or bulk actions", () => {
    render(<ToolList tools={rows} onToggle={vi.fn()} onSetAll={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("Built-in"));
    expect(screen.getByText("read_file")).toBeTruthy();
    expect(screen.getAllByText("Always on").length).toBeGreaterThan(0);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("button", { name: "Turn all off" })).toBeNull();
  });

  it("searches across every source", () => {
    render(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "search" } });
    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.getByText("search_papers")).toBeTruthy();
  });

  it("shows the first sentence and the rest on request", () => {
    render(<ToolList tools={rows} onToggle={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    expect(screen.getByText("Search the web.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(screen.getByText("Search the web. Returns ten results.")).toBeTruthy();
  });

  it("toggles one tool through its switch", () => {
    const onToggle = vi.fn();
    render(<ToolList tools={rows} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("switch", { name: "Disable search_papers" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ key: "arxiv/search_papers" }));
  });
});
