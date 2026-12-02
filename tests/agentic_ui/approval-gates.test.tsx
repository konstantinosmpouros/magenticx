// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

import { ApprovalsTable } from "@/features/agents/components/detail/ApprovalsTable";
import { gateOutcome, gateRowsFromTools, type GateRow } from "@/features/agents/lib/approvalGates";
import type { AgentToolRow } from "@/shared/lib/types";

/**
 * "Ask first" per tool (plan 39 A4): what a row does under the current mode —
 * the agents service's rule, mirrored so "Now:" never lies — and the table.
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

describe("what a tool does now", () => {
  const read = gate({ name: "read_file", category: "read" });
  const write = gate({ name: "write_file", category: "change" });
  const exec = gate({ name: "execute", category: "execute", locked: true });
  const helper = gate({ name: "present_artifact", category: "ux", gateable: false });
  const gatedRead = gate({ name: "grep", category: "read", on: true });

  it.each([
    ["always_ask", ["asks", "asks", "asks", "never", "asks"]],
    ["ask_changes", ["runs", "asks", "asks", "never", "asks"]],
    ["ask_selected", ["runs", "runs", "asks", "never", "asks"]],
    ["autopilot", ["runs", "runs", "runs", "never", "runs"]],
  ] as const)("under %s", (mode, expected) => {
    expect([read, write, exec, helper, gatedRead].map((row) => gateOutcome(row, mode))).toEqual(expected);
  });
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
    // Untrusted asks even in Autopilot, unlike `execute`.
    expect(gateOutcome(untrusted, "autopilot")).toBe("asks");
    expect(gateOutcome(untrusted, "ask_selected")).toBe("asks");
    expect(gateOutcome(unnamed, "autopilot")).toBe("runs");
  });
});

describe("the table", () => {
  const rows = [
    gate({ name: "read_file", category: "read" }),
    gate({ name: "write_file", category: "change", on: true }),
    gate({ name: "present_artifact", category: "ux", gateable: false, group: "Output" }),
    gate({ name: "search", key: "tavily/search", builtin: false, group: "tavily", category: "read" }),
  ];

  it("shows sources, what each tool does now, and toggles a gate", () => {
    const onToggle = vi.fn();
    render(<ApprovalsTable rows={rows} mode="ask_selected" onToggle={onToggle} />);

    const sources = screen.getByRole("navigation", { name: "Sources" });
    expect(within(sources).getAllByRole("button").map((b) => b.textContent)).toEqual(["Built-in1/3", "tavily0/1"]);
    expect(screen.getByText("Your current mode is", { exact: false }).textContent).toContain("Ask for selected tools");
    // Under "Ask for selected tools": the gated write asks, the read runs, the helper never asks.
    const write = screen.getByText("write_file").closest("li")!;
    expect(within(write).getByText("Now: asks")).toBeTruthy();
    expect(within(screen.getByText("read_file").closest("li")!).getByText("Now: runs")).toBeTruthy();
    expect(within(screen.getByText("present_artifact").closest("li")!).getByText("Now: never asks")).toBeTruthy();

    fireEvent.click(within(screen.getByText("read_file").closest("li")!).getByRole("switch"));
    expect(onToggle).toHaveBeenCalledWith(expect.objectContaining({ name: "read_file" }), true);
  });

  it("shows an untrusted server's tool as locked, with the reason, grouped under its name", () => {
    const untrusted = gate({
      name: "delete_page", key: "r-7f3a/delete_page", builtin: false, group: "My Notion",
      serverId: "r-7f3a", category: "destructive", on: true, locked: true, untrusted: true,
      reason: "Asks: server not trusted",
    });
    // A second server of yours with the same name stays its own source.
    const twin = gate({
      name: "search", key: "r-0b2e/search", builtin: false, group: "My Notion", serverId: "r-0b2e",
    });
    render(<ApprovalsTable rows={[...rows, untrusted, twin]} mode="autopilot" onToggle={vi.fn()} />);

    const sources = within(screen.getByRole("navigation", { name: "Sources" })).getAllByRole("button");
    // Same name: ordered by id, so r-0b2e (the twin) comes first.
    expect(sources.map((b) => b.textContent)).toEqual(["Built-in1/3", "My Notion0/1", "My Notion1/1", "tavily0/1"]);
    fireEvent.click(sources[2]!);
    const item = screen.getByText("delete_page").closest("li")!;
    expect(within(item).getByText("Asks: server not trusted")).toBeTruthy();
    expect(within(item).getByText("Locked")).toBeTruthy();
    expect(within(item).queryByRole("switch")).toBeNull();
    // Still asks in Autopilot.
    expect(within(item).getByText("Now: asks")).toBeTruthy();
  });

  it("says Ask first has no effect in Always ask and Autopilot", () => {
    render(<ApprovalsTable rows={rows} mode="autopilot" onToggle={vi.fn()} />);
    expect(screen.getByText(/in this mode it has no effect/)).toBeTruthy();
  });

  it("switches source and searches across every source", () => {
    render(<ApprovalsTable rows={rows} mode="ask_changes" onToggle={vi.fn()} />);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"));
    expect(screen.getByText("search")).toBeTruthy();
    expect(screen.queryByText("read_file")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search tools"), { target: { value: "file" } });
    expect(screen.getByText("read_file")).toBeTruthy();
    expect(screen.getByText("write_file")).toBeTruthy();
  });
});
