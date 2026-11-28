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
