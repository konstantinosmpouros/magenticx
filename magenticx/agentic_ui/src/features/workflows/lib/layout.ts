import type { WorkflowEdgeDef, WorkflowNodeDef } from "@/shared/lib/types";
import { HEADER_HANDLE_TOP, NODE_CARD, branchHandleTop } from "./nodeCard";

/**
 * Left-to-right layout for a workflow graph — the run view's display layout
 * when the spec's own positions would read badly, and the builder's
 * "auto-layout" button. A small layered (Sugiyama-style) layout, with no
 * dependency:
 *
 * 1. **Back-edges** — the edges that close a loop (found by a depth-first walk
 *    from the trigger) are left out of the ranking, so the rest is a DAG. The
 *    canvas draws them as an arc under the cards (`backEdgeFloor`).
 * 2. **Ranks** — longest path from the roots: every forward edge goes at least
 *    one column right.
 * 3. **Order** — within a column, barycentre sweeps (left → right, then back)
 *    over the y of the handles the edges actually leave from, so a condition's
 *    `true` target sits above its `false` one and lines do not cross.
 * 4. **y** — each card is aimed so its target handle is level with its inputs'
 *    handles (straight lines where possible), then pushed apart to keep a gap.
 *
 * Pure: positions are the cards' top-left corners, as the spec stores them.
 */

export type LayoutPoint = { x: number; y: number };
export type LayoutBox = LayoutPoint & { width: number; height: number };

export type WorkflowLayout = {
  positions: Record<string, LayoutPoint>;
  /** Ids of the edges that close a loop (drawn as an arc under the cards). */
  backEdges: Set<string>;
};

type LayoutNode = Pick<WorkflowNodeDef, "id"> & { position?: LayoutPoint };
type LayoutEdge = Pick<WorkflowEdgeDef, "id" | "source" | "target" | "branch">;

/**
 * Spacing between columns and between cards in one column (px): wide enough
 * that a curve leaving a branch row has room to bend before the next column,
 * and that stacked cards read as separate steps. A column pitch of
 * `NODE_CARD.width + x` (400) stays on the builder's 16px snap grid.
 */
export const LAYOUT_GAP = { x: 160, y: 64 } as const;

/**
 * The least room a set of positions must leave to count as clean (the run
 * view keeps the spec's own positions only then): this far between a forward
 * edge's two handles, and this far between any two cards.
 */
export const CLEAN_MIN_GAP = { x: 120, y: 48 } as const;

/** Barycentre sweeps; a handful settles any graph the builder can make. */
const SWEEPS = 4;

/**
 * The edges that close a cycle: a depth-first walk from the roots (triggers
 * first, then any node nothing leads into, then the rest), an edge into a node
 * still on the walk's stack is a back-edge.
 */
export function findBackEdges(
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<LayoutEdge>,
  isTrigger: (id: string) => boolean = () => false,
): Set<string> {
  const out = new Map<string, LayoutEdge[]>();
  const indegree = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  for (const edge of edges) {
    if (!indegree.has(edge.source) || !indegree.has(edge.target)) continue;
    (out.get(edge.source) ?? out.set(edge.source, []).get(edge.source)!).push(edge);
    indegree.set(edge.target, (indegree.get(edge.target) ?? 0) + 1);
  }
  const roots = [
    ...nodes.filter((node) => isTrigger(node.id)),
    ...nodes.filter((node) => !isTrigger(node.id) && indegree.get(node.id) === 0),
    ...nodes,
  ];
  const state = new Map<string, "open" | "done">();
  const back = new Set<string>();
  // Iterative DFS (a long chain must not blow the call stack).
  for (const root of roots) {
    if (state.has(root.id)) continue;
    const stack: Array<{ id: string; next: number }> = [{ id: root.id, next: 0 }];
    state.set(root.id, "open");
    while (stack.length) {
      const top = stack[stack.length - 1];
      const children = out.get(top.id) ?? [];
      if (top.next >= children.length) {
        state.set(top.id, "done");
        stack.pop();
        continue;
      }
      const edge = children[top.next++];
      const seen = state.get(edge.target);
      if (seen === "open") back.add(edge.id);
      else if (!seen) {
        state.set(edge.target, "open");
        stack.push({ id: edge.target, next: 0 });
      }
    }
  }
  return back;
}

type RankOptions = {
  /** Source handle offset for an edge leaving `id` by `branch` (orders a column by branch). */
  handleTop: (id: string, branch: string | null | undefined) => number;
  isTrigger?: (id: string) => boolean;
};

type Ranked = {
  /** Ids per rank (column in LR, row in TB), each in its crossing-reduced order. */
  columns: string[][];
  rank: Map<string, number>;
  incoming: Map<string, LayoutEdge[]>;
  outgoing: Map<string, LayoutEdge[]>;
  backEdges: Set<string>;
};

/**
 * Steps 1–3 of the layout, for either direction: back-edges out, ranks by
 * longest path, then each rank ordered by barycentre sweeps (the branch's
 * handle counts, so `true` comes before `false`).
 */
function rankAndOrder(
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<LayoutEdge>,
  { handleTop, isTrigger }: RankOptions,
): Ranked {
  const ids = new Set(nodes.map((node) => node.id));
  const valid = edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
  const backEdges = findBackEdges(nodes, valid, isTrigger);
  const forward = valid.filter((edge) => !backEdges.has(edge.id) && edge.source !== edge.target);

  // 2. Ranks: longest path, in topological order (Kahn).
  const incoming = new Map<string, LayoutEdge[]>(nodes.map((node) => [node.id, []]));
  const outgoing = new Map<string, LayoutEdge[]>(nodes.map((node) => [node.id, []]));
  for (const edge of forward) {
    incoming.get(edge.target)!.push(edge);
    outgoing.get(edge.source)!.push(edge);
  }
  const pending = new Map(nodes.map((node) => [node.id, incoming.get(node.id)!.length]));
  const queue = nodes.filter((node) => pending.get(node.id) === 0).map((node) => node.id);
  const rank = new Map<string, number>(nodes.map((node) => [node.id, 0]));
  const topo: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    topo.push(id);
    for (const edge of outgoing.get(id)!) {
      rank.set(edge.target, Math.max(rank.get(edge.target)!, rank.get(id)! + 1));
      pending.set(edge.target, pending.get(edge.target)! - 1);
      if (pending.get(edge.target) === 0) queue.push(edge.target);
    }
  }
  // Anything left (a cycle the walk missed) keeps rank 0 rather than vanishing.
  for (const node of nodes) if (!topo.includes(node.id)) topo.push(node.id);

  const columns: string[][] = [];
  for (const id of topo) (columns[rank.get(id)!] ??= []).push(id);
  for (let index = 0; index < columns.length; index += 1) columns[index] ??= [];

  // 3. Order within each column by barycentre of the neighbours' slot (the
  // handle's row counts, so `true` sorts above `false`).
  const slot = new Map<string, number>();
  const renumber = () =>
    columns.forEach((column) => column.forEach((id, index) => slot.set(id, index)));
  renumber();
  const branchIndex = (edge: LayoutEdge) => handleTop(edge.source, edge.branch) / 1000;
  const sortBy = (column: string[], key: (id: string) => number | null) => {
    const keyed = column.map((id, index) => ({ id, index, key: key(id) }));
    keyed.sort((a, b) => (a.key ?? a.index) - (b.key ?? b.index) || a.index - b.index);
    column.splice(0, column.length, ...keyed.map((entry) => entry.id));
  };
  const forwardSweep = () => {
    for (let index = 1; index < columns.length; index += 1) {
      sortBy(columns[index], (id) =>
        mean(incoming.get(id)!.map((edge) => slot.get(edge.source)! + branchIndex(edge))),
      );
      renumber();
    }
  };
  // Back from the right, by the targets' slots alone (ties keep the forward
  // order, which already holds the branch order).
  const backwardSweep = () => {
    for (let index = columns.length - 2; index >= 0; index -= 1) {
      sortBy(columns[index], (id) =>
        mean(outgoing.get(id)!.map((edge) => slot.get(edge.target)!)),
      );
      renumber();
    }
  };
  for (let sweep = 0; sweep < SWEEPS; sweep += 1) {
    forwardSweep();
    backwardSweep();
  }
  // End going forward, so each column follows the branch order of the one before.
  forwardSweep();
  return { columns, rank, incoming, outgoing, backEdges };
}

const mean = (values: number[]) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

/**
 * Lay the graph out left to right. `heightOf` gives a card's height and
 * `handleTop` the y (from the card's top) of the source handle an edge leaves
 * by — the shared card's geometry unless the caller draws something else.
 */
export function layoutWorkflow(
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<LayoutEdge>,
  {
    heightOf,
    handleTop,
    isTrigger,
    width = NODE_CARD.width,
  }: {
    heightOf: (id: string) => number;
    /** Source handle y for an edge leaving `id` by `branch`. */
    handleTop: (id: string, branch: string | null | undefined) => number;
    isTrigger?: (id: string) => boolean;
    width?: number;
  },
): WorkflowLayout {
  const { columns, rank, incoming, backEdges } = rankAndOrder(nodes, edges, { handleTop, isTrigger });

  // 4. y: aim each card's target handle at its inputs' handles, then keep the gap.
  const y = new Map<string, number>();
  columns.forEach((column) => {
    let floor = -Infinity;
    for (const id of column) {
      const wanted = mean(
        incoming
          .get(id)!
          .filter((edge) => y.has(edge.source))
          .map((edge) => y.get(edge.source)! + handleTop(edge.source, edge.branch) - HEADER_HANDLE_TOP),
      );
      const top = Math.max(wanted ?? (floor === -Infinity ? 0 : floor), floor);
      y.set(id, top);
      floor = top + heightOf(id) + LAYOUT_GAP.y;
    }
  });
  const minY = Math.min(0, ...Array.from(y.values()));

  const positions: Record<string, LayoutPoint> = {};
  for (const node of nodes) {
    positions[node.id] = {
      x: rank.get(node.id)! * (width + LAYOUT_GAP.x),
      y: y.get(node.id)! - minY,
    };
  }
  return { positions, backEdges };
}

/** Top → bottom spacing (px): between rows, and between cards in one row. */
export const LAYOUT_GAP_TB = { x: 24, y: 64 } as const;

/**
 * The widest the run view's top → bottom graph may be at zoom 1 (px): a
 * crowded row there narrows its cards. The builder never narrows (its row
 * grows wider and the phone pans), so its titles stay readable.
 */
export const TB_MAX_WIDTH = 430;

export type WorkflowLayoutTB = WorkflowLayout & {
  /** Each card's width (a crowded row narrows its cards to fit `maxWidth`). */
  widths: Record<string, number>;
};

/**
 * Lay the graph out top to bottom (a phone, plan 50 D3): the same ranks and
 * order as left → right, each rank a row centred on x = 0, rows `LAYOUT_GAP_TB.y`
 * apart under the tallest card of the row above. A row wider than
 * `maxWidth` narrows its cards (`Infinity`: never; the row just grows wider).
 * Every node gets a slot of its own, so no two cards ever overlap — two
 * triggers, or a step nothing leads into, share the first row.
 */
export function layoutWorkflowTB(
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<LayoutEdge>,
  {
    heightOf,
    branchesOf,
    isTrigger,
    width,
    maxWidth = TB_MAX_WIDTH,
  }: {
    heightOf: (id: string) => number;
    /** A node's branches, in handle order (orders a row so `true` sits left of `false`). */
    branchesOf: (id: string) => ReadonlyArray<string>;
    isTrigger?: (id: string) => boolean;
    width: number;
    maxWidth?: number;
  },
): WorkflowLayoutTB {
  const handleTop = (id: string, branch: string | null | undefined) => {
    const index = branch ? branchesOf(id).indexOf(branch) : -1;
    return index >= 0 ? index + 1 : 0;
  };
  const { columns, backEdges } = rankAndOrder(nodes, edges, { handleTop, isTrigger });
  const positions: Record<string, LayoutPoint> = {};
  const widths: Record<string, number> = {};
  let top = 0;
  for (const row of columns) {
    if (!row.length) continue;
    const n = row.length;
    const cardWidth = Math.min(width, Math.floor((maxWidth - LAYOUT_GAP_TB.x * (n - 1)) / n));
    const total = n * cardWidth + LAYOUT_GAP_TB.x * (n - 1);
    let left = -total / 2;
    for (const id of row) {
      positions[id] = { x: Math.round(left), y: top };
      widths[id] = cardWidth;
      left += cardWidth + LAYOUT_GAP_TB.x;
    }
    top += Math.max(...row.map(heightOf)) + LAYOUT_GAP_TB.y;
  }
  return { positions, widths, backEdges };
}

// ---- Restructure helpers (the canvas menu's Layout ▸ Restructure) ----------

/** A box per node id: where it is and how big (flow px). */
export type LayoutBoxes = Record<string, LayoutBox>;

const snapTo = (value: number, grid: number) => Math.round(value / grid) * grid;

/**
 * Push apart the cards of each column that overlap (keeping their order and
 * the gap), so a helper that moved cards never leaves two on top of each other.
 */
function separateColumns(boxes: LayoutBoxes, positions: Record<string, LayoutPoint>, gap: number) {
  const columns = new Map<number, string[]>();
  for (const id of Object.keys(positions)) {
    const key = positions[id].x;
    (columns.get(key) ?? columns.set(key, []).get(key)!).push(id);
  }
  for (const ids of columns.values()) {
    ids.sort((a, b) => positions[a].y - positions[b].y);
    let floor = -Infinity;
    for (const id of ids) {
      const y = Math.max(positions[id].y, floor);
      positions[id] = { ...positions[id], y };
      floor = y + boxes[id].height + gap;
    }
  }
}

/**
 * Straighten branches: every step with exactly one way in from a step with
 * exactly one way out moves level with that way's handle (straight lines along
 * chains), each branch's first step level with its branch row; x is kept.
 * Overlaps a move would make in a column are pushed apart. Snapped to `grid`.
 */
export function straightenBranches(
  boxes: LayoutBoxes,
  edges: ReadonlyArray<LayoutEdge>,
  handleTop: (id: string, branch: string | null | undefined) => number,
  grid = 16,
): Record<string, LayoutPoint> {
  const positions: Record<string, LayoutPoint> = Object.fromEntries(
    Object.entries(boxes).map(([id, box]) => [id, { x: box.x, y: box.y }]),
  );
  const valid = edges.filter((edge) => boxes[edge.source] && boxes[edge.target] && edge.source !== edge.target);
  const back = findBackEdges(Object.keys(boxes).map((id) => ({ id })), valid);
  const forward = valid.filter((edge) => !back.has(edge.id));
  const into = new Map<string, LayoutEdge[]>();
  for (const edge of forward) (into.get(edge.target) ?? into.set(edge.target, []).get(edge.target)!).push(edge);
  // Left to right, so a chain straightens from its start.
  const order = Object.keys(boxes).sort((a, b) => boxes[a].x - boxes[b].x || boxes[a].y - boxes[b].y);
  for (const id of order) {
    const ins = into.get(id) ?? [];
    if (ins.length !== 1) continue;
    const edge = ins[0];
    positions[id] = {
      x: positions[id].x,
      y: snapTo(positions[edge.source].y + handleTop(edge.source, edge.branch) - HEADER_HANDLE_TOP, grid),
    };
  }
  separateColumns(boxes, positions, CLEAN_MIN_GAP.y);
  return Object.fromEntries(
    Object.entries(positions).map(([id, point]) => [id, { x: snapTo(point.x, grid), y: snapTo(point.y, grid) }]),
  );
}

/** Compact spacing: the gaps the tight layout keeps (px). */
export const COMPACT_GAP = { x: 96, y: 32 } as const;

/**
 * Compact spacing: the columns (cards sharing an x) close up to
 * `COMPACT_GAP.x` apart and the cards in each column to `COMPACT_GAP.y`,
 * keeping every card's column and order; the left-most column and each
 * column's top card stay where they are.
 */
export function compactSpacing(boxes: LayoutBoxes, grid = 16): Record<string, LayoutPoint> {
  const ids = Object.keys(boxes);
  if (!ids.length) return {};
  // Cards whose left edges are within a card's width of each other share a column.
  const sorted = [...ids].sort((a, b) => boxes[a].x - boxes[b].x);
  const columns: string[][] = [];
  for (const id of sorted) {
    const last = columns[columns.length - 1];
    if (last && boxes[id].x - boxes[last[0]].x < boxes[last[0]].width / 2) last.push(id);
    else columns.push([id]);
  }
  const positions: Record<string, LayoutPoint> = {};
  let x = boxes[columns[0][0]].x;
  for (const column of columns) {
    column.sort((a, b) => boxes[a].y - boxes[b].y);
    let y = boxes[column[0]].y;
    let widest = 0;
    for (const id of column) {
      positions[id] = { x: snapTo(x, grid), y: snapTo(y, grid) };
      y += boxes[id].height + COMPACT_GAP.y;
      widest = Math.max(widest, boxes[id].width);
    }
    x += widest + COMPACT_GAP.x;
  }
  return positions;
}

/** The axis a selection is spread along: the one with the larger extent. */
function spreadAxis(boxes: LayoutBoxes, ids: ReadonlyArray<string>): "x" | "y" {
  const xs = ids.map((id) => boxes[id].x);
  const ys = ids.map((id) => boxes[id].y);
  return Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys) ? "x" : "y";
}

/**
 * Align the selection: steps spread left to right line up on one row (the
 * first one's y), steps spread top to bottom on one column (the first one's x;
 * "first" = left-most / top-most). Fewer than two: nothing moves.
 */
export function alignSelection(
  boxes: LayoutBoxes,
  ids: ReadonlyArray<string>,
  grid = 16,
): Record<string, LayoutPoint> {
  const picked = ids.filter((id) => boxes[id]);
  if (picked.length < 2) return {};
  const axis = spreadAxis(boxes, picked);
  const sorted = [...picked].sort((a, b) => boxes[a][axis] - boxes[b][axis]);
  const anchor = boxes[sorted[0]];
  return Object.fromEntries(
    picked.map((id) => [
      id,
      axis === "x"
        ? { x: snapTo(boxes[id].x, grid), y: snapTo(anchor.y, grid) }
        : { x: snapTo(anchor.x, grid), y: snapTo(boxes[id].y, grid) },
    ]),
  );
}

/**
 * Distribute the selection: along the axis it is spread on, the first and last
 * steps stay and the ones between get equal gaps. Fewer than three: nothing moves.
 */
export function distributeSelection(
  boxes: LayoutBoxes,
  ids: ReadonlyArray<string>,
  grid = 16,
): Record<string, LayoutPoint> {
  const picked = ids.filter((id) => boxes[id]);
  if (picked.length < 3) return {};
  const axis = spreadAxis(boxes, picked);
  const size = (id: string) => (axis === "x" ? boxes[id].width : boxes[id].height);
  const sorted = [...picked].sort((a, b) => boxes[a][axis] - boxes[b][axis]);
  const first = boxes[sorted[0]][axis];
  const last = sorted[sorted.length - 1];
  const span = boxes[last][axis] + size(last) - first;
  const filled = sorted.reduce((sum, id) => sum + size(id), 0);
  const gap = (span - filled) / (sorted.length - 1);
  const out: Record<string, LayoutPoint> = {};
  let at = first;
  for (const id of sorted) {
    out[id] =
      axis === "x"
        ? { x: snapTo(at, grid), y: snapTo(boxes[id].y, grid) }
        : { x: snapTo(boxes[id].x, grid), y: snapTo(at, grid) };
    at += size(id) + gap;
  }
  return out;
}

const overlaps = (a: LayoutBox, b: LayoutBox, margin: number) =>
  a.x < b.x + b.width + margin &&
  b.x < a.x + a.width + margin &&
  a.y < b.y + b.height + margin &&
  b.y < a.y + a.height + margin;

/**
 * Hand-placed cards over a clean layout (a phone's moves and the steps it put
 * where a finger dropped them, never saved): each keeps its point unless it
 * would overlap a card already placed (or come within `gap` of one), then it
 * steps right past that card until it is clear. The layout's own cards never
 * move, and a moved card whose node is gone is dropped — so a stale move can
 * never draw one card on top of another after the graph changed under it.
 */
export function settleMovedBoxes(
  base: Record<string, LayoutPoint>,
  moved: Record<string, LayoutPoint>,
  size: (id: string) => { width: number; height: number },
  gap: number = LAYOUT_GAP_TB.x,
): Record<string, LayoutPoint> {
  const out: Record<string, LayoutPoint> = { ...base };
  const placed: LayoutBox[] = Object.keys(base)
    .filter((id) => !(id in moved))
    .map((id) => ({ ...base[id], ...size(id) }));
  for (const id of Object.keys(moved)) {
    if (!(id in base)) continue;
    const box: LayoutBox = { x: moved[id].x, y: moved[id].y, ...size(id) };
    // Each step lands strictly right of one placed card: at most one per card.
    for (let step = 0; step <= placed.length; step += 1) {
      const hit = placed.find((other) => overlaps(box, other, gap));
      if (!hit) break;
      box.x = hit.x + hit.width + gap;
    }
    out[id] = { x: box.x, y: box.y };
    placed.push(box);
  }
  return out;
}

/** Points along a left → right bezier between two handles (as the canvas draws it). */
export function bezierPoints(from: LayoutPoint, to: LayoutPoint, steps = 24): LayoutPoint[] {
  const pull = Math.max(Math.abs(to.x - from.x) / 2, 40);
  const c1 = { x: from.x + pull, y: from.y };
  const c2 = { x: to.x - pull, y: to.y };
  const points: LayoutPoint[] = [];
  for (let step = 1; step < steps; step += 1) {
    const t = step / steps;
    const u = 1 - t;
    points.push({
      x: u * u * u * from.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * to.x,
      y: u * u * u * from.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * to.y,
    });
  }
  return points;
}

const inside = (point: LayoutPoint, box: LayoutBox) =>
  point.x > box.x && point.x < box.x + box.width && point.y > box.y && point.y < box.y + box.height;

/**
 * Whether a set of positions reads cleanly left to right: no two cards
 * overlap (or sit closer than `CLEAN_MIN_GAP`), every forward edge goes right
 * with room for its curve, and no forward edge's curve passes through a card
 * it does not join. The run view keeps the spec's own positions when they
 * pass, and lays the graph out itself otherwise.
 */
export function layoutIsClean(
  boxes: Record<string, LayoutBox>,
  edges: ReadonlyArray<LayoutEdge>,
  backEdges: ReadonlySet<string>,
  handleTop: (id: string, branch: string | null | undefined) => number,
): boolean {
  const list = Object.entries(boxes);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (overlaps(list[i][1], list[j][1], CLEAN_MIN_GAP.y)) return false;
    }
  }
  for (const edge of edges) {
    if (backEdges.has(edge.id)) continue;
    const source = boxes[edge.source];
    const target = boxes[edge.target];
    if (!source || !target) continue;
    const from = { x: source.x + source.width, y: source.y + handleTop(edge.source, edge.branch) };
    const to = { x: target.x, y: target.y + HEADER_HANDLE_TOP };
    if (to.x - from.x < CLEAN_MIN_GAP.x) return false;
    for (const point of bezierPoints(from, to)) {
      for (const [id, box] of list) {
        if (id !== edge.source && id !== edge.target && inside(point, box)) return false;
      }
    }
  }
  return true;
}

/** Top → bottom: how far left of the cards between its ends a back-edge runs. */
export function backEdgeSide(boxes: Record<string, LayoutBox>, sourceId: string, targetId: string): number {
  const source = boxes[sourceId];
  const target = boxes[targetId];
  if (!source || !target) return 0;
  const top = Math.min(source.y, target.y);
  const bottom = Math.max(source.y + source.height, target.y + target.height);
  let left = Math.min(source.x, target.x);
  for (const box of Object.values(boxes)) {
    if (box.y < bottom && box.y + box.height > top) left = Math.min(left, box.x);
  }
  return left - 28;
}

/**
 * How far below the cards a back-edge's arc runs: under every card whose
 * column lies between its two ends (plus its own two cards), with room to spare.
 */
export function backEdgeFloor(
  boxes: Record<string, LayoutBox>,
  sourceId: string,
  targetId: string,
  clearance = 36,
): number {
  const source = boxes[sourceId];
  const target = boxes[targetId];
  if (!source || !target) return 0;
  const left = Math.min(source.x, target.x) - 60;
  const right = Math.max(source.x + source.width, target.x + target.width) + 60;
  let bottom = Math.max(source.y + source.height, target.y + target.height);
  for (const box of Object.values(boxes)) {
    if (box.x < right && box.x + box.width > left) bottom = Math.max(bottom, box.y + box.height);
  }
  return bottom + clearance;
}

/** The shared card's source-handle y for an edge leaving by `branch` (header middle when plain). */
export const cardHandleTop = (branches: ReadonlyArray<string>, branch: string | null | undefined) => {
  const index = branch ? branches.indexOf(branch) : -1;
  return index >= 0 ? branchHandleTop(index) : HEADER_HANDLE_TOP;
};

/** How far a back-edge's arc swings out past its two handles before turning (px). */
export const BACK_EDGE_SWING = 56;

/**
 * A back-edge's path: out of the source's right handle, round and down under
 * the cards to `floorY`, left along it, then up and into the target's left
 * handle — a racetrack arc that never crosses a card. Returns the path and the
 * middle of its floor run (for an edit-mode delete button).
 */
export function backEdgePath(
  source: LayoutPoint,
  target: LayoutPoint,
  floorY: number,
): { path: string; mid: LayoutPoint } {
  const floor = Math.max(floorY, source.y + 24, target.y + 24);
  const swing = BACK_EDGE_SWING;
  const path = [
    `M ${source.x},${source.y}`,
    `C ${source.x + swing},${source.y} ${source.x + swing},${floor} ${source.x},${floor}`,
    `L ${target.x},${floor}`,
    `C ${target.x - swing},${floor} ${target.x - swing},${target.y} ${target.x},${target.y}`,
  ].join(" ");
  return { path, mid: { x: (source.x + target.x) / 2, y: floor } };
}

/** The small arrowhead at a target handle: heading right (LR) or down (TB). */
export function arrowHeadPath(tip: LayoutPoint, length = 7, half = 3.5, direction: "LR" | "TB" = "LR"): string {
  if (direction === "TB") {
    return `M ${tip.x - half},${tip.y - length} L ${tip.x},${tip.y} L ${tip.x + half},${tip.y - length} Z`;
  }
  return `M ${tip.x - length},${tip.y - half} L ${tip.x},${tip.y} L ${tip.x - length},${tip.y + half} Z`;
}

/**
 * Top → bottom back-edge: out of the source's bottom handle, round to the
 * left of the cards at `sideX`, up along it, then into the target's top
 * handle. Returns the path and the middle of its side run.
 */
export function backEdgePathTB(
  source: LayoutPoint,
  target: LayoutPoint,
  sideX: number,
): { path: string; mid: LayoutPoint } {
  const side = Math.min(sideX, source.x - 24, target.x - 24);
  const swing = 40;
  const path = [
    `M ${source.x},${source.y}`,
    `C ${source.x},${source.y + swing} ${side},${source.y + swing} ${side},${source.y}`,
    `L ${side},${target.y}`,
    `C ${side},${target.y - swing} ${target.x},${target.y - swing} ${target.x},${target.y}`,
  ].join(" ");
  return { path, mid: { x: side, y: (source.y + target.y) / 2 } };
}
