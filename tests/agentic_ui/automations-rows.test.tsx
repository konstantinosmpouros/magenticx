// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listWorkflowRuns: vi.fn(), updateScheduledTask: vi.fn() }));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { RunStrip } from "@/features/automations/components/automations_parts/RunStrip";
import {
  RUN_STRIP_FETCH_CAP,
  RUN_STRIP_LENGTH,
  runStripNeedsRead,
  runStripTicks,
} from "@/features/automations/lib/runStrip";
import {
  resetWorkflowRunStrips,
  useWorkflowRunStrips,
} from "@/features/automations/hooks/useWorkflowRunStrips";
import type {
  Agent,
  ScheduleAutomationItem,
  ScheduledTask,
  Workflow,
  WorkflowLastRun,
  WorkflowRun,
  WorkflowRunTick,
} from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { AutomationsPageInShell } from "./scheduleFixture";
import { r5Fields } from "./workflowFixture";

/**
 * The Automations rows of plan 50 R1.
 *
 * Pinned: a row's status sits on its right as one compact chip (data-status),
 * a workflow row adds its run strip (oldest left; desktop), a quick Run and a
 * chip that opens its newest run; Pause / Resume moved into ⋯; the next run
 * stays in the meta line; Schedules and Workflows are never mixed (each area
 * renders only its own kind, whatever the other list holds); on a phone ⋯
 * opens a bottom sheet with a drag handle whose actions run. The strip's
 * data: newest from `lastRun`, older from one bounded runs read per
 * workflow, never read again until a workflow runs again.
 */

const Bot = () => <svg aria-hidden />;
const agents = [{ id: "a1", name: "Research Analyst", icon: Bot, isActive: true }] as unknown as Agent[];

const task = (over: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id: "t1",
  agentId: "a1",
  agentName: "Research Analyst",
  title: "Morning briefing",
  prompt: "Brief me",
  targetMode: "bound",
  notify: true,
  approvalMode: "ask_selected",
  scheduleKind: "cron",
  scheduleSpec: { cron_expr: "0 9 * * 1-5" },
  timezone: "UTC",
  status: "active",
  nextRunAt: new Date(Date.now() + 3600e3),
  lastRunAt: null,
  runCount: 0,
  createdAt: new Date(),
  updatedAt: new Date(),
  isUnread: false,
  isWaiting: false,
  usedAt: new Date(),
  nested: [],
  ...over,
});
const item = (over: Partial<ScheduledTask> = {}): ScheduleAutomationItem => ({ kind: "schedule", task: task(over) });

const lastRun = (id: string, status: WorkflowLastRun["status"]): WorkflowLastRun => ({
  id,
  status,
  startedAt: new Date(Date.now() - 600e3).toISOString(),
  finishedAt: null,
  trigger: "manual",
});

const workflow = (over: Partial<Workflow> = {}): Workflow => ({
  id: "wf-1",
  name: "Deploy",
  description: "Ships the build",
  spec: null,
  latestVersionNo: 3,
  ...r5Fields(3),
  createdAt: null,
  updatedAt: null,
  lastRun: null,
  ...over,
});

const ticks = (...statuses: WorkflowRunTick["status"][]): WorkflowRunTick[] =>
  statuses.map((status, i) => ({ id: `r${i}`, status }));

function renderPage(props: Partial<React.ComponentProps<typeof AutomationsPageInShell>> = {}) {
  const handlers = {
    onCreate: vi.fn(async () => task({ id: "new" })),
    onDelete: vi.fn(async () => {}),
    onOpenResult: vi.fn(),
  };
  render(
    <SidebarProvider>
      <AutomationsPageInShell items={[]} loading={false} error={null} agents={agents} {...handlers} {...props} />
    </SidebarProvider>,
  );
  return handlers;
}

/** A phone-width screen: useIsMobile's max-width query matches. */
function asPhone() {
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

afterEach(() => vi.restoreAllMocks());

describe("the run strip", () => {
  it("draws the last runs oldest first, each by status, with a spoken summary", () => {
    render(<RunStrip ticks={ticks("succeeded", "failed", "running")} />);
    const strip = screen.getByRole("img", { name: "Last runs: succeeded, failed, running" });
    expect([...strip.querySelectorAll("i")].map((tick) => tick.dataset.runStatus)).toEqual([
      "succeeded",
      "failed",
      "running",
    ]);
  });

  it("draws nothing for a workflow that never ran", () => {
    render(<RunStrip ticks={[]} />);
    expect(screen.queryByTestId("run-strip")).toBeNull();
  });

  it("takes the newest run from lastRun and the rest from the read, capped", () => {
    // `known` is newest first; the strip is oldest first.
    const known: WorkflowRunTick[] = [
      { id: "r3", status: "running" },
      { id: "r2", status: "failed" },
      { id: "r1", status: "succeeded" },
    ];
    // The poll says r3 finished: its tick follows lastRun, not the old read.
    expect(runStripTicks(lastRun("r3", "succeeded"), known).map((t) => `${t.id}:${t.status}`)).toEqual([
      "r1:succeeded",
      "r2:failed",
      "r3:succeeded",
    ]);
    // A run newer than the read leads it.
    expect(runStripTicks(lastRun("r4", "queued"), known).at(-1)).toEqual({ id: "r4", status: "queued" });
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, status: "succeeded" as const }));
    expect(runStripTicks(null, many)).toHaveLength(RUN_STRIP_LENGTH);
    expect(runStripNeedsRead({ lastRun: null }, undefined)).toBe(false);
    expect(runStripNeedsRead({ lastRun: lastRun("r3", "running") }, known)).toBe(false);
    expect(runStripNeedsRead({ lastRun: lastRun("r4", "running") }, known)).toBe(true);
  });
});

describe("workflow rows", () => {
  it("put the strip, one compact chip, Run and ⋯ on the right; the chip opens the newest run", async () => {
    const onOpenWorkflowRun = vi.fn();
    const onRunWorkflow = vi.fn(async () => {});
    renderPage({
      area: "workflows",
      workflows: [
        workflow({
          lastRun: lastRun("run-9", "failed"),
          schedule: {
            status: "active",
            kind: "interval",
            spec: { interval_seconds: 900 },
            timezone: null,
            nextRunAt: new Date(Date.now() + 240e3).toISOString(),
            lastRunAt: null,
            lastRunStatus: null,
          },
        }),
      ],
      workflowRunStrips: { "wf-1": ticks("succeeded", "failed") },
      onOpenWorkflowRun,
      onRunWorkflow,
    });
    const row = screen.getByTestId("automation-row");
    expect(within(row).getByRole("img", { name: "Last runs: succeeded, failed" })).toBeInTheDocument();
    // One chip, after the body (on the right), at the compact size.
    const chip = row.querySelector("[data-status]") as HTMLElement;
    expect(chip).toHaveAttribute("data-status", "Failed");
    expect(chip.className).toContain("h-[18px]");
    expect(row.querySelectorAll("[data-status]")).toHaveLength(1);
    // The next run is in the meta line.
    expect(within(row).getByTestId("workflow-meta-line")).toHaveTextContent(/Next in 4 min/);
    fireEvent.click(within(row).getByRole("button", { name: "Open the last run: Failed" }));
    expect(onOpenWorkflowRun).toHaveBeenCalledWith("wf-1", "run-9");
    fireEvent.click(within(row).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(onRunWorkflow).toHaveBeenCalledWith("wf-1"));
  });

  it("offer Run first in ⋯, then Open, Edit in builder, the schedule, Delete", async () => {
    renderPage({
      area: "workflows",
      workflows: [
        workflow({
          schedule: {
            status: "paused",
            kind: "interval",
            spec: { interval_seconds: 900 },
            timezone: null,
            nextRunAt: null,
            lastRunAt: null,
            lastRunStatus: null,
          },
        }),
      ],
      onSetWorkflowSchedulePaused: vi.fn(async () => {}),
    });
    fireEvent.keyDown(screen.getByRole("button", { name: "More for Deploy" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
      "Run",
      "Open",
      "Edit in builder",
      "Resume schedule",
      "Delete",
    ]);
  });

  it("say Not run (no strip, plain chip) for a workflow that never ran", () => {
    renderPage({ area: "workflows", workflows: [workflow()], onOpenWorkflowRun: vi.fn() });
    const row = screen.getByTestId("automation-row");
    expect(within(row).queryByTestId("run-strip")).toBeNull();
    expect(within(row).getByText("Not run")).toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /Open the last run/ })).toBeNull();
  });
});

describe("schedule rows", () => {
  it("show each state as one compact chip on the right, and no run strip", () => {
    renderPage({
      items: [
        item({ id: "t1", title: "Live", liveStatus: "running" }),
        item({ id: "t2", title: "Rest", status: "paused" }),
        item({ id: "t3", title: "Broke", status: "failed", lastRunStatus: "failed", lastRunAt: new Date() }),
        item({ id: "t4", title: "Fresh" }),
      ],
    });
    const rows = screen.getAllByTestId("automation-row");
    const chips = rows.map((row) => row.querySelector("[data-status]")?.getAttribute("data-status"));
    expect(chips).toEqual(["Running", "Paused", "Failed", "Active"]);
    expect(screen.queryByTestId("run-strip")).toBeNull();
    // No Pause / Run button on the row itself: they live in ⋯.
    expect(within(rows[3]!).queryByRole("button", { name: "Pause" })).toBeNull();
    expect(within(rows[3]!).queryByRole("button", { name: "Run" })).toBeNull();
    // The next run is in the meta line.
    expect(within(rows[3]!).getByText(/^Next in/)).toBeInTheDocument();
  });
});

describe("the two areas", () => {
  it("never mix: each area shows only its own kind", () => {
    const both = { items: [item()], workflows: [workflow()] };
    renderPage({ ...both, area: "schedules" });
    const scheduleRows = screen.getAllByTestId("automation-row");
    expect(scheduleRows.map((row) => row.dataset.automationKind)).toEqual(["schedule"]);
    expect(screen.queryByText("Deploy")).toBeNull();
  });

  it("never mix in the Workflows area either", () => {
    renderPage({ items: [item()], workflows: [workflow()], area: "workflows" });
    expect(screen.getAllByTestId("automation-row").map((row) => row.dataset.automationKind)).toEqual([
      "workflow",
    ]);
    expect(screen.queryByText("Morning briefing")).toBeNull();
    expect(screen.queryByText(/Everything/)).toBeNull();
  });
});

describe("on a phone", () => {
  it("opens a row's actions as a bottom sheet with a drag handle, and runs the one picked", async () => {
    asPhone();
    api.updateScheduledTask.mockResolvedValue(task());
    renderPage({ items: [item()] });
    fireEvent.click(screen.getByRole("button", { name: "More for Morning briefing" }));
    const sheet = await screen.findByRole("dialog");
    expect(sheet.querySelector("[data-sheet-handle]")).not.toBeNull();
    expect(within(sheet).getByText("Morning briefing")).toBeInTheDocument();
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(within(sheet).getByRole("button", { name: "Pause" }));
    await waitFor(() => expect(api.updateScheduledTask).toHaveBeenCalledWith("u1", "t1", { status: "paused" }));
  });

  it("asks before a delete picked in the sheet", async () => {
    asPhone();
    const h = renderPage({ items: [item()] });
    fireEvent.click(screen.getByRole("button", { name: "More for Morning briefing" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Delete this schedule?", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(h.onDelete).not.toHaveBeenCalled();
  });
});

describe("useWorkflowRunStrips", () => {
  const page = (...statuses: WorkflowRun["status"][]) => ({
    items: statuses.map((status, i) => ({ id: `r${i}`, status }) as WorkflowRun),
    nextCursor: null,
  });

  beforeEach(() => {
    resetWorkflowRunStrips();
    api.listWorkflowRuns.mockReset();
    useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  });

  it("reads only workflows that ran, at most the cap, and not again until one runs again", async () => {
    api.listWorkflowRuns.mockImplementation(async () => page("running", "succeeded", "failed"));
    const ran = Array.from({ length: RUN_STRIP_FETCH_CAP + 3 }, (_, i) =>
      workflow({ id: `wf-${i}`, lastRun: lastRun("r0", "running") }),
    );
    const list = [workflow({ id: "never" }), ...ran];
    const { result, rerender } = renderHook(({ workflows }) => useWorkflowRunStrips(workflows), {
      initialProps: { workflows: list },
    });
    await waitFor(() => expect(api.listWorkflowRuns).toHaveBeenCalledTimes(RUN_STRIP_FETCH_CAP));
    expect(api.listWorkflowRuns).not.toHaveBeenCalledWith("u1", "never");
    await waitFor(() => expect(result.current["wf-0"]).toHaveLength(3));
    // Oldest first; the newest is lastRun's.
    expect(result.current["wf-0"]!.map((tick) => tick.status)).toEqual(["failed", "succeeded", "running"]);
    // Past the cap: the newest run alone. Never ran: nothing.
    expect(result.current[`wf-${RUN_STRIP_FETCH_CAP + 1}`]).toHaveLength(1);
    expect(result.current.never).toEqual([]);

    // A poll with the same runs reads nothing; a new run on one workflow reads that one.
    const polled = list.map((entry) => ({ ...entry }));
    await act(async () => rerender({ workflows: polled }));
    expect(api.listWorkflowRuns).toHaveBeenCalledTimes(RUN_STRIP_FETCH_CAP);
    const ranAgain = polled.map((entry) =>
      entry.id === "wf-1" ? { ...entry, lastRun: lastRun("r-new", "queued") } : entry,
    );
    await act(async () => rerender({ workflows: ranAgain }));
    await waitFor(() => expect(api.listWorkflowRuns).toHaveBeenCalledTimes(RUN_STRIP_FETCH_CAP + 1));
    // Live runs only, like `lastRun` (plan 50 R7: test runs never show on the row).
    expect(api.listWorkflowRuns).toHaveBeenLastCalledWith("u1", "wf-1", null, "live");
  });

  it("keeps the newest run when a read fails, and reads nothing while signed out", async () => {
    api.listWorkflowRuns.mockRejectedValue(new Error("429"));
    const { result } = renderHook(() =>
      useWorkflowRunStrips([workflow({ lastRun: lastRun("r9", "failed") })]),
    );
    await waitFor(() => expect(api.listWorkflowRuns).toHaveBeenCalledTimes(1));
    expect(result.current["wf-1"]).toEqual([{ id: "r9", status: "failed" }]);

    resetWorkflowRunStrips();
    api.listWorkflowRuns.mockReset();
    useWorkspaceStore.setState({ userId: null });
    renderHook(() => useWorkflowRunStrips([workflow({ lastRun: lastRun("r9", "failed") })]));
    await act(async () => {});
    expect(api.listWorkflowRuns).not.toHaveBeenCalled();
  });
});
