// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import catalogJson from "./fixtures/workflow-catalog.json";
import r9CatalogJson from "./fixtures/workflow-catalog-r9.json";
import type { WorkflowNodeDef, WorkflowNodeKindInfo, WorkflowSpec } from "@/shared/lib/types";
import {
  denseEdges,
  layoutSpec,
  layoutSpecTB,
  phoneDisplayPositions,
  specToFlow,
} from "@/features/workflows/lib/builder/flow";
import { clickOpensStep } from "@/features/workflows/lib/builder/canvasTargets";
import { LAYOUT_GAP_TB, settleMovedBoxes, type LayoutBox } from "@/features/workflows/lib/layout";
import { NODE_CARD, NODE_CARD_TB, nodeCardHeight } from "@/features/workflows/lib/nodeCard";

/**
 * The builder canvas on a phone, with the graph a user reported glitchy:
 * Manual trigger → Set → four parallel HTTP requests → Join → Code → LLM →
 * Router (three branches), plus an "After a workflow" trigger. No two cards
 * may overlap (top → bottom and left → right), cards keep their full width,
 * a stale hand move is kept clear of the rest, one click opens a step (a drag
 * does not) and a fan-out / fan-in edge hides its "+" on touch until picked.
 */

const catalog = [...catalogJson, ...r9CatalogJson] as unknown as WorkflowNodeKindInfo[];

const step = (id: string, kind: string, x: number, y = 0, config: Record<string, unknown> = {}): WorkflowNodeDef => ({
  id,
  kind,
  label: null,
  config,
  position: { x, y },
});

const HTTP = ["http1", "http2", "http3", "http4"];

const reported = (): WorkflowSpec => ({
  version: 1,
  name: "Parallel fetch test",
  description: "",
  inputs: [],
  nodes: [
    step("trigger", "trigger.manual", 0),
    step("after", "trigger.workflow", 0, 160, { workflow_id: "wf-other", on: "succeeded", enabled: true }),
    step("vars", "set", 400),
    ...HTTP.map((id, index) => step(id, "fetch", 800, -240 + index * 160)),
    step("join", "join", 1200),
    step("code", "code", 1600),
    step("llm", "llm", 2000),
    step("route", "router", 2400, 0, {
      cases: [
        { name: "high", mode: "all", rules: [] },
        { name: "low", mode: "all", rules: [] },
      ],
    }),
  ],
  edges: [
    { id: "e1", source: "trigger", target: "vars", branch: null },
    ...HTTP.map((id, index) => ({ id: `out${index}`, source: "vars", target: id, branch: null })),
    ...HTTP.map((id, index) => ({ id: `in${index}`, source: id, target: "join", branch: null })),
    { id: "e2", source: "join", target: "code", branch: null },
    { id: "e3", source: "code", target: "llm", branch: null },
    { id: "e4", source: "llm", target: "route", branch: null },
  ],
});

const branchCount = (id: string) => (id === "route" ? 3 : 0);

/** Every pair of boxes that overlap (touching edges do not count). */
function overlapping(boxes: Record<string, LayoutBox>): string[] {
  const list = Object.entries(boxes);
  const hits: string[] = [];
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const [a, boxA] = list[i];
      const [b, boxB] = list[j];
      if (
        boxA.x < boxB.x + boxB.width &&
        boxB.x < boxA.x + boxA.width &&
        boxA.y < boxB.y + boxB.height &&
        boxB.y < boxA.y + boxA.height
      ) {
        hits.push(`${a}×${b}`);
      }
    }
  }
  return hits;
}

const tbBoxes = (positions: Record<string, { x: number; y: number }>, widths: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(positions).map(([id, point]) => [
      id,
      { ...point, width: widths[id], height: nodeCardHeight(branchCount(id), "TB") },
    ]),
  );

describe("the phone's top → bottom layout of the reported graph", () => {
  it("never overlaps two cards, and keeps every card at its full width (a wide row pans)", () => {
    const { positions, widths } = layoutSpecTB(reported(), catalog);
    expect(Object.keys(positions)).toHaveLength(11);
    for (const id of Object.keys(positions)) expect(widths[id]).toBe(NODE_CARD_TB.width);
    expect(overlapping(tbBoxes(positions, widths))).toEqual([]);
    // The four requests share one row, a full gap apart, wider than a phone.
    const row = HTTP.map((id) => positions[id]);
    expect(new Set(row.map((point) => point.y)).size).toBe(1);
    const xs = row.map((point) => point.x).sort((a, b) => a - b);
    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index] - xs[index - 1]).toBe(NODE_CARD_TB.width + LAYOUT_GAP_TB.x);
    }
    expect(xs[3] + NODE_CARD_TB.width - xs[0]).toBeGreaterThan(390);
  });

  it("puts both triggers on the first row, side by side", () => {
    const { positions } = layoutSpecTB(reported(), catalog);
    expect(positions.after.y).toBe(positions.trigger.y);
    expect(positions.after.y).toBeLessThan(positions.vars.y);
    expect(Math.abs(positions.after.x - positions.trigger.x)).toBeGreaterThanOrEqual(NODE_CARD_TB.width);
  });

  it("keeps a stale hand move (or a step put mid-graph) clear of every other card", () => {
    const spec = reported();
    const layout = layoutSpecTB(spec, catalog);
    // The trigger was shown where the code step now sits (the graph grew under it).
    const moves = { after: { ...layout.positions.code }, gone: { x: 0, y: 0 } };
    const shown = phoneDisplayPositions(spec, catalog, layout, moves);
    expect(shown.gone).toBeUndefined();
    expect(shown.after.y).toBe(layout.positions.code.y);
    expect(overlapping(tbBoxes(shown, layout.widths))).toEqual([]);
    // Nothing moved: the layout itself.
    expect(phoneDisplayPositions(spec, catalog, layout, {})).toBe(layout.positions);
  });

  it("settles several moves on the same spot one after another", () => {
    const base = { a: { x: 0, y: 0 }, b: { x: 300, y: 0 } };
    const size = () => ({ width: 200, height: 60 });
    const out = settleMovedBoxes(base, { b: { x: 10, y: 10 }, c: { x: 0, y: 0 } }, size, 16);
    expect(out.c).toBeUndefined();
    expect(out.b).toEqual({ x: 216, y: 10 });
    expect(out.a).toEqual({ x: 0, y: 0 });
  });
});

describe("the desktop's left → right layout of the reported graph", () => {
  it("never overlaps two cards", () => {
    const spec = reported();
    const positions = layoutSpec(spec, catalog);
    const boxes = Object.fromEntries(
      Object.entries(positions).map(([id, point]) => [
        id,
        { ...point, width: NODE_CARD.width, height: nodeCardHeight(branchCount(id)) },
      ]),
    );
    expect(overlapping(boxes)).toEqual([]);
    // The spec's own positions, drawn as they are, are clean too.
    const drawn = specToFlow(spec, { catalog }).nodes;
    const drawnBoxes = Object.fromEntries(
      drawn.map((node) => [node.id, { ...node.position, width: node.width!, height: node.height! }]),
    );
    expect(overlapping(drawnBoxes)).toEqual([]);
  });
});

describe("the edge \"+\" on touch", () => {
  it("is held back on fan-out and fan-in edges only", () => {
    const spec = reported();
    const dense = denseEdges(spec.edges);
    for (let index = 0; index < 4; index += 1) {
      expect(dense.has(`out${index}`)).toBe(true);
      expect(dense.has(`in${index}`)).toBe(true);
    }
    for (const id of ["e1", "e2", "e3", "e4"]) expect(dense.has(id)).toBe(false);
  });

  it("marks the canvas's dense edges (one \"+\" each, at the middle)", () => {
    const flow = specToFlow(reported(), { catalog, direction: "TB", onInsertOnEdge: () => undefined });
    const byId = new Map(flow.edges.map((edge) => [edge.id, edge]));
    expect(byId.get("out0")?.data?.dense).toBe(true);
    expect(byId.get("in3")?.data?.dense).toBe(true);
    expect(byId.get("e2")?.data?.dense).toBeUndefined();
    expect(byId.get("e2")?.data?.onInsert).toBeTypeOf("function");
  });
});

describe("a click on a step", () => {
  const card = () => {
    const node = document.createElement("div");
    node.className = "react-flow__node";
    const text = document.createElement("span");
    node.append(text);
    return { node, text };
  };
  const base = { travel: 0, longPressed: false, modifier: false };

  it("opens its editor when still (mouse or tap)", () => {
    expect(clickOpensStep({ ...base, target: card().text })).toBe(true);
    // A finger's few pixels of wobble are still a tap.
    expect(clickOpensStep({ ...base, travel: 4, target: card().text })).toBe(true);
  });

  it("does not open after a drag, a long-press lift or with a modifier", () => {
    expect(clickOpensStep({ ...base, travel: 40, target: card().text })).toBe(false);
    expect(clickOpensStep({ ...base, longPressed: true, target: card().text })).toBe(false);
    expect(clickOpensStep({ ...base, modifier: true, target: card().text })).toBe(false);
  });

  it("does not open from the card's own buttons or handles", () => {
    const { node } = card();
    const button = document.createElement("button");
    const icon = document.createElement("span");
    button.append(icon);
    const handle = document.createElement("div");
    handle.className = "react-flow__handle";
    node.append(button, handle);
    expect(clickOpensStep({ ...base, target: icon })).toBe(false);
    expect(clickOpensStep({ ...base, target: handle })).toBe(false);
  });
});
