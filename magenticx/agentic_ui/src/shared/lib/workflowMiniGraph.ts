/**
 * A workflow spec drawn in miniature — the start page's template cards
 * (plan 50 R1, the preview's `MiniGraph`) and the chat's build card and
 * draft tile (R10): each step a kind tile, columns by
 * longest path from the trigger, the tiles of one column spread round the
 * middle. Pure: positions as fractions of the box, so the card scales it.
 */
import type { WorkflowMiniGraph } from "@/shared/lib/types";

/** What a mini graph needs of a spec: its steps' ids and kinds, and the links. */
export type MiniGraphSpec = {
  nodes: ReadonlyArray<{ id: string; kind: string }>;
  edges: ReadonlyArray<{ source: string; target: string }>;
};

/** A step tile's size in the drawing (SVG units). */
export const MINI_GRAPH_TILE = 26;

/** How far apart two columns sit in a fitted drawing (SVG units, tile included). */
const FIT_COLUMN = 58;

/**
 * How wide a fitted drawing is (SVG units, ~px at scale 1): what its columns
 * need, never narrower than a short chain reads well at. The chat card sizes
 * itself from it too.
 */
export function miniGraphWidth(graph: Pick<WorkflowMiniGraph, "columns">): number {
  return Math.max(150, (graph.columns - 1) * FIT_COLUMN + MINI_GRAPH_TILE);
}

/** How far apart two tiles of one column sit, as a fraction of the box's height. */
const ROW_GAP = 0.42;

export function miniGraph(spec: MiniGraphSpec): WorkflowMiniGraph {
  const index = new Map(spec.nodes.map((node, i) => [node.id, i]));
  const links = spec.edges
    .map((edge) => ({ from: index.get(edge.source), to: index.get(edge.target) }))
    .filter(
      (link): link is { from: number; to: number } =>
        link.from !== undefined && link.to !== undefined,
    );
  // Longest path: relax every link once per node (templates have no cycles;
  // the pass count also bounds a loop's back edge).
  const column = spec.nodes.map(() => 0);
  for (let pass = 0; pass < spec.nodes.length; pass++) {
    let moved = false;
    for (const { from, to } of links) {
      if (column[to]! < column[from]! + 1 && column[from]! + 1 < spec.nodes.length) {
        column[to] = column[from]! + 1;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const columns = Math.max(0, ...column) + 1;
  const tiles = spec.nodes.map((node, i) => {
    const peers = column.flatMap((value, j) => (value === column[i] ? [j] : []));
    const row = peers.indexOf(i) - (peers.length - 1) / 2;
    return {
      id: node.id,
      kind: node.kind,
      column: column[i]!,
      x: columns === 1 ? 0.5 : column[i]! / (columns - 1),
      y: 0.5 + row * ROW_GAP,
    };
  });
  return { tiles, links, columns };
}
