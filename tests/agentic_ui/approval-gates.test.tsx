// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { MemoryRouter } from "react-router-dom";

import { AgentApprovals } from "@/features/agents/components/detail/AgentApprovals";
import { gateRowsFromTools, type GateRow } from "@/features/agents/lib/approvalGates";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { AgentToolRow } from "@/shared/lib/types";

/**
 * The Approvals tab (plan 39 A4): the tools that ask you first in the "Ask for
 * selected tools" mode — the rows built from the agent's tools, and the cards
 * the agent page draws them in (the builder's own, `AskFirstList`).
 */

const gate = (over: Partial<GateRow> & { name: string }): GateRow => ({
  key: over.name,
  description: "",
  group: "Filesystem",
  builtin: true,
  category: "read",
  on: false,
  locked: false,
  gateable: true,
  ...over,
});

describe("the agent page's rows", () => {
  const row = (over: Partial<AgentToolRow> & { key: string }): AgentToolRow => ({
    name: over.key, description: "", category: "read", kind: "builtin", group: "Filesystem",
    declared: true, available: true, unavailableReason: null, enabled: true, approval: false,
    approvalLocked: false, serverInstalled: null, ...over,
  });

  it("lists only tools that are on, and marks helpers and execute", () => {
    const rows = gateRowsFromTools([
      row({ key: "read_file" }),
      row({ key: "tavily/search", kind: "mcp", group: "tavily", enabled: false }),
      row({ key: "execute", category: "execute", approvalLocked: true, approval: true }),
      row({ key: "ask_user", category: "ux", approvalLocked: true }),
    ]);
    expect(rows.map((r) => r.key)).toEqual(["read_file", "execute", "ask_user"]);
    expect(rows.find((r) => r.key === "execute")).toMatchObject({ locked: true, gateable: true });
    expect(rows.find((r) => r.key === "ask_user")).toMatchObject({ gateable: false });
  });

  it("gives a server's tool an ordinary switch under the server's name, whatever its trust", () => {
    const [never, unnamed] = gateRowsFromTools([
      row({
        key: "r-7f3a/delete_page", kind: "mcp", group: "My Notion", category: "destructive",
        approval: true, serverId: "r-7f3a", serverKind: "remote",
      }),
      row({
        key: "r-9c1d/list", kind: "mcp", group: "r-9c1d", category: "read",
        serverId: "r-9c1d", serverKind: "remote",
      }),
    ]);
    // Trust plays no part in approvals: nothing is locked, the switch is the user's.
    expect(never).toMatchObject({
      group: "My Notion", serverId: "r-7f3a", builtin: false, on: true, locked: false, gateable: true,
    });
    // No display name: the id without its `r-` marker.
    expect(unnamed).toMatchObject({ group: "9c1d", locked: false, gateable: true });
  });
});

describe("the Approvals cards", () => {
  const rows = [
    gate({ name: "read_file", category: "read" }),
    gate({ name: "write_file", category: "change", on: true }),
    gate({ name: "execute", category: "execute", on: true, locked: true }),
    gate({ name: "present_artifact", category: "ux", gateable: false, group: "Output" }),
    gate({ name: "search", key: "tavily/search", builtin: false, group: "tavily", category: "read" }),
    gate({ name: "extract", key: "tavily/extract", builtin: false, group: "tavily", category: "read", on: true }),
  ];
  const view = (props: Partial<Parameters<typeof AgentApprovals>[0]> = {}) =>
    render(
      <MemoryRouter>
        <TooltipProvider>
          <AgentApprovals rows={rows} onToggle={vi.fn()} {...props} />
        </TooltipProvider>
      </MemoryRouter>,
    );

  it("counts what asks, opens the built-ins, and toggles one tool", () => {
    const onToggle = vi.fn();
    view({ onToggle });
    expect(screen.getByText("3 ask")).toBeTruthy();
    expect(screen.getByText("1 used")).toBeTruthy();
    expect(screen.getByText("2 of 4 ask")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "write_file: asks you" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("switch", { name: "read_file: asks you" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ name: "read_file" }), true);
  });

  it("holds execute on and a helper off, each saying so in its line", () => {
    view();
    expect(screen.getByRole("switch", { name: "execute: asks you" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "present_artifact: asks you" })).toBeDisabled();
    expect(screen.getByText(/^Always asks/)).toBeTruthy();
    expect(screen.getByText(/^Never asks/)).toBeTruthy();
  });

  it("switches a whole server in one call, sending only the rows that change", () => {
    const onSetGroup = vi.fn();
    view({ onSetGroup });
    fireEvent.click(screen.getByRole("switch", { name: "tavily: ask before every tool" }));
    expect(onSetGroup).toHaveBeenCalledTimes(1);
    const [busyKey, sent, on] = onSetGroup.mock.calls[0];
    expect(busyKey).toBe("source:tavily");
    expect(sent.map((row: GateRow) => row.key)).toEqual(["tavily/search"]);
    expect(on).toBe(true);
  });

  it("searches across every card, opening each to its matches", () => {
    view();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "extr" } });
    expect(screen.getByRole("switch", { name: "extract: asks you" })).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "read_file: asks you" })).toBeNull();
  });

  it("marks the row being saved busy", () => {
    view({ togglingKey: "write_file" });
    expect(screen.getByRole("switch", { name: "write_file: asks you" })).toBeDisabled();
  });
});
