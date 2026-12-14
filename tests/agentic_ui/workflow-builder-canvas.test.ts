import { describe, expect, it, vi } from "vitest";

import catalogJson from "./fixtures/workflow-catalog.json";
import type { WorkflowNodeDef, WorkflowNodeKindInfo, WorkflowSpec } from "@/shared/lib/types";
import { createNode, draftReducer, snap } from "@/features/workflows/lib/builder/draft";
import { layoutSpecTB, specBoxes, specHandleTop } from "@/features/workflows/lib/builder/flow";
import { kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { placeStep } from "@/features/workflows/lib/builder/placement";
import { canvasMenuSections, canvasMenuTitle, type CanvasMenuActions, type CanvasMenuContext } from "@/features/workflows/lib/builder/canvasMenu";
import {
  COMPACT_GAP,
  LAYOUT_GAP_TB,
  TB_MAX_WIDTH,
  alignSelection,
  compactSpacing,
  distributeSelection,
  layoutWorkflowTB,
  straightenBranches,
} from "@/features/workflows/lib/layout";
import type { WorkflowCanvasMenuTarget } from "@/shared/lib/types";

/**
 * The builder canvas's pure half (plan 50 R2): where a new step goes (click,
 * drop on the canvas, drop on an edge, a handle dragged to empty canvas), each
 * one draft action; the canvas menu's rows per target; the top → bottom
 * layout a phone draws; and the restructure helpers.
 */

const catalog = catalogJson as unknown as WorkflowNodeKindInfo[];

const step = (id: string, kind: string, x: number, y = 0): WorkflowNodeDef => ({
  id,
  kind,
  label: null,
  config: {},
  position: { x, y },
});

/** trigger → fetch → check (true → approve, false unwired). */
const example = (): WorkflowSpec => ({
  version: 1,
  name: "Example",
  description: "",
  inputs: [],
  nodes: [
    step("trigger", "trigger.manual", 0),
    step("fetch", "fetch", 400),
    step("check", "condition", 800),
    step("approve", "approval", 1200),
  ],
  edges: [
    { id: "e1", source: "trigger", target: "fetch", branch: null },
    { id: "e2", source: "fetch", target: "check", branch: null },
    { id: "e3", source: "check", target: "approve", branch: "true" },
  ],
});

const fresh = (spec: WorkflowSpec, kind: string) => createNode(spec, kind, kindInfoOf(catalog, kind), { x: 0, y: 0 });

describe("placeStep", () => {
  it("drops on the canvas where let go, snapped and unconnected", () => {
    const spec = example();
    const placed = placeStep(spec, catalog, fresh(spec, "wait"), { type: "canvas", at: { x: 503, y: 291 } });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const next = draftReducer(spec, placed.action);
    const added = next.nodes.find((node) => node.id === placed.node.id)!;
    expect(added.position).toEqual(snap({ x: 503, y: 291 }));
    expect(next.edges).toEqual(spec.edges);
    expect(placed.edgeIds).toEqual([]);
  });

  it("drops on an edge: the edge goes, source → new step → target, one action", () => {
    const spec = example();
    const placed = placeStep(spec, catalog, fresh(spec, "wait"), { type: "edge", edgeId: "e1" });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    // One batch: one undo step.
    expect(placed.action.type).toBe("batch");
    const next = draftReducer(spec, placed.action);
    const id = placed.node.id;
    expect(next.edges.find((edge) => edge.id === "e1")).toBeUndefined();
    expect(next.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "trigger", target: id, branch: null }),
        expect.objectContaining({ source: id, target: "fetch", branch: null }),
      ]),
    );
    // No room between trigger and fetch: the new step sits after the trigger
    // and fetch (and everything after it) moves right, keeping order.
    const x = (nodeId: string) => next.nodes.find((node) => node.id === nodeId)!.position.x;
    expect(x(id)).toBeGreaterThan(x("trigger"));
    expect(x("fetch")).toBeGreaterThan(x(id));
    expect(x("check")).toBeGreaterThan(x("fetch"));
  });

  it("drops on a branch edge: the new step takes the branch, its own output goes on", () => {
    const spec = example();
    const placed = placeStep(spec, catalog, fresh(spec, "wait"), { type: "edge", edgeId: "e3" });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const next = draftReducer(spec, placed.action);
    expect(next.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "check", target: placed.node.id, branch: "true" }),
        expect.objectContaining({ source: placed.node.id, target: "approve", branch: null }),
      ]),
    );
  });

  it("refuses a trigger on an edge (nothing may lead into a trigger)", () => {
    const spec = example();
    const placed = placeStep(spec, catalog, fresh(spec, "trigger.manual"), { type: "edge", edgeId: "e2" });
    expect(placed.ok).toBe(false);
  });

  it("a handle dragged to empty canvas: the step lands there, pre-connected from that branch", () => {
    const spec = example();
    const placed = placeStep(spec, catalog, fresh(spec, "end"), {
      type: "after",
      source: "check",
      branch: "false",
      at: { x: 1210, y: 333 },
    });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const next = draftReducer(spec, placed.action);
    expect(next.nodes.find((node) => node.id === placed.node.id)!.position).toEqual(snap({ x: 1210, y: 333 }));
    expect(next.edges).toContainEqual(
      expect.objectContaining({ source: "check", target: placed.node.id, branch: "false" }),
    );
  });

  it("after a step with no point: beside it, connected", () => {
    const spec = example();
    const branch = kindInfoOf(catalog, "approval")?.branches[0] ?? null;
    const placed = placeStep(spec, catalog, fresh(spec, "wait"), { type: "after", source: "approve", branch });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const next = draftReducer(spec, placed.action);
    expect(next.nodes.find((node) => node.id === placed.node.id)!.position.x).toBeGreaterThan(1200);
    expect(next.edges).toContainEqual(expect.objectContaining({ source: "approve", target: placed.node.id, branch }));
  });
});

describe("canvas menu", () => {
  const actions = (): CanvasMenuActions => ({
    addStep: vi.fn(),
    paste: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    tidy: vi.fn(),
    straighten: vi.fn(),
    compact: vi.fn(),
    align: vi.fn(),
    distribute: vi.fn(),
    fit: vi.fn(),
    zoom100: vi.fn(),
    zoomToSelection: vi.fn(),
    selectAll: vi.fn(),
    clear: vi.fn(),
    open: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    copy: vi.fn(),
    remove: vi.fn(),
    insertOnEdge: vi.fn(),
    addNote: vi.fn(),
    editNote: vi.fn(),
    removeNote: vi.fn(),
    toggleNotes: vi.fn(),
    setDirection: vi.fn(),
    toggleOff: vi.fn(),
    togglePin: vi.fn(),
    execute: vi.fn(),
    runFromHere: vi.fn(),
  });
  const menu = (target: WorkflowCanvasMenuTarget, extra: Partial<CanvasMenuContext> = {}) => {
    const acts = actions();
    const sections = canvasMenuSections({
      target,
      canUndo: false,
      canRedo: false,
      hasClip: false,
      isEmpty: false,
      selectedNodeIds: [],
      direction: "LR",
      noteCount: 0,
      notesCollapsed: false,
      mobile: false,
      offStateOf: () => "on",
      pinStateOf: () => "unpinned",
      testing: false,
      actions: acts,
      ...extra,
    });
    const items = sections.flatMap((section) => section.items);
    const byId = (id: string) => items.find((item) => item.id === id);
    return { acts, items, byId };
  };

  it("a step: open, rename, duplicate, copy, pin, turn off, execute, run from here, delete", () => {
    const { acts, items, byId } = menu({ type: "node", id: "fetch", label: "Fetch" });
    expect(items.map((item) => item.id)).toEqual([
      "open",
      "rename",
      "duplicate",
      "copy",
      "pin",
      "turn-off",
      "execute",
      "run-from-here",
      "delete",
    ]);
    for (const id of ["pin", "execute", "run-from-here"]) expect(byId(id)?.disabled).toBe(false);
    expect(byId("pin")).toMatchObject({ label: "Pin output", kbd: "P" });
    byId("pin")!.onSelect!();
    expect(acts.togglePin).toHaveBeenCalledWith("fetch");
    byId("execute")!.onSelect!();
    expect(acts.execute).toHaveBeenCalledWith("fetch");
    byId("run-from-here")!.onSelect!();
    expect(acts.runFromHere).toHaveBeenCalledWith("fetch");
    expect(byId("turn-off")).toMatchObject({ label: "Turn off", kbd: "D", disabled: false });
    byId("turn-off")!.onSelect!();
    expect(acts.toggleOff).toHaveBeenCalledWith(["fetch"]);
    byId("delete")!.onSelect!();
    expect(acts.remove).toHaveBeenCalledWith(["fetch"], []);
    byId("duplicate")!.onSelect!();
    expect(acts.duplicate).toHaveBeenCalledWith(["fetch"]);
    expect(canvasMenuTitle({ type: "node", id: "fetch", label: "Fetch" })).toBe("Fetch");
  });

  it("Pin reads Unpin on a pinned step, is off for a step that picks a path; a starting test holds Execute and Run from here", () => {
    expect(menu({ type: "node", id: "fetch", label: "Fetch" }, { pinStateOf: () => "pinned" }).byId("pin")?.label).toBe("Unpin");
    expect(menu({ type: "node", id: "check", label: "Check" }, { pinStateOf: () => null }).byId("pin")?.disabled).toBe(true);
    const busy = menu({ type: "node", id: "fetch", label: "Fetch" }, { testing: true });
    expect(busy.byId("execute")?.disabled).toBe(true);
    expect(busy.byId("run-from-here")?.disabled).toBe(true);
  });

  it("Turn off reads Turn on when the steps are off, and is disabled when none can be turned off", () => {
    expect(menu({ type: "node", id: "fetch", label: "Fetch" }, { offStateOf: () => "off" }).byId("turn-off")?.label).toBe("Turn on");
    expect(menu({ type: "node", id: "start", label: "Start" }, { offStateOf: () => null }).byId("turn-off")?.disabled).toBe(true);
    const picked = menu({ type: "selection", nodeIds: ["a", "b"], edgeIds: [] });
    picked.byId("turn-off")!.onSelect!();
    expect(picked.acts.toggleOff).toHaveBeenCalledWith(["a", "b"]);
  });

  it("a connection: insert a step here, delete it", () => {
    const { acts, items, byId } = menu({ type: "edge", id: "e1" });
    expect(items.map((item) => item.id)).toEqual(["insert", "delete-edge"]);
    byId("insert")!.onSelect!();
    expect(acts.insertOnEdge).toHaveBeenCalledWith("e1");
    byId("delete-edge")!.onSelect!();
    expect(acts.remove).toHaveBeenCalledWith([], ["e1"]);
  });

  it("a selection: align from two, distribute from three", () => {
    const two = menu({ type: "selection", nodeIds: ["a", "b"], edgeIds: [] });
    expect(two.byId("align")?.disabled).toBe(false);
    expect(two.byId("distribute")?.disabled).toBe(true);
    const three = menu({ type: "selection", nodeIds: ["a", "b", "c"], edgeIds: ["e1"] });
    expect(three.byId("distribute")?.disabled).toBe(false);
    three.byId("delete")!.onSelect!();
    expect(three.acts.remove).toHaveBeenCalledWith(["a", "b", "c"], ["e1"]);
  });

  it("the canvas: add, paste, undo/redo, layout, view, select", () => {
    const { byId, items } = menu({ type: "pane" });
    expect(byId("add-step")?.disabled).toBeFalsy();
    expect(byId("add-note")?.disabled).toBe(false);
    expect(byId("orientation")?.disabled).toBe(false);
    // Nothing copied, nothing to undo.
    expect(byId("paste")?.disabled).toBe(true);
    expect(byId("undo")?.disabled).toBe(true);
    expect(byId("tidy")?.disabled).toBe(false);
    expect(byId("restructure")?.items?.map((item) => item.id)).toEqual(["straighten", "compact", "align", "distribute"]);
    expect(items.some((item) => /collapse/i.test(item.label))).toBe(false);
    const withClip = menu({ type: "pane" }, { hasClip: true, canUndo: true });
    expect(withClip.byId("paste")?.disabled).toBe(false);
    expect(withClip.byId("undo")?.disabled).toBe(false);
    const empty = menu({ type: "pane" }, { isEmpty: true });
    expect(empty.byId("tidy")?.disabled).toBe(true);
    expect(empty.byId("clear")?.disabled).toBe(true);
  });
});

describe("top → bottom layout (a phone)", () => {
  const heightOf = () => 60;
  it("rows from the trigger down, a branch's steps side by side (true left), centred", () => {
    const nodes = ["t", "c", "a", "b"].map((id) => ({ id }));
    const edges = [
      { id: "1", source: "t", target: "c", branch: null },
      { id: "2", source: "c", target: "a", branch: "true" },
      { id: "3", source: "c", target: "b", branch: "false" },
    ];
    const { positions, widths } = layoutWorkflowTB(nodes, edges, {
      heightOf,
      branchesOf: (id) => (id === "c" ? ["true", "false"] : []),
      isTrigger: (id) => id === "t",
      width: 212,
    });
    expect(positions.t.y).toBe(0);
    expect(positions.c.y).toBe(60 + LAYOUT_GAP_TB.y);
    expect(positions.a.y).toBe(positions.b.y);
    expect(positions.a.x).toBeLessThan(positions.b.x);
    // A row of one is centred on x = 0.
    expect(positions.t.x).toBe(-106);
    expect(widths.t).toBe(212);
    // Two in a row share the phone's width, centred too.
    expect(positions.a.x + widths.a + LAYOUT_GAP_TB.x).toBe(positions.b.x);
    expect(widths.a * 2 + LAYOUT_GAP_TB.x).toBeLessThanOrEqual(TB_MAX_WIDTH);
    expect(positions.a.x).toBe(-(widths.a * 2 + LAYOUT_GAP_TB.x) / 2);
  });

  it("narrows a crowded row's cards to the phone's width", () => {
    const nodes = ["t", "a", "b", "c"].map((id) => ({ id }));
    const edges = ["a", "b", "c"].map((target, index) => ({ id: String(index), source: "t", target, branch: null }));
    const { widths, positions } = layoutWorkflowTB(nodes, edges, { heightOf, branchesOf: () => [], width: 212 });
    expect(widths.a).toBe(Math.floor((TB_MAX_WIDTH - LAYOUT_GAP_TB.x * 2) / 3));
    expect(positions.c.x + widths.c - positions.a.x).toBeLessThanOrEqual(TB_MAX_WIDTH);
  });

  it("lays a spec out top to bottom, ignoring its saved positions", () => {
    const spec = example();
    const { positions } = layoutSpecTB(spec, catalog);
    expect(positions.trigger.y).toBeLessThan(positions.fetch.y);
    expect(positions.fetch.y).toBeLessThan(positions.check.y);
    expect(positions.check.y).toBeLessThan(positions.approve.y);
  });
});

describe("restructure helpers", () => {
  const box = (x: number, y: number, width = 240, height = 60) => ({ x, y, width, height });

  it("straighten: a chain's steps line up with the handle that leads in; x kept", () => {
    const spec = example();
    spec.nodes[1].position = { x: 400, y: 170 };
    spec.nodes[2].position = { x: 800, y: -90 };
    const positions = straightenBranches(specBoxes(spec, catalog), spec.edges, specHandleTop(spec, catalog));
    expect(positions.fetch).toEqual({ x: 400, y: 0 });
    expect(positions.check).toEqual({ x: 800, y: 0 });
    // The true branch's first step sits level with its branch row, below the header.
    expect(positions.approve.x).toBe(1200);
    expect(positions.approve.y).toBeGreaterThan(0);
    expect(positions.approve.y % 16).toBe(0);
  });

  it("compact: columns close up to the tight gaps, order kept", () => {
    const positions = compactSpacing({ a: box(0, 0), b: box(640, 0), c: box(640, 300), d: box(1400, 48) });
    expect(positions.a).toEqual({ x: 0, y: 0 });
    const column = Math.round((240 + COMPACT_GAP.x) / 16) * 16;
    expect(positions.b.x).toBe(column);
    expect(positions.c.x).toBe(column);
    expect(positions.c.y).toBe(Math.round((60 + COMPACT_GAP.y) / 16) * 16);
    expect(positions.d.x).toBe(Math.round((240 + COMPACT_GAP.x) * 2 / 16) * 16);
  });

  it("align: steps spread across line up on the first one's row; fewer than two: nothing", () => {
    expect(alignSelection({ a: box(0, 32), b: box(400, 96), c: box(800, 160) }, ["a", "b", "c"])).toEqual({
      a: { x: 0, y: 32 },
      b: { x: 400, y: 32 },
      c: { x: 800, y: 32 },
    });
    // Spread top to bottom: one column, the top one's x.
    expect(alignSelection({ a: box(48, 0), b: box(0, 400) }, ["a", "b"])).toEqual({
      a: { x: 48, y: 0 },
      b: { x: 48, y: 400 },
    });
    expect(alignSelection({ a: box(0, 0) }, ["a"])).toEqual({});
  });

  it("distribute: equal gaps between the first and last; fewer than three: nothing", () => {
    const positions = distributeSelection(
      { a: box(0, 0, 96), b: box(80, 0, 96), c: box(640, 0, 96) },
      ["c", "a", "b"],
    );
    expect(positions).toEqual({ a: { x: 0, y: 0 }, b: { x: 320, y: 0 }, c: { x: 640, y: 0 } });
    expect(distributeSelection({ a: box(0, 0), b: box(400, 0) }, ["a", "b"])).toEqual({});
  });
});
