/**
 * A workflow spec drawn in miniature — the start page's template cards
 * (plan 50 R1, the preview's `MiniGraph`) and the chat's build card and
 * draft tile (R10): each step a kind tile, columns by
 * longest path from the trigger, the tiles of one column spread round the
 * middle. Pure: positions as fractions of the box, so the card scales it.
 *
 * A loop's body returns to its Loop step (`track → each_city`): that back
 * edge is left out of both the columns and the drawing. Ranked, the cycle
 * pushed the loop — and everything after it — as far right as the node count
 * allowed, leaving the first steps alone at the left behind one long line;
 * drawn, it would cross the whole strip backwards. The Loop tile's own icon
 * says it repeats.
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

type Link = { from: number; to: number };

/**
 * The links without their back edges: a depth-first walk from the steps
 * nothing points at (the trigger), then from any step left unvisited; a link
 * to a step still on the walk's path closes a cycle (a loop's body returning
 * to its Loop step) and is dropped. What is left has no cycle.
 */
function withoutBackEdges(count: number, links: Link[]): Link[] {
  const out = Array.from({ length: count }, () => [] as number[]);
  const incoming = new Array<number>(count).fill(0);
  links.forEach((link, i) => {
    out[link.from]!.push(i);
    incoming[link.to]! += 1;
  });
  // 0 unvisited, 1 on the current path, 2 done.
  const state = new Array<number>(count).fill(0);
  const back = new Set<number>();
  const roots = [...Array(count).keys()].sort((a, b) => Number(incoming[a]! > 0) - Number(incoming[b]! > 0));
  for (const root of roots) {
    if (state[root]) continue;
    // An explicit stack (node, next link to follow), so a long chain cannot overflow.
    const stack: Array<[number, number]> = [[root, 0]];
    state[root] = 1;
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const [node, next] = top;
      if (next === out[node]!.length) {
        state[node] = 2;
        stack.pop();
        continue;
      }
      top[1] = next + 1;
      const linkIndex = out[node]![next]!;
      const to = links[linkIndex]!.to;
      if (state[to] === 1) back.add(linkIndex);
      else if (state[to] === 0) {
        state[to] = 1;
        stack.push([to, 0]);
      }
    }
  }
  return links.filter((_, i) => !back.has(i));
}

export function miniGraph(spec: MiniGraphSpec): WorkflowMiniGraph {
  const index = new Map(spec.nodes.map((node, i) => [node.id, i]));
  const links = withoutBackEdges(
    spec.nodes.length,
    spec.edges
      .map((edge) => ({ from: index.get(edge.source), to: index.get(edge.target) }))
      .filter((link): link is Link => link.from !== undefined && link.to !== undefined),
  );
  // Longest path: relax every link once per node (no cycles are left, so it
  // settles; the pass count is only a bound).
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
