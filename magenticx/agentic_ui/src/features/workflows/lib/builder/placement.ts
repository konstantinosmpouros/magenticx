import type {
  WorkflowDraftAction,
  WorkflowEdgeDef,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowPlacement,
  WorkflowSpec,
} from "@/shared/lib/types";
import { wt } from "@/features/workflows/lib/i18n";
import { LAYOUT_GAP, LAYOUT_GAP_TB } from "@/features/workflows/lib/layout";
import { NODE_CARD, NODE_CARD_TB, nodeBranches, nodeHasPlainOut } from "@/features/workflows/lib/nodeCard";
import { draftReducer, snap } from "./draft";
import { nextNodePosition } from "./flow";
import { canConnect, kindInfoOf } from "./graph";
import { newEdgeId } from "./ids";

/**
 * Where a new step goes on the canvas (plan 50 R2): the pure half of every
 * "add a step" gesture, so each one is a single draft action (one undo step)
 * and unit-tested without React Flow.
 *
 * - `canvas`: dropped on empty canvas — lands where it was let go, unconnected.
 * - `after`: "+" on a handle, Add step with a step picked, or a handle dragged
 *   to empty canvas (`at` set: it lands there) — connected from that handle.
 * - `edge`: dropped on (or "+" on) a connection — inserted into it: the old
 *   edge goes, source → new step → target, and the steps from the target on
 *   move right to make room when there is none.
 */

export type PlacementResult =
  | { ok: true; action: WorkflowDraftAction; node: WorkflowNodeDef; edgeIds: string[] }
  | { ok: false; reason: string };

/** The node at `position` (snapped), unchanged otherwise. */
const at = (node: WorkflowNodeDef, position: { x: number; y: number }): WorkflowNodeDef => ({
  ...node,
  position: snap(position),
});

/** Ids of the steps reachable from `start` (itself included), along forward edges. */
function downstream(spec: WorkflowSpec, start: string, stop: string): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const edge of spec.edges) {
      if (edge.source === id && edge.target !== stop && !seen.has(edge.target)) {
        seen.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return seen;
}

/**
 * The draft action that puts `node` (a new step, its id free in `spec`) where
 * `placement` says, or why it can't go there (a trigger inserted on an edge).
 */
export function placeStep(
  spec: WorkflowSpec,
  catalog: readonly WorkflowNodeKindInfo[],
  node: WorkflowNodeDef,
  placement: WorkflowPlacement,
): PlacementResult {
  const taken = new Set(spec.edges.map((edge) => edge.id));
  const nextEdge = (source: string, target: string, branch: string | null): WorkflowEdgeDef => {
    const id = newEdgeId(taken);
    taken.add(id);
    return { id, source, target, branch };
  };

  if (placement.type === "canvas") {
    const placed = at(node, placement.at);
    return { ok: true, action: { type: "batch", actions: [{ type: "add-node", node: placed }] }, node: placed, edgeIds: [] };
  }

  if (placement.type === "after") {
    const placed = at(node, placement.at ?? nextNodePosition(spec, placement.source));
    const actions: WorkflowDraftAction[] = [{ type: "add-node", node: placed }];
    const withNode = { nodes: [...spec.nodes, placed], edges: spec.edges };
    const connection = { source: placement.source, target: placed.id, branch: placement.branch };
    const edgeIds: string[] = [];
    // A handle that already leads somewhere (Add step after a wired step): placed, not connected.
    if (canConnect(withNode, catalog, connection).ok) {
      const edge = nextEdge(connection.source, connection.target, connection.branch);
      actions.push({ type: "add-edge", edge });
      edgeIds.push(edge.id);
    }
    return { ok: true, action: { type: "batch", actions }, node: placed, edgeIds };
  }

  const edge = spec.edges.find((entry) => entry.id === placement.edgeId);
  if (!edge) return { ok: false, reason: wt("connect.gone") };
  const source = spec.nodes.find((entry) => entry.id === edge.source);
  const target = spec.nodes.find((entry) => entry.id === edge.target);
  if (!source || !target) return { ok: false, reason: wt("connect.gone") };

  // Between the two cards; when they are too close, everything from the target
  // on moves on (right; down when the graph reads top to bottom).
  const tb = spec.layout?.direction === "TB";
  const axis = tb ? "y" : "x";
  const pitch = tb ? NODE_CARD_TB.headerHeight + NODE_CARD_TB.branchRowHeight + LAYOUT_GAP_TB.y : NODE_CARD.width + LAYOUT_GAP.x;
  const room = target.position[axis] - source.position[axis] >= 2 * pitch;
  const along = (point: { x: number; y: number }, by: number) =>
    tb ? { x: point.x, y: point.y + by } : { x: point.x + by, y: point.y };
  const placed = at(
    node,
    room
      ? { x: (source.position.x + target.position.x) / 2, y: (source.position.y + target.position.y) / 2 }
      : tb
        ? { x: target.position.x, y: source.position.y + pitch }
        : { x: source.position.x + pitch, y: target.position.y },
  );
  const actions: WorkflowDraftAction[] = [];
  if (!room) {
    const shift = source.position[axis] + 2 * pitch - target.position[axis];
    const moving = downstream(spec, target.id, source.id);
    const positions = Object.fromEntries(
      spec.nodes
        .filter((entry) => moving.has(entry.id))
        .map((entry) => [entry.id, snap(along(entry.position, shift))]),
    );
    actions.push({ type: "move-nodes", positions });
  }
  actions.push({ type: "add-node", node: placed }, { type: "remove", nodeIds: [], edgeIds: [edge.id] });
  const info = kindInfoOf(catalog, node.kind);
  const outBranch = nodeHasPlainOut(node, info) ? null : (nodeBranches(node, info)[0] ?? null);
  const into = nextEdge(edge.source, placed.id, edge.branch ?? null);
  const out = nextEdge(placed.id, edge.target, outBranch);
  const rewired = draftReducer(spec, { type: "batch", actions });
  const firstCheck = canConnect(rewired, catalog, { ...into, branch: into.branch ?? null });
  if (!firstCheck.ok) return { ok: false, reason: firstCheck.reason };
  const secondCheck = canConnect(draftReducer(rewired, { type: "add-edge", edge: into }), catalog, { ...out, branch: out.branch ?? null });
  if (!secondCheck.ok) return { ok: false, reason: secondCheck.reason };
  actions.push({ type: "add-edge", edge: into }, { type: "add-edge", edge: out });
  return { ok: true, action: { type: "batch", actions }, node: placed, edgeIds: [into.id, out.id] };
}
