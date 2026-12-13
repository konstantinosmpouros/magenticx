// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import catalogJson from "./fixtures/workflow-catalog.json";
import type { WorkflowBuilderIssue, WorkflowNodeKindInfo, WorkflowSpec } from "@/shared/lib/types";
import { IssuesPill } from "@/features/workflows/components/builder/builder_parts/IssuesPill";
import { useLongPress } from "@/features/workflows/hooks/useLongPress";
import { useWorkflowDraft } from "@/features/workflows/hooks/useWorkflowDraft";
import { createNode } from "@/features/workflows/lib/builder/draft";
import { kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { placeStep } from "@/features/workflows/lib/builder/placement";
import { canvasTargetAt, edgeIdAt } from "@/features/workflows/lib/builder/canvasTargets";
import { LONG_PRESS_MS } from "@/features/workflows/lib/builder/consts";
import { TooltipProvider } from "@/shared/ui/tooltip";

/**
 * The builder canvas's gestures (plan 50 R2): the touch long press (450 ms,
 * cancelled by a move, a lift or a cancel), what a right-click / long press
 * lands on, the issues pill, and every add gesture being one undo step.
 */

const catalog = catalogJson as unknown as WorkflowNodeKindInfo[];

const pointer = (type: string, init: { pointerId: number; clientX: number; clientY: number }) => {
  const event = new Event(type) as Event & { pointerId: number; clientX: number; clientY: number };
  Object.assign(event, init);
  return event;
};

describe("useLongPress", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const press = (onLongPress = vi.fn()) => {
    const { result, unmount } = renderHook(() => useLongPress({ onLongPress }));
    result.current.start({ clientX: 100, clientY: 200, pointerId: 7, target: null });
    return { onLongPress, result, unmount };
  };

  it("fires once after 450 ms held still, with the point", () => {
    const { onLongPress } = press();
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS - 1));
    expect(onLongPress).not.toHaveBeenCalled();
    // A wobble within the tolerance keeps it.
    window.dispatchEvent(pointer("pointermove", { pointerId: 7, clientX: 104, clientY: 203 }));
    act(() => vi.advanceTimersByTime(1));
    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onLongPress).toHaveBeenCalledWith(expect.objectContaining({ x: 100, y: 200, pointerId: 7 }));
    act(() => vi.advanceTimersByTime(1000));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("a move past the tolerance (a pan) cancels it", () => {
    const { onLongPress } = press();
    window.dispatchEvent(pointer("pointermove", { pointerId: 7, clientX: 130, clientY: 200 }));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("another pointer's move does not cancel it", () => {
    const { onLongPress } = press();
    window.dispatchEvent(pointer("pointermove", { pointerId: 8, clientX: 400, clientY: 400 }));
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("lifting the finger, pointercancel, cancel() and unmount each cancel it", () => {
    for (const end of ["pointerup", "pointercancel"]) {
      const { onLongPress } = press();
      window.dispatchEvent(pointer(end, { pointerId: 7, clientX: 100, clientY: 200 }));
      act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 10));
      expect(onLongPress).not.toHaveBeenCalled();
    }
    const cancelled = press();
    cancelled.result.current.cancel();
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(cancelled.onLongPress).not.toHaveBeenCalled();
    const unmounted = press();
    unmounted.unmount();
    act(() => vi.advanceTimersByTime(LONG_PRESS_MS + 10));
    expect(unmounted.onLongPress).not.toHaveBeenCalled();
  });
});

describe("canvas menu targets", () => {
  const dom = () => {
    document.body.innerHTML = `
      <div data-testid="workflow-canvas">
        <div class="react-flow__node" data-id="fetch"><span id="in-node">Fetch</span></div>
        <div class="react-flow__node" data-id="check"><span id="in-check">Check</span></div>
        <svg><g class="react-flow__edge" data-testid="rf__edge-e1"><path id="in-edge" /></g></svg>
        <div class="workflow-edge-tools" data-edge="e2"><button id="in-tools">+</button></div>
        <div id="pane"></div>
      </div>`;
    return (id: string) => document.getElementById(id);
  };
  const label = (id: string) => id.toUpperCase();
  const none = { nodes: [], edges: [] };

  it("finds the step, the connection (its path or its tools) or the empty canvas", () => {
    const at = dom();
    expect(canvasTargetAt(at("in-node"), none, label)).toEqual({ type: "node", id: "fetch", label: "FETCH" });
    expect(canvasTargetAt(at("in-edge"), none, label)).toEqual({ type: "edge", id: "e1" });
    expect(edgeIdAt(at("in-tools"))).toBe("e2");
    expect(canvasTargetAt(at("pane"), none, label)).toEqual({ type: "pane" });
  });

  it("a step inside a picked group opens the group's menu; one outside it, its own", () => {
    const at = dom();
    const picked = { nodes: ["fetch", "check"], edges: ["e1"] };
    expect(canvasTargetAt(at("in-node"), picked, label)).toEqual({
      type: "selection",
      nodeIds: ["fetch", "check"],
      edgeIds: ["e1"],
    });
    expect(canvasTargetAt(at("in-node"), { nodes: ["fetch"], edges: [] }, label).type).toBe("node");
  });
});

describe("IssuesPill", () => {
  const issue = (id: string, nodeId: string | null, message: string): WorkflowBuilderIssue => ({
    id,
    nodeId,
    field: "config.url",
    message,
    severity: "error",
    source: "client",
  });
  const renderPill = (issues: WorkflowBuilderIssue[], onPick = vi.fn()) => {
    render(
      <TooltipProvider>
        <IssuesPill
          issues={issues}
          checking={false}
          compact={false}
          nodeName={(id) => (id === "fetch" ? "Fetch" : id)}
          nodeKind={() => "fetch"}
          onPick={onPick}
        />
      </TooltipProvider>,
    );
    return onPick;
  };

  it("is hidden with no issues", () => {
    renderPill([]);
    expect(screen.queryByTestId("workflow-issues-pill")).toBeNull();
  });

  it("counts them and hands the picked one back (the builder selects + centres its step)", async () => {
    const first = issue("1", "fetch", "URL is required.");
    const onPick = renderPill([first, issue("2", null, "Give the workflow a name.")]);
    const pill = screen.getByRole("button", { name: "2 issues: show them" });
    fireEvent.keyDown(pill, { key: "Enter" });
    const menu = await screen.findByTestId("workflow-issues-menu");
    expect(menu).toHaveTextContent("Fetch");
    fireEvent.click(screen.getByRole("menuitem", { name: /URL is required/ }));
    expect(onPick).toHaveBeenCalledWith(first);
  });
});

describe("every add gesture is one undo step", () => {
  const spec = (): WorkflowSpec => ({
    version: 1,
    name: "x",
    description: "",
    inputs: [],
    nodes: [
      { id: "trigger", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } },
      { id: "fetch", kind: "fetch", label: null, config: {}, position: { x: 400, y: 0 } },
    ],
    edges: [{ id: "e1", source: "trigger", target: "fetch", branch: null }],
  });

  it("a drop on an edge (add, remove, two connections, moves) undoes in one go", () => {
    const initial = spec();
    const { result } = renderHook(() => useWorkflowDraft(initial, initial));
    const node = createNode(initial, "wait", kindInfoOf(catalog, "wait"), { x: 0, y: 0 });
    const placed = placeStep(initial, catalog, node, { type: "edge", edgeId: "e1" });
    if (!placed.ok) throw new Error(placed.reason);
    act(() => result.current.dispatch(placed.action));
    expect(result.current.spec.nodes).toHaveLength(3);
    expect(result.current.spec.edges.map((edge) => edge.id)).not.toContain("e1");
    act(() => result.current.undo());
    expect(result.current.spec).toEqual(initial);
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.redo());
    expect(result.current.spec.nodes).toHaveLength(3);
  });
});
