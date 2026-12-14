// @vitest-environment happy-dom
import type * as React from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Test runs and pinned outputs in the UI (plan 50 R7): the test-run hook
 * (the draft saved first, then started; Run from here continues the newest
 * finished run), the pins hook (put / delete, the 64 KiB guard before any
 * request), a refusal read into one shape, Run on a never-published workflow
 * starting a test run (D2), the run picker's "Test" label, the reducer's
 * `pinned` status, and the step editor's Test step (Execute, Pin, a step to
 * run first).
 */

const api = vi.hoisted(() => ({
  startWorkflowTestRun: vi.fn(),
  listWorkflowRuns: vi.fn(),
  listWorkflowPins: vi.fn(),
  setWorkflowPin: vi.fn(),
  deleteWorkflowPin: vi.fn(),
  getWorkflow: vi.fn(),
  startWorkflowRun: vi.fn(),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { StepTestSection } from "@/features/workflows/components/builder/builder_parts/step_wizard_parts/StepTestSection";
import { RunPicker } from "@/features/workflows/components/workflow_view_parts/RunPicker";
import { usePins } from "@/features/workflows/hooks/usePins";
import { useStepExecute, useTestRun } from "@/features/workflows/hooks/useTestRun";
import { useWorkflowQuickRun } from "@/features/workflows/hooks/useWorkflowQuickRun";
import { reduceRunEvents } from "@/features/workflows/lib/runReducer";
import {
  MAX_PIN_BYTES,
  isPinnableKind,
  latestFinishedRun,
  parsePinText,
  pinSizeError,
  testRunErrorOf,
  testRunWhat,
} from "@/features/workflows/lib/testRun";
import { ApiError } from "@/shared/lib/http";
import { WorkflowRunSchema } from "@/shared/lib/schemas";
import type { WorkflowRun, WorkflowRunEvent, WorkflowStepSample } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { r5Fields, stepTestFixture } from "./workflowFixture";

const run = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  id: "run-1",
  workflowId: "wf-1",
  workflowName: "Digest",
  versionNo: null,
  mode: "test",
  testSnapshotId: "snap-1",
  startAt: null,
  stopAt: null,
  forkedFromRunId: null,
  triggerKind: "manual",
  status: "succeeded",
  error: null,
  eventCount: 0,
  startedAt: "2026-12-14T10:00:00Z",
  finishedAt: "2026-12-14T10:00:02Z",
  createdAt: "2026-12-14T10:00:00Z",
  updatedAt: "2026-12-14T10:00:02Z",
  ...over,
});

const refusal = (status: number, detail: Record<string, unknown>) =>
  new ApiError(String(detail.message ?? "Refused."), { status, detailObject: detail });

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  api.listWorkflowPins.mockResolvedValue([]);
});

describe("a test run's refusal", () => {
  it("reads the code, the message, the steps it names and a draft_invalid's issues", () => {
    const missing = testRunErrorOf(
      refusal(409, {
        code: "missing_upstream",
        message: "'Fetch page' has no output to use yet. Run it first (or pin its output), then try again.",
        errors: [],
        nodeIds: ["fetch"],
      }),
    );
    expect(missing).toEqual({
      code: "missing_upstream",
      message: "'Fetch page' has no output to use yet. Run it first (or pin its output), then try again.",
      nodeIds: ["fetch"],
      issues: [],
    });
    const invalid = testRunErrorOf(
      refusal(422, {
        code: "draft_invalid",
        message: "Fix the draft first.",
        errors: [{ nodeId: "ask", path: "nodes[1].config.model", message: "Pick a model.", severity: "error" }],
      }),
    );
    expect(invalid.code).toBe("draft_invalid");
    expect(invalid.issues).toEqual([{ nodeId: "ask", path: "nodes[1].config.model", message: "Pick a model.", severity: "error" }]);
    // A plain refusal (429, a string detail) or a network failure: no code.
    expect(testRunErrorOf(new ApiError("Too many runs.", { status: 429, detail: "Too many runs." }))).toMatchObject({
      code: "error",
      message: "Too many runs.",
    });
    expect(testRunErrorOf(new Error("offline")).message).toBe("offline");
  });
});

describe("pins: the pure part", () => {
  it("caps a pin at 64 KiB of JSON and reads a typed one", () => {
    expect(pinSizeError({ ok: true })).toBeNull();
    expect(pinSizeError("x".repeat(MAX_PIN_BYTES))).toMatch(/Too large to pin/);
    expect(parsePinText("null")).toEqual({ ok: true, value: null });
    expect(parsePinText('{"a": 1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parsePinText("{oops")).toEqual({ ok: false, message: "Not valid JSON yet." });
    expect(parsePinText("  ").ok).toBe(false);
  });

  it("knows which kinds can be pinned (the catalogue's word first)", () => {
    expect(isPinnableKind("fetch", null)).toBe(true);
    for (const kind of ["condition", "router", "loop", "approval"]) expect(isPinnableKind(kind, null)).toBe(false);
    expect(isPinnableKind("fetch", { pinnable: false } as never)).toBe(false);
  });
});

describe("runs carry their mode", () => {
  it("maps the new run fields; an older bridge's run reads as live", () => {
    expect(
      WorkflowRunSchema.parse({ id: "r", mode: "test", testSnapshotId: "s", startAt: "a", stopAt: "a", forkedFromRunId: null }),
    ).toMatchObject({ mode: "test", testSnapshotId: "s", startAt: "a", stopAt: "a", forkedFromRunId: null });
    expect(WorkflowRunSchema.parse({ id: "r" }).mode).toBe("live");
  });

  it("names what a test run ran", () => {
    expect(testRunWhat(run())).toBe("Draft");
    expect(testRunWhat(run({ startAt: "ask", stopAt: "ask" }))).toBe("Step ask");
    expect(testRunWhat(run({ startAt: "ask" }))).toBe("From ask");
    expect(testRunWhat(run({ startAt: "ask", forkedFromRunId: "r0" }))).toBe("From ask (continued)");
  });

  it("Run from here continues the newest finished run", () => {
    expect(latestFinishedRun([run({ id: "a", status: "running" }), run({ id: "b", status: "failed" }), run({ id: "c" })])?.id).toBe("b");
    expect(latestFinishedRun([run({ status: "queued" })])).toBeNull();
  });
});

describe("useTestRun", () => {
  it("saves the pending draft first, then starts the test run", async () => {
    const order: string[] = [];
    const flush = vi.fn(async () => {
      order.push("flush");
      return true;
    });
    api.startWorkflowTestRun.mockImplementation(async () => {
      order.push("start");
      return "run-9";
    });
    const { result } = renderHook(() => useTestRun({ userId: "u1", workflowId: () => "wf-1", flush }));
    let outcome: Awaited<ReturnType<typeof result.current.start>> | undefined;
    await act(async () => {
      outcome = await result.current.start({ inputs: { topic: "x" } });
    });
    expect(order).toEqual(["flush", "start"]);
    expect(api.startWorkflowTestRun).toHaveBeenCalledWith("u1", "wf-1", { inputs: { topic: "x" } });
    expect(outcome).toEqual({ ok: true, runId: "run-9" });
  });

  it("starts nothing when the draft can't be saved, and maps a refusal", async () => {
    const { result, rerender } = renderHook(
      ({ saved }: { saved: boolean }) => useTestRun({ userId: "u1", workflowId: () => "wf-1", flush: async () => saved }),
      { initialProps: { saved: false } },
    );
    await act(async () => {
      expect(await result.current.start({ inputs: {} })).toMatchObject({ ok: false, error: { code: "unsaved" } });
    });
    expect(api.startWorkflowTestRun).not.toHaveBeenCalled();

    rerender({ saved: true });
    api.startWorkflowTestRun.mockRejectedValueOnce(
      refusal(409, { code: "test_run_in_progress", message: "A test run of this workflow is already running." }),
    );
    await act(async () => {
      expect(await result.current.start({ inputs: {} })).toEqual({
        ok: false,
        error: { code: "test_run_in_progress", message: "A test run of this workflow is already running.", nodeIds: [], issues: [] },
      });
    });
  });

  it("Run from here forks the newest finished run, or says there is none", async () => {
    const { result } = renderHook(() => useTestRun({ userId: "u1", workflowId: () => "wf-1", flush: async () => true }));
    api.listWorkflowRuns.mockResolvedValueOnce({ items: [run({ id: "live-1", status: "running" }), run({ id: "done-1" })], nextCursor: null });
    api.startWorkflowTestRun.mockResolvedValueOnce("run-10");
    await act(async () => {
      expect(await result.current.runFrom("ask")).toEqual({ ok: true, runId: "run-10" });
    });
    expect(api.startWorkflowTestRun).toHaveBeenCalledWith("u1", "wf-1", { inputs: {}, startAt: "ask", forkFromRunId: "done-1" });

    api.listWorkflowRuns.mockResolvedValueOnce({ items: [], nextCursor: null });
    await act(async () => {
      expect(await result.current.runFrom("ask")).toMatchObject({ ok: false, error: { code: "no_finished_run" } });
    });
  });

  it("Execute step runs the step alone and keeps its run, or why it didn't start", async () => {
    const start = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, runId: "run-3" })
      .mockResolvedValueOnce({ ok: false, error: { code: "missing_upstream", message: "Run fetch first.", nodeIds: ["fetch"], issues: [] } });
    const { result } = renderHook(() => useStepExecute({ start }));
    await act(async () => {
      await result.current.execute("ask");
    });
    expect(start).toHaveBeenCalledWith({ inputs: {}, startAt: "ask", stopAt: "ask" });
    expect(result.current.stateOf("ask")).toEqual({ runId: "run-3", error: null, starting: false });
    await act(async () => {
      await result.current.execute("ask");
    });
    expect(result.current.stateOf("ask")).toMatchObject({ runId: "run-3", error: { code: "missing_upstream", nodeIds: ["fetch"] } });
    expect(result.current.stateOf("other")).toEqual({ runId: null, error: null, starting: false });
  });
});

describe("usePins", () => {
  it("reads the pins, then pins and unpins", async () => {
    api.listWorkflowPins.mockResolvedValueOnce([{ nodeId: "fetch", output: { a: 1 }, sourceRunId: "r1", updatedAt: "t" }]);
    const { result } = renderHook(() => usePins("wf-1"));
    await waitFor(() => expect(result.current.pins.fetch?.output).toEqual({ a: 1 }));

    api.setWorkflowPin.mockResolvedValueOnce({ nodeId: "ask", output: { text: "hi" }, sourceRunId: null, updatedAt: "t2" });
    await act(async () => {
      expect(await result.current.pin("ask", { text: "hi" })).toBeNull();
    });
    expect(api.setWorkflowPin).toHaveBeenCalledWith("u1", "wf-1", "ask", { text: "hi" }, undefined);
    expect(result.current.pins.ask?.output).toEqual({ text: "hi" });

    api.deleteWorkflowPin.mockResolvedValueOnce(undefined);
    await act(async () => {
      expect(await result.current.unpin("fetch")).toBeNull();
    });
    expect(api.deleteWorkflowPin).toHaveBeenCalledWith("u1", "wf-1", "fetch");
    expect(result.current.pins.fetch).toBeUndefined();
  });

  it("refuses more than 64 KiB before any request, and says why a pin failed", async () => {
    const { result } = renderHook(() => usePins("wf-1"));
    await act(async () => {
      expect(await result.current.pin("ask", "x".repeat(MAX_PIN_BYTES + 10))).toMatch(/Too large to pin/);
    });
    expect(api.setWorkflowPin).not.toHaveBeenCalled();
    api.setWorkflowPin.mockRejectedValueOnce(
      refusal(422, { code: "pin_unsupported", message: "This kind of step can't have a pinned output (it chooses a branch)." }),
    );
    await act(async () => {
      expect(await result.current.pin("check", true)).toBe("This kind of step can't have a pinned output (it chooses a branch).");
    });
  });
});

describe("Run on a never-published workflow (D2)", () => {
  const draftOnly = (required: boolean) => ({
    id: "wf-1",
    name: "Digest",
    description: null,
    spec: null,
    latestVersionNo: 0,
    ...r5Fields(null, {
      draft: {
        version: 1 as const,
        name: "Digest",
        inputs: required ? [{ name: "topic", type: "string" as const, required: true }] : [],
        nodes: [],
        edges: [],
      },
    }),
    createdAt: null,
    updatedAt: null,
  });

  it("starts a test run of the draft, or opens the view when the draft needs inputs", async () => {
    api.getWorkflow.mockResolvedValueOnce(draftOnly(false));
    api.startWorkflowTestRun.mockResolvedValueOnce("run-t");
    const { result } = renderHook(() => useWorkflowQuickRun());
    await expect(result.current("wf-1")).resolves.toEqual({ started: true, runId: "run-t" });
    expect(api.startWorkflowTestRun).toHaveBeenCalledWith("u1", "wf-1", { inputs: {} });
    expect(api.startWorkflowRun).not.toHaveBeenCalled();

    api.getWorkflow.mockResolvedValueOnce(draftOnly(true));
    await expect(result.current("wf-1")).resolves.toEqual({ started: false });
  });
});

describe("the run picker labels test runs", () => {
  it("shows Test on the button and in the list, with what the test ran", async () => {
    const runs = [run({ id: "t1", startAt: "ask", stopAt: "ask" }), run({ id: "l1", mode: "live", versionNo: 3, testSnapshotId: null })];
    render(
      <RunPicker runs={runs} selectedRunId="t1" onSelect={vi.fn()} hasMore={false} loadingMore={false} onLoadMore={vi.fn()} now={Date.parse("2026-12-14T10:05:00Z")} />,
    );
    const button = screen.getByRole("button", { name: /^Test run from/ });
    expect(within(button).getByText("Test")).toBeInTheDocument();
    fireEvent.keyDown(button, { key: "Enter" });
    const items = await screen.findAllByRole("menuitem");
    expect(within(items[0]).getByText("Test")).toBeInTheDocument();
    expect(within(items[0]).getByText(/Step ask/)).toBeInTheDocument();
    expect(within(items[1]).queryByText("Test")).toBeNull();
    expect(within(items[1]).getByText(/v3/)).toBeInTheDocument();
  });
});

describe("the reducer reads a pinned step", () => {
  const event = (seq: number, type: string, payload: Record<string, unknown> = {}): WorkflowRunEvent => ({
    seq,
    type,
    nodeId: "fetch",
    executionId: "fetch#1",
    parentExecutionId: null,
    payload,
    createdAt: "2026-12-14T10:00:00Z",
  });

  it("ends as pinned, with the pin as its output and no input", () => {
    const view = reduceRunEvents([
      event(1, "STEP_STARTED"),
      event(2, "CUSTOM", { name: "workflow.node_input", value: { config: null, iteration: 1, pinned: true } }),
      event(3, "CUSTOM", {
        name: "workflow.node_output",
        value: { output: { body: "pinned" }, branch: null, durationMs: 0, error: null, attempt: null, skipped: false, pinned: true },
      }),
      event(4, "STATE_DELTA", { delta: [] }),
      event(5, "STEP_FINISHED"),
    ]);
    expect(view.executions[0]).toMatchObject({ status: "pinned", pinned: true, output: { body: "pinned" }, input: null });
  });
});

describe("the step editor's Test step", () => {
  const sample = (output: unknown): WorkflowStepSample => ({
    run: run({ id: "run-5" }),
    execution: {
      executionId: "ask#1",
      nodeId: "ask",
      iteration: 1,
      parentExecutionId: null,
      status: "succeeded",
      startSeq: 1,
      endSeq: 2,
      startedAt: "",
      durationMs: 1200,
      input: { prompt: "Hi" },
      output,
      branch: null,
      error: null,
      stateDelta: [],
      toolCalls: [],
      text: "",
      approval: null,
      events: [],
    },
  });
  const renderTest = (props: Partial<React.ComponentProps<typeof StepTestSection>>) =>
    render(
      <TooltipProvider>
        <StepTestSection test={stepTestFixture()} sample={null} loading={false} running={false} runError={null} {...props} />
      </TooltipProvider>,
    );

  it("executes, then pins the output it shows (with the run it came from)", async () => {
    const onExecute = vi.fn();
    const onPin = vi.fn(async () => null);
    renderTest({ test: stepTestFixture({ onExecute, onPin, execute: { runId: "run-5", error: null, starting: false } }), sample: sample({ text: "Hello" }) });
    expect(screen.getByTestId("step-test-line")).toHaveTextContent("Ran just now · 1.2 s");
    fireEvent.click(screen.getByRole("button", { name: "Execute" }));
    expect(onExecute).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("switch", { name: "Pin its output" }));
    await waitFor(() => expect(onPin).toHaveBeenCalledWith({ text: "Hello" }, "run-5"));
  });

  it("unpins a pinned step; a kind that picks a path can't be pinned", async () => {
    const onUnpin = vi.fn(async () => null);
    const { unmount } = renderTest({
      test: stepTestFixture({ onUnpin, pin: { nodeId: "ask", output: 1, sourceRunId: "r", updatedAt: "t" } }),
    });
    fireEvent.click(screen.getByRole("switch", { name: "Pin its output" }));
    await waitFor(() => expect(onUnpin).toHaveBeenCalled());
    unmount();
    renderTest({ test: stepTestFixture({ pinnable: false }), sample: sample(true) });
    expect(screen.getByRole("switch", { name: "Pin its output" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/chooses a path/)).toBeInTheDocument();
  });

  it("says which step to run first, with a button that opens it", () => {
    const onOpenStep = vi.fn();
    renderTest({
      test: stepTestFixture({
        onOpenStep,
        stepName: () => "Fetch page",
        execute: {
          runId: null,
          starting: false,
          error: {
            code: "missing_upstream",
            message: "'Fetch page' has no output to use yet. Run it first (or pin its output), then try again.",
            nodeIds: ["fetch"],
            issues: [],
          },
        },
      }),
    });
    const alert = screen.getByTestId("step-test-error");
    expect(alert).toHaveAttribute("data-code", "missing_upstream");
    fireEvent.click(within(alert).getByRole("button", { name: "Open Fetch page" }));
    expect(onOpenStep).toHaveBeenCalledWith("fetch");
  });

  it("offers Execute step when earlier steps changed", () => {
    const onExecute = vi.fn();
    renderTest({
      test: stepTestFixture({
        onExecute,
        execute: { runId: null, starting: false, error: { code: "upstream_changed", message: "Steps before this one changed.", nodeIds: ["fetch"], issues: [] } },
      }),
    });
    fireEvent.click(within(screen.getByTestId("step-test-error")).getByRole("button", { name: "Execute step" }));
    expect(onExecute).toHaveBeenCalled();
  });
});
