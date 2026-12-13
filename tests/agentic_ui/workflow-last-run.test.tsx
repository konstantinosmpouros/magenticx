// @vitest-environment happy-dom
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkflowRow } from "@/features/automations/components/automations_parts/WorkflowRow";
import { workflowRowMeta, workflowRunStatus } from "@/features/automations/lib/rows";
import {
  WORKFLOWS_RUNNING_POLL_MS,
  useWorkflows,
} from "@/features/workflows/hooks/useWorkflows";
import { WorkflowListSchema, WorkflowSchema } from "@/shared/lib/schemas";
import type { Workflow, WorkflowLastRun, WorkflowSchedule } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { r5Fields } from "./workflowFixture";

/**
 * A workflow row's status and "Last run …" come from its newest run of any
 * trigger (`lastRun`), not only from its schedule's last fire. Pinned: the
 * chip and meta line of a workflow run only by hand, of a scheduled one and of
 * one never run; an older bridge's payload (no `lastRun`) still parses and
 * reads as before; and the list reloads while a run is active — never while
 * the tab is hidden — and stops once nothing runs.
 */

const api = vi.hoisted(() => ({ listWorkflows: vi.fn() }));
vi.mock("@/shared/lib/api", () => api);

const now = new Date("2026-11-04T10:00:00Z");

const lastRun = (patch: Partial<WorkflowLastRun> = {}): WorkflowLastRun => ({
  id: "run-1",
  status: "succeeded",
  startedAt: "2026-11-04T08:00:00Z",
  finishedAt: "2026-11-04T08:01:00Z",
  trigger: "manual",
  ...patch,
});

const schedule = (patch: Partial<WorkflowSchedule> = {}): WorkflowSchedule => ({
  status: "active",
  kind: "cron",
  spec: { cron_expr: "0 9 * * 1-5" },
  timezone: "UTC",
  nextRunAt: "2026-11-04T10:30:00Z",
  lastRunAt: "2026-11-04T09:00:00Z",
  lastRunStatus: "succeeded",
  ...patch,
});

const workflow = (patch: Partial<Workflow> = {}): Workflow => ({
  id: "wf-1",
  name: "Digest",
  description: null,
  spec: null,
  latestVersionNo: 4,
  ...r5Fields(4),
  createdAt: "2026-11-01T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
  schedule: null,
  lastRun: null,
  ...patch,
});

const metaText = (wf: Workflow) => workflowRowMeta(wf, now).map((part) => part.text);

describe("a workflow row reads its newest run", () => {
  it("run only by hand: the run's status, and 'Last run … · vN'", () => {
    const wf = workflow({ lastRun: lastRun({ status: "failed" }) });
    expect(workflowRunStatus(wf)).toEqual({ label: "Failed", tone: "danger" });
    expect(metaText(wf)).toEqual(["Last run 2 h ago", "v4"]);

    expect(workflowRunStatus(workflow({ lastRun: lastRun() }))).toEqual({ label: "Succeeded", tone: "success" });
    // A live run pulses; queued reads as running.
    for (const status of ["running", "queued"] as const)
      expect(workflowRunStatus(workflow({ lastRun: lastRun({ status }) }))).toEqual({
        label: "Running",
        tone: "running",
        pulse: true,
      });
  });

  it("scheduled: the newest run wins over the schedule's last fire, after the cadence and next run", () => {
    // A manual run at 09:30, after the 09:00 fire that succeeded.
    const wf = workflow({
      schedule: schedule(),
      lastRun: lastRun({ status: "running", startedAt: "2026-11-04T09:30:00Z", finishedAt: null }),
    });
    expect(workflowRunStatus(wf)).toMatchObject({ label: "Running", pulse: true });
    expect(metaText(wf)).toEqual(["Every weekday at 09:00", "Next in 30 min", "Last run 30 min ago", "v4"]);
  });

  it("never run: 'Not run', and the last edit when it is not scheduled", () => {
    expect(workflowRunStatus(workflow())).toEqual({ label: "Not run", tone: "neutral" });
    expect(metaText(workflow())).toEqual(["Updated 1 day ago", "v4"]);

    const scheduled = workflow({ schedule: schedule({ lastRunAt: null, lastRunStatus: null }) });
    expect(workflowRunStatus(scheduled)).toEqual({ label: "Not run", tone: "neutral" });
    expect(metaText(scheduled)).toEqual(["Every weekday at 09:00", "Next in 30 min", "v4"]);
  });

  it("an older bridge (no lastRun): the schedule's last fire, and no chip for a manual workflow", () => {
    const { lastRun: _omit, ...old } = workflow();
    expect(workflowRunStatus(old)).toBeNull();
    expect(metaText(old)).toEqual(["Updated 1 day ago", "v4"]);
    const oldScheduled = { ...old, schedule: schedule({ lastRunStatus: "failed" }) };
    expect(workflowRunStatus(oldScheduled)).toEqual({ label: "Failed", tone: "danger" });
    expect(metaText(oldScheduled)).toContain("Last run 1 h ago");
  });

  it("renders the chip and the meta line on the row", () => {
    // The row's quick Run has a tooltip: the page's TooltipProvider stands around it.
    render(
      <TooltipProvider>
        <ul>
          <WorkflowRow
            item={{ kind: "workflow", workflow: workflow({ lastRun: lastRun() }) }}
            now={now}
            index={0}
            reduceMotion
            onOpen={vi.fn()}
            onEdit={vi.fn()}
            onRunNow={vi.fn(async () => undefined)}
            onDelete={vi.fn()}
          />
        </ul>
      </TooltipProvider>,
    );
    expect(screen.getByText("Succeeded")).toBeInTheDocument();
    expect(screen.getByTestId("workflow-meta-line")).toHaveTextContent("Last run 2 h ago");
    expect(screen.getByTestId("workflow-meta-line")).not.toHaveTextContent("Updated");
  });
});

describe("the lastRun contract", () => {
  const wire = {
    id: "wf-1",
    name: "Digest",
    description: null,
    latestVersionNo: 2,
    ...r5Fields(2),
    createdAt: "2026-11-01T10:00:00Z",
    updatedAt: "2026-11-02T10:00:00Z",
    schedule: null,
  };

  it("parses an older bridge's payload without lastRun, leaving the key out", () => {
    const [parsed] = WorkflowListSchema.parse([wire]);
    expect(parsed).toBeDefined();
    expect("lastRun" in parsed!).toBe(false);
    expect(parsed!.schedule).toBeNull();
  });

  it("parses a run, null, and a malformed value", () => {
    const run = {
      id: "run-9",
      status: "waiting",
      startedAt: "2026-11-04T09:00:00Z",
      finishedAt: null,
      trigger: "schedule",
    };
    expect(WorkflowSchema.parse({ ...wire, lastRun: run }).lastRun).toEqual(run);
    expect(WorkflowSchema.parse({ ...wire, lastRun: null }).lastRun).toBeNull();
    expect(WorkflowSchema.parse({ ...wire, lastRun: { status: "running" } }).lastRun).toBeNull();
    expect(WorkflowSchema.parse({ ...wire, lastRun: { ...run, status: "exploded" } }).lastRun?.status).toBe(
      "failed",
    );
  });
});

describe("useWorkflows while a run is active", () => {
  let hidden = false;
  const setHidden = (value: boolean) => {
    hidden = value;
    document.dispatchEvent(new Event("visibilitychange"));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    hidden = false;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reloads while a run is active, not while hidden, and stops once it is over", async () => {
    const running = [workflow({ lastRun: lastRun({ status: "running", finishedAt: null }) })];
    api.listWorkflows.mockImplementation(async () => running.map((w) => ({ ...w })));
    renderHook(() => useWorkflows());
    await act(async () => {});
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);

    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_RUNNING_POLL_MS));
    expect(api.listWorkflows).toHaveBeenCalledTimes(2);

    // Hidden: nothing; back after missed ticks: one catch-up reload.
    await act(async () => setHidden(true));
    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_RUNNING_POLL_MS * 3));
    expect(api.listWorkflows).toHaveBeenCalledTimes(2);
    await act(async () => setHidden(false));
    expect(api.listWorkflows).toHaveBeenCalledTimes(3);

    // The run finishes: the next reload sees it, and polling stops.
    api.listWorkflows.mockImplementation(async () => [workflow({ lastRun: lastRun() })]);
    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_RUNNING_POLL_MS));
    expect(api.listWorkflows).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_RUNNING_POLL_MS * 5));
    expect(api.listWorkflows).toHaveBeenCalledTimes(4);
  });

  it("does not poll when nothing runs, and keeps the same array when a reload brings nothing new", async () => {
    api.listWorkflows.mockImplementation(async () => [workflow({ lastRun: lastRun({ status: "waiting" }) })]);
    const { result } = renderHook(() => useWorkflows());
    await act(async () => {});
    const first = result.current.workflows;
    await act(async () => vi.advanceTimersByTimeAsync(WORKFLOWS_RUNNING_POLL_MS * 5));
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);

    await act(async () => result.current.refresh());
    expect(api.listWorkflows).toHaveBeenCalledTimes(2);
    expect(result.current.workflows).toBe(first);
  });
});
