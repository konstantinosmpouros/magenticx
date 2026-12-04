// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { ApprovalsTable } from "@/features/agents/components/detail/ApprovalsTable";
import { gateRowsFromTools, type GateRow } from "@/features/agents/lib/approvalGates";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { AgentToolRow } from "@/shared/lib/types";

/**
 * The Approvals tab (plan 39 A4): the tools that ask you first in the "Ask for
 * selected tools" mode — the rows built from the agent's tools, and the table.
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

  it("locks an untrusted server's tool on, with the bridge's reason, under the server's name", () => {
    const [untrusted, unnamed] = gateRowsFromTools([
      row({
        key: "r-7f3a/delete_page", kind: "mcp", group: "My Notion", category: "destructive",
        approval: true, approvalLocked: true, serverId: "r-7f3a", serverKind: "remote", trusted: false,
        approvalReason: "Asks: server not trusted",
      }),
      row({
        key: "r-9c1d/list", kind: "mcp", group: "r-9c1d", category: "read",
        serverId: "r-9c1d", serverKind: "remote", trusted: true, approvalReason: null,
      }),
    ]);
    expect(untrusted).toMatchObject({
      group: "My Notion", serverId: "r-7f3a", builtin: false, on: true,
      locked: true, gateable: true, untrusted: true, reason: "Asks: server not trusted",
    });
    // No display name: the id without its `r-` marker; trusted, so nothing locked.
    expect(unnamed).toMatchObject({ group: "9c1d", locked: false, gateable: true });
    expect(unnamed.untrusted).toBeUndefined();
    expect(unnamed.reason).toBeUndefined();
  });
});

describe("the table", () => {
  const rows = [
    gate({ name: "read_file", category: "read" }),
    gate({ name: "write_file", category: "change", on: true }),
    gate({ name: "present_artifact", category: "ux", gateable: false, group: "Output" }),
    gate({ name: "search", key: "tavily/search", builtin: false, group: "tavily", category: "read" }),
  ];
  const table = (list: GateRow[], onToggle = vi.fn()) =>
    render(
      <TooltipProvider>
        <ApprovalsTable rows={list} onToggle={onToggle} />
      </TooltipProvider>,
    );

  it("says it is the Ask for selected tools mode's list, counts the selected, and toggles one", () => {
    const onToggle = vi.fn();
    table(rows, onToggle);
    expect(screen.getByText(/Applies in the Ask for selected tools mode/)).toBeTruthy();
    const sources = screen.getByRole("navigation", { name: "Sources" });
    expect(within(sources).getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Built-in1 selected",
      "tavily0 selected",
    ]);
    // A helper never asks: there is nothing to set, so it is not listed.
    expect(screen.queryByText("present_artifact")).toBeNull();
    expect(screen.getByRole("switch", { name: "write_file: asks you" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("switch", { name: "read_file: asks you" }));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ name: "read_file" }), true);
  });

  it("shows a tool that asks whatever you set as Always asks, with no switch", () => {
    const untrusted = gate({
      name: "delete_page", key: "r-7f3a/delete_page", builtin: false, group: "My Notion",
      serverId: "r-7f3a", category: "destructive", on: true, locked: true, untrusted: true,
      reason: "Asks: server not trusted",
    });
    // A second server of yours with the same name stays its own source.
    const twin = gate({
      name: "search", key: "r-0b2e/search", builtin: false, group: "My Notion", serverId: "r-0b2e",
    });
    table([...rows, untrusted, twin]);
    const sources = within(screen.getByRole("navigation", { name: "Sources" })).getAllByRole("button");
    // Same name: ordered by id, so r-0b2e (the twin) comes first.
    expect(sources.map((b) => b.textContent)).toEqual([
      "Built-in1 selected", "My Notion0 selected", "My Notion1 selected", "tavily0 selected",
    ]);
    fireEvent.click(sources[2]!);
    const item = screen.getByText("delete_page").closest("li")!;
    expect(within(item).getByText("Always asks")).toBeTruthy();
    expect(within(item).queryByRole("switch")).toBeNull();
  });

  it("switches source and searches across every source", () => {
    table(rows);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.queryByText("read_file")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "file" } });
    expect(screen.getByText("read_file")).toBeTruthy();
    expect(screen.getByText("write_file")).toBeTruthy();
  });

  it("filters to the selected tools from the toolbar filter", async () => {
    table(rows);
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter tools" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Asks you/ }));
    expect(screen.getByText("write_file")).toBeTruthy();
    expect(screen.queryByText("read_file")).toBeNull();
  });
});
