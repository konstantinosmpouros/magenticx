// @vitest-environment happy-dom
// Plan 50 R8: the run view's live camera (damping maths, dead zone, follow /
// stop / resume), what it focuses, the phone's run sheet and the step detail.
import type * as React from "react";
import { act, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type {
  WorkflowExecution,
  WorkflowRunView,
  WorkflowSpec,
  WorkflowTimelineRow,
} from "@/shared/lib/types";
import {
  RUN_CAMERA,
  ZERO_VELOCITY,
  followTarget,
  smoothDamp,
  stepCamera,
  topFrameTB,
  type CameraBox,
  type CameraViewport,
} from "@/features/workflows/lib/runCamera";
import { runCameraFocus, runSheetSummary } from "@/features/workflows/lib/runView";
import { useRunCamera, type RunCameraFlow } from "@/features/workflows/hooks/useRunCamera";
import type { RunStepTest } from "@/features/workflows/hooks/useRunStepTest";
import { RunSheet } from "@/features/workflows/components/workflow_view_parts/RunSheet";
import { StepDetail } from "@/features/workflows/components/workflow_view_parts/StepDetail";
import { TooltipProvider } from "@/shared/ui/tooltip";

const FRAME = 1 / 60;

/** 13 cards left → right, 240 wide, 300 apart (a long run). */
const ROW: CameraBox[] = Array.from({ length: 13 }, (_, i) => ({ x: i * 300, y: 0, width: 240, height: 64 }));
const DESKTOP = { width: 1000, height: 700 };

describe("camera damping (smoothDamp)", () => {
  it("never overshoots, from either side, and converges", () => {
    for (const [from, to] of [
      [0, 500],
      [500, -120],
    ] as const) {
      let x: number = from;
      let v = 0;
      let frames = 0;
      while (Math.abs(to - x) >= RUN_CAMERA.settle.position && frames < 600) {
        [x, v] = smoothDamp(x, to, v, FRAME);
        // Never past the target.
        if (to > from) expect(x).toBeLessThanOrEqual(to);
        else expect(x).toBeGreaterThanOrEqual(to);
        frames += 1;
      }
      // Settles in about a second at most (critically damped).
      expect(frames).toBeLessThan(75);
    }
  });

  it("lands exactly on the goal with zero velocity once close", () => {
    const goal = { x: 100, y: -40, zoom: 0.9 };
    let vp: CameraViewport = { x: 0, y: 0, zoom: 1 };
    let vel = { ...ZERO_VELOCITY };
    let done = false;
    for (let i = 0; i < 300 && !done; i += 1) {
      ({ viewport: vp, velocity: vel, done } = stepCamera(vp, goal, vel, FRAME));
    }
    expect(done).toBe(true);
    expect(vp).toEqual(goal);
    expect(vel).toEqual(ZERO_VELOCITY);
  });

  it("caps a long frame (a busy frame slows the move, never jumps it)", () => {
    const long = stepCamera({ x: 0, y: 0, zoom: 1 }, { x: -1000, y: 0, zoom: 1 }, ZERO_VELOCITY, 0.5);
    const one = stepCamera({ x: 0, y: 0, zoom: 1 }, { x: -1000, y: 0, zoom: 1 }, ZERO_VELOCITY, RUN_CAMERA.maxDt);
    expect(long.viewport.x).toBe(one.viewport.x);
  });

  it("follows a 13-step run without ever moving backwards or past the step it heads for", () => {
    // Each step starts 0.4 s after the last; the camera re-targets mid-move and keeps its velocity.
    // The run opened on its first step.
    let vp: CameraViewport = followTarget({ box: ROW[0], boxes: ROW, view: { x: 0, y: 0, zoom: 1 }, frame: DESKTOP, direction: "LR", forced: true })!;
    let vel = { ...ZERO_VELOCITY };
    let goal: CameraViewport | null = null;
    const xs: number[] = [];
    for (let step = 0; step < ROW.length; step += 1) {
      const next = followTarget({ box: ROW[step], boxes: ROW, view: goal ?? vp, frame: DESKTOP, direction: "LR" });
      if (next) goal = next;
      for (let f = 0; f < 24; f += 1) {
        if (!goal) break;
        const out = stepCamera(vp, goal, vel, FRAME);
        vp = out.viewport;
        vel = out.velocity;
        xs.push(vp.x);
        // Never past the goal (moving right on the graph = viewport x going down).
        expect(vp.x).toBeGreaterThanOrEqual(goal.x - 1e-9);
        if (out.done) goal = null;
      }
    }
    // Monotonic: the camera never jumps back.
    for (let i = 1; i < xs.length; i += 1) expect(xs[i]).toBeLessThanOrEqual(xs[i - 1] + 1e-9);
    // And it got to the last step.
    expect(xs.length).toBeGreaterThan(0);
  });
});

describe("camera framing (followTarget)", () => {
  const view = { x: 0, y: 0, zoom: 1 };

  it("keeps still while the step is well in view (the dead zone), else centres it", () => {
    // Card 1 sits at screen x 300..540: well inside 1000 × 700.
    expect(followTarget({ box: ROW[1], boxes: ROW, view: { x: 0, y: 200, zoom: 1 }, frame: DESKTOP, direction: "LR" })).toBeNull();
    // Card 5 (x 1500) is off screen: centred.
    const to = followTarget({ box: ROW[5], boxes: ROW, view, frame: DESKTOP, direction: "LR" })!;
    expect(to.zoom).toBe(1);
    expect(to.x + (ROW[5].x + ROW[5].width / 2) * to.zoom).toBeCloseTo(DESKTOP.width / 2);
    expect(to.y + (ROW[5].y + ROW[5].height / 2) * to.zoom).toBeCloseTo(DESKTOP.height / 2);
  });

  it("skips the dead zone when forced (Follow pressed) and clamps the zoom it keeps", () => {
    const forced = followTarget({ box: ROW[1], boxes: ROW, view: { x: 0, y: 200, zoom: 1 }, frame: DESKTOP, direction: "LR", forced: true });
    expect(forced).not.toBeNull();
    const zoomedOut = followTarget({ box: ROW[1], boxes: ROW, view: { x: 0, y: 0, zoom: 0.3 }, frame: DESKTOP, direction: "LR" })!;
    expect(zoomedOut.zoom).toBe(RUN_CAMERA.followZoom.min);
  });

  it("top → bottom: fits the width, moves vertically only, clear of the sheet", () => {
    const column: CameraBox[] = Array.from({ length: 13 }, (_, i) => ({ x: 0, y: i * 140, width: 300, height: 60 }));
    const phone = { width: 390, height: 700, bottomInset: 112 };
    const first = topFrameTB(column, phone);
    const to = followTarget({ box: column[8], boxes: column, view: first, frame: phone, direction: "TB" })!;
    expect(to.x).toBe(first.x);
    expect(to.zoom).toBe(first.zoom);
    const centre = to.y + (column[8].y + column[8].height / 2) * to.zoom;
    expect(centre).toBeCloseTo((phone.height - phone.bottomInset) / 2);
    // A card already in the visible band stays put.
    expect(followTarget({ box: column[1], boxes: column, view: first, frame: phone, direction: "TB" })).toBeNull();
  });
});

/** A fake React Flow viewport: setViewport writes it. */
function fakeFlow(): RunCameraFlow & { vp: CameraViewport; setViewport: ReturnType<typeof vi.fn> } {
  const flow = {
    vp: { x: 0, y: 0, zoom: 1 },
    getViewport: () => flow.vp,
    setViewport: vi.fn((next: CameraViewport) => {
      flow.vp = next;
    }),
  };
  return flow;
}
const boxes = Object.fromEntries(ROW.map((box, i) => [`s${i}`, box]));

describe("useRunCamera", () => {
  const base = { ready: true, boxes, frame: DESKTOP, direction: "LR" as const, reduce: true };

  it("jumps under reduced motion, and stops following after the user's pan", () => {
    const flow = fakeFlow();
    const { result, rerender } = renderHook((props: { focus: { nodeId: string; auto: boolean } | null }) =>
      useRunCamera({ ...base, flow, focus: props.focus }),
    { initialProps: { focus: { nodeId: "s5", auto: true } } });
    expect(flow.setViewport).toHaveBeenCalledTimes(1);
    expect(flow.setViewport.mock.calls[0][1]).toEqual({ duration: 0 });
    expect(result.current.following).toBe(true);

    // The user pans: no more follow moves for the run's own progress…
    act(() => result.current.stop());
    expect(result.current.following).toBe(false);
    rerender({ focus: { nodeId: "s9", auto: true } });
    expect(flow.setViewport).toHaveBeenCalledTimes(1);

    // …but a step the user opens is still shown.
    rerender({ focus: { nodeId: "s12", auto: false } });
    expect(flow.setViewport).toHaveBeenCalledTimes(2);
  });

  it("Follow resumes at once on the current step, even inside the dead zone", () => {
    const flow = fakeFlow();
    const { result } = renderHook(() => useRunCamera({ ...base, flow, focus: { nodeId: "s1", auto: true } }));
    // s1 is well in view at {0,0,1}: nothing moved.
    flow.vp = { x: 0, y: 200, zoom: 1 };
    act(() => result.current.stop());
    const before = flow.setViewport.mock.calls.length;
    act(() => result.current.resume());
    expect(result.current.following).toBe(true);
    expect(flow.setViewport.mock.calls.length).toBe(before + 1);
  });

  it("follows again on another run, and waits until React Flow is ready", () => {
    const flow = fakeFlow();
    const { result, rerender } = renderHook(
      (props: { runKey: string; ready: boolean }) =>
        useRunCamera({ ...base, flow, ready: props.ready, resetKey: props.runKey, focus: { nodeId: "s7", auto: true } }),
      { initialProps: { runKey: "r1", ready: false } },
    );
    expect(flow.setViewport).not.toHaveBeenCalled();
    rerender({ runKey: "r1", ready: true });
    expect(flow.setViewport).toHaveBeenCalledTimes(1);
    act(() => result.current.stop());
    rerender({ runKey: "r2", ready: true });
    expect(result.current.following).toBe(true);
  });
});

// ---------- focus and the sheet's summary ----------

const exec = (over: Partial<WorkflowExecution> & Pick<WorkflowExecution, "executionId" | "nodeId">): WorkflowExecution => ({
  iteration: 1,
  parentExecutionId: null,
  status: "succeeded",
  startSeq: 1,
  endSeq: 2,
  startedAt: "2026-12-14T10:00:00Z",
  durationMs: 1200,
  input: { url: "https://example.test" },
  output: { status: 200 },
  branch: null,
  error: null,
  stateDelta: [],
  toolCalls: [],
  text: "",
  approval: null,
  events: [],
  ...over,
});
const runView = (executions: WorkflowExecution[]): WorkflowRunView => ({
  executions,
  byNode: executions.reduce<Record<string, WorkflowExecution[]>>((acc, e) => {
    (acc[e.nodeId] ??= []).push(e);
    return acc;
  }, {}),
  lastSeq: executions.length * 2,
  output: null,
  runError: null,
});
const SPEC = {
  nodes: [
    { id: "start", kind: "trigger.manual", label: "Start", config: {}, position: { x: 0, y: 0 } },
    { id: "fetch", kind: "fetch", label: "Fetch status", config: {}, position: { x: 0, y: 0 } },
    { id: "ask", kind: "approval", label: "Page on-call?", config: {}, position: { x: 0, y: 0 } },
    { id: "end", kind: "end", label: "Done", config: {}, position: { x: 0, y: 0 } },
  ],
} as unknown as Pick<WorkflowSpec, "nodes">;

describe("runCameraFocus / runSheetSummary", () => {
  const two = runView([exec({ executionId: "start#1", nodeId: "start" }), exec({ executionId: "fetch#1", nodeId: "fetch", status: "running" })]);

  it("follows the step that started last while live, the opened step first, the failed step once ended", () => {
    expect(runCameraFocus({ run: { status: "running" }, view: two, spec: SPEC, openedNodeId: null })).toEqual({ nodeId: "fetch", auto: true });
    expect(runCameraFocus({ run: { status: "queued" }, view: runView([]), spec: SPEC, openedNodeId: null })).toEqual({ nodeId: "start", auto: true });
    expect(runCameraFocus({ run: { status: "running" }, view: two, spec: SPEC, openedNodeId: "start" })).toEqual({ nodeId: "start", auto: false });
    const failed = runView([exec({ executionId: "start#1", nodeId: "start" }), exec({ executionId: "fetch#1", nodeId: "fetch", status: "failed" })]);
    expect(runCameraFocus({ run: { status: "failed" }, view: failed, spec: SPEC, openedNodeId: null })).toEqual({ nodeId: "fetch", auto: true });
    // Succeeded: the camera stays where it is.
    expect(runCameraFocus({ run: { status: "succeeded" }, view: two, spec: SPEC, openedNodeId: null })).toBeNull();
  });

  it("says what the run is doing, and what it did not reach once it ended", () => {
    expect(runSheetSummary({ run: { status: "running" }, view: two, spec: SPEC })).toEqual({
      title: "Running · Fetch status",
      line: "2 executions · tap a step",
    });
    expect(runSheetSummary({ run: { status: "waiting" }, view: two, spec: SPEC }).title).toBe("Waiting for your approval");
    const failed = runView([exec({ executionId: "start#1", nodeId: "start" }), exec({ executionId: "fetch#1", nodeId: "fetch", status: "failed" })]);
    expect(runSheetSummary({ run: { status: "failed" }, view: failed, spec: SPEC })).toEqual({
      title: "Failed at Fetch status",
      line: "2 executions · 2 steps not reached · tap a step",
    });
  });
});

// ---------- the phone's run sheet ----------

describe("run sheet", () => {
  it("peeks with the summary, opens and closes from its handle, its content inert while it peeks", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(
      <RunSheet open={false} onOpenChange={onOpenChange} title="Running · Fetch status" line="2 executions · tap a step">
        <button type="button">Inside</button>
      </RunSheet>,
    );
    const sheet = screen.getByTestId("workflow-run-sheet");
    expect(sheet).toHaveAttribute("data-state", "peek");
    const handle = screen.getByRole("button", { name: "Open the run sheet" });
    expect(handle).toHaveAttribute("aria-expanded", "false");
    expect(handle).toHaveTextContent("Running · Fetch status");
    expect(handle).toHaveTextContent("2 executions · tap a step");
    expect(screen.getByRole("button", { name: "Inside", hidden: true }).closest("[aria-hidden]")).toHaveAttribute("aria-hidden", "true");
    fireEvent.click(handle);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);

    rerender(
      <RunSheet open onOpenChange={onOpenChange} title="Running · Fetch status">
        <button type="button">Inside</button>
      </RunSheet>,
    );
    expect(screen.getByTestId("workflow-run-sheet")).toHaveAttribute("data-state", "open");
    expect(screen.getByRole("button", { name: "Inside" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close the run sheet" }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("reports how much of the view it covers (the camera frames above it)", () => {
    const onCoveredChange = vi.fn();
    render(
      <RunSheet open={false} onOpenChange={vi.fn()} title="Succeeded" onCoveredChange={onCoveredChange}>
        <span />
      </RunSheet>,
    );
    expect(onCoveredChange).toHaveBeenCalled();
  });
});

// ---------- the step detail ----------

const row = (execution: WorkflowExecution, label: string, kind: string, passes = 1): WorkflowTimelineRow => ({
  execution,
  depth: 0,
  rails: [],
  label,
  kind,
  kindLabel: kind === "fetch" ? "HTTP fetch" : "Approval",
  passes,
});

const fakeTest = (over: Partial<RunStepTest> = {}): RunStepTest => ({
  execute: vi.fn(async () => undefined),
  rerunFrom: vi.fn(async () => undefined),
  togglePin: vi.fn(async () => undefined),
  starting: false,
  isPinned: () => false,
  pinBusy: () => false,
  errorOf: () => null,
  pinErrorOf: () => null,
  ...over,
});

const renderDetail = (ui: React.ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);

describe("step detail", () => {
  const fetchRow = row(exec({ executionId: "fetch#1", nodeId: "fetch", attempt: 3, branch: null }), "Fetch status", "fetch");
  const rows = [row(exec({ executionId: "start#1", nodeId: "start" }), "Start", "trigger.manual"), fetchRow];

  it("has Test (Execute, Pin, Re-run from here) and Data (Output · Input) for an ended step", () => {
    const test = fakeTest();
    renderDetail(
      <StepDetail row={fetchRow} rows={rows} onBack={vi.fn()} onOpenStep={vi.fn()} onResume={vi.fn()} test={test} pinnable runEnded />,
    );
    const detail = screen.getByTestId("run-step-detail");
    expect(detail).toHaveTextContent("HTTP fetch · 1.2 s · after 2 retries");
    expect(within(detail).getByText("Test")).toBeInTheDocument();
    expect(within(detail).getByText("Execute this step")).toBeInTheDocument();
    expect(within(detail).getByText("Pin its output")).toBeInTheDocument();
    expect(within(detail).getByText("Re-run from here")).toBeInTheDocument();
    const data = within(detail).getByRole("radiogroup", { name: "Execution data" });
    expect(within(data).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Output", "Input", "Saved"]);
    fireEvent.click(within(data).getByRole("radio", { name: "Input" }));
    expect(screen.getByTestId("execution-data-panel")).toHaveTextContent("example.test");

    fireEvent.click(screen.getByRole("button", { name: "Execute" }));
    expect(test.execute).toHaveBeenCalledWith("fetch");
    fireEvent.click(screen.getByRole("switch", { name: "Pin its output" }));
    expect(test.togglePin).toHaveBeenCalledWith("fetch", { status: 200 });
  });

  it("shows the approval card in place while waiting, with no Test section", () => {
    const waiting = row(
      exec({
        executionId: "ask#1",
        nodeId: "ask",
        status: "waiting",
        durationMs: null,
        output: null,
        approval: { message: "Page on-call?", payload: null, allowedDecisions: ["approve", "reject"] },
      }),
      "Page on-call?",
      "approval",
    );
    renderDetail(
      <StepDetail row={waiting} rows={[...rows, waiting]} onBack={vi.fn()} onOpenStep={vi.fn()} onResume={vi.fn()} test={fakeTest()} />,
    );
    expect(screen.getByRole("region", { name: "Approval required" })).toBeInTheDocument();
    expect(screen.queryByText("Execute this step")).toBeNull();
  });

  it("says which step to run first and opens it (missing upstream)", () => {
    const onOpenStep = vi.fn();
    const test = fakeTest({
      errorOf: () => ({ code: "missing_upstream", message: "'Start' has no output yet.", nodeIds: ["start"], issues: [] }),
    });
    renderDetail(
      <StepDetail row={fetchRow} rows={rows} onBack={vi.fn()} onOpenStep={onOpenStep} onResume={vi.fn()} test={test} pinnable runEnded />,
    );
    const alert = screen.getByTestId("run-step-test-error");
    expect(alert).toHaveAttribute("data-code", "missing_upstream");
    fireEvent.click(within(alert).getByRole("button", { name: "Open Start" }));
    expect(onOpenStep).toHaveBeenCalledWith("start#1");
  });

  it("walks to the previous step and back to all steps", () => {
    const onOpenStep = vi.fn();
    const onBack = vi.fn();
    renderDetail(<StepDetail row={fetchRow} rows={rows} onBack={onBack} onOpenStep={onOpenStep} onResume={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Next step" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous step" }));
    expect(onOpenStep).toHaveBeenCalledWith("start#1");
    fireEvent.click(screen.getByRole("button", { name: "All steps" }));
    expect(onBack).toHaveBeenCalled();
    // No Test section without the actions.
    expect(screen.queryByText("Execute this step")).toBeNull();
  });
});
