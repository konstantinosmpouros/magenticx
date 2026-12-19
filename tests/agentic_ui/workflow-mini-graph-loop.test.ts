import { describe, expect, it } from "vitest";

import { miniGraph } from "@/shared/lib/workflowMiniGraph";

/**
 * The chat card's graph strip ranks steps into columns by longest path. A
 * Loop step's body returns to it (`track → each_city`); ranking that back edge
 * pushed the loop and everything after it to the far right, so the strip
 * showed the first two steps alone at the left behind one long line. The back
 * edge is now left out of the columns and the drawing.
 */

const node = (id: string, kind = "code") => ({ id, kind });
const edge = (source: string, target: string) => ({ source, target });

// The shape of "City weather planner": a loop over cities, then a ranked plan.
const spec = {
  nodes: [
    node("start", "trigger.manual"),
    node("split"),
    node("each_city", "loop"),
    node("pick"),
    node("forecast", "fetch"),
    node("track", "set"),
    node("rank"),
    node("finish", "end"),
  ],
  edges: [
    edge("start", "split"),
    edge("split", "each_city"),
    edge("each_city", "pick"),
    edge("pick", "forecast"),
    edge("forecast", "track"),
    edge("track", "each_city"), // the loop's body returns
    edge("each_city", "rank"),
    edge("rank", "finish"),
  ],
};

const columnOf = (graph: ReturnType<typeof miniGraph>, id: string) =>
  graph.tiles.find((tile) => tile.id === id)!.column;

describe("a loop in the mini graph", () => {
  it("keeps the Loop step right after what feeds it", () => {
    const graph = miniGraph(spec);
    expect(columnOf(graph, "start")).toBe(0);
    expect(columnOf(graph, "split")).toBe(1);
    expect(columnOf(graph, "each_city")).toBe(2);
    expect(columnOf(graph, "pick")).toBe(3);
    // The loop's body and what follows it sit side by side, not pushed right.
    expect(columnOf(graph, "rank")).toBe(3);
    expect(graph.columns).toBe(6);
  });

  it("draws no line back from the body to the Loop step", () => {
    const graph = miniGraph(spec);
    const ids = graph.links.map(({ from, to }) => `${graph.tiles[from]!.id}->${graph.tiles[to]!.id}`);
    expect(ids).not.toContain("track->each_city");
    expect(ids).toHaveLength(spec.edges.length - 1);
  });

  it("leaves a graph without a loop as it was", () => {
    const graph = miniGraph({
      nodes: [node("a"), node("b"), node("c"), node("d")],
      edges: [edge("a", "b"), edge("a", "c"), edge("b", "d"), edge("c", "d")],
    });
    expect(graph.tiles.map((tile) => tile.column)).toEqual([0, 1, 1, 2]);
    expect(graph.links).toHaveLength(4);
  });
});
