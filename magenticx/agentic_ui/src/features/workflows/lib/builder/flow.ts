import type {
  WorkflowNoteCardData,
  WorkflowBuilderSelection,
  WorkflowEdgeDef,
  WorkflowNodeKindInfo,
  WorkflowSchedule,
  WorkflowSpec,
} from "@/shared/lib/types";
import type { WorkflowFlowEdge, WorkflowFlowNode, WorkflowNoteFlowNode } from "@/features/workflows/lib/graph";
import { nodeLabel } from "@/shared/lib/workflowKinds";
import {
  backEdgeFloor,
  backEdgeSide,
  cardHandleTop,
  findBackEdges,
  LAYOUT_GAP,
  LAYOUT_GAP_TB,
  layoutWorkflow,
  layoutWorkflowTB,
  settleMovedBoxes,
  type LayoutBox,
  type LayoutBoxes,
  type LayoutPoint,
} from "@/features/workflows/lib/layout";
import {
  NODE_CARD,
  NODE_CARD_TB,
  NOTE_NODE_TYPE,
  WORKFLOW_EDGE_TYPE,
  WORKFLOW_NODE_TYPE,
  nodeBranches,
  nodeHasPlainOut,
  nodeCardHeight,
  sourceHandleId,
} from "@/features/workflows/lib/nodeCard";
import { LLM_KIND, TOOL_KIND, isTriggerKind, kindInfoOf } from "./graph";
import { snap } from "./draft";
import { NOTE_FLOW_PREFIX, NOTE_WIDTH } from "./consts";
import { SCHEDULE_TRIGGER_KIND, scheduleNodeSubtitle } from "./schedule";
import { WORKFLOW_TRIGGER_KIND, workflowTriggerSubtitle } from "./workflowTrigger";
import { toolNodeSubtitle } from "./toolArgs";
import { isTurnedOff } from "./stepSettings";
import { ERROR_BRANCH } from "@/shared/lib/workflowStepSettings";

/**
 * The builder's spec ↔ React Flow. `specToFlow` draws the draft with the
 * shared card and edge in edit mode — at the spec's own positions (the
 * builder never re-lays the graph by itself), each edge from its branch's
 * handle, loop-closing edges as arcs under the cards, the selection and each
 * node's issue count on top. `flowToSpec` reads positions and edges back,
 * the branch from an edge's source handle. `layoutSpec` is the "Tidy up"
 * button: the view's auto-layout (lib/layout), snapped to the grid.
 */

export type BuilderFlowOptions = {
  catalog: readonly WorkflowNodeKindInfo[];
  issueCounts?: ReadonlyMap<string, number>;
  errorNodes?: ReadonlySet<string>;
  selection?: WorkflowBuilderSelection;
  onDeleteNode?: (nodeId: string) => void;
  onDeleteEdge?: (edgeId: string) => void;
  /** The saved workflow's live schedule: the trigger's subtitle shows its next run while the config matches it. */
  savedSchedule?: WorkflowSchedule | null;
  now?: Date;
  /** Which way the canvas reads (default left → right, at the spec's positions). */
  direction?: "LR" | "TB";
  /**
   * Where each card is drawn instead of the spec's position (a phone's top →
   * bottom layout and its hand moves, which are never saved) and its width.
   */
  positions?: Record<string, LayoutPoint>;
  widths?: Record<string, number>;
  /** "+" past a dangling handle / on an edge: the step picker opens there. */
  onAddAfter?: (nodeId: string, branch: string | null, rect: DOMRect) => void;
  onInsertOnEdge?: (edgeId: string, rect: DOMRect) => void;
  /** The edge a dragged step would be inserted into (highlighted). */
  dropEdgeId?: string | null;
  /** The step a touch long-press lifted. */
  carriedId?: string | null;
  /** Steps with a pinned output (plan 50 R7): a "Pinned" badge. */
  pinnedNodes?: ReadonlySet<string>;
};

/**
 * The edges in a fan-out or a fan-in (their source leads to more than one
 * step, or their target is led into by more than one): their midpoints sit
 * close together, so a touch screen keeps their insert "+" out of sight
 * until the edge is picked (one "+" per plain edge stays in sight).
 */
export function denseEdges(edges: ReadonlyArray<Pick<WorkflowEdgeDef, "id" | "source" | "target">>): Set<string> {
  const outs = new Map<string, number>();
  const ins = new Map<string, number>();
  for (const edge of edges) {
    outs.set(edge.source, (outs.get(edge.source) ?? 0) + 1);
    ins.set(edge.target, (ins.get(edge.target) ?? 0) + 1);
  }
  return new Set(
    edges
      .filter((edge) => (outs.get(edge.source) ?? 0) > 1 || (ins.get(edge.target) ?? 0) > 1)
      .map((edge) => edge.id),
  );
}

const branchesFor = (spec: WorkflowSpec, catalog: readonly WorkflowNodeKindInfo[]) =>
  new Map(
    spec.nodes.map((node) => [node.id, nodeBranches(node, kindInfoOf(catalog, node.kind), spec.edges)]),
  );

export function specToFlow(
  spec: WorkflowSpec,
  {
    catalog,
    issueCounts = new Map(),
    errorNodes = new Set(),
    selection = { nodes: [], edges: [] },
    onDeleteNode,
    onDeleteEdge,
    savedSchedule = null,
    now = new Date(),
    direction = "LR",
    positions,
    widths,
    onAddAfter,
    onInsertOnEdge,
    dropEdgeId = null,
    carriedId = null,
    pinnedNodes,
  }: BuilderFlowOptions,
): { nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] } {
  const branchesOf = branchesFor(spec, catalog);
  const isTrigger = (id: string) => {
    const node = spec.nodes.find((entry) => entry.id === id);
    return node ? isTriggerKind(catalog, node.kind) : false;
  };
  const baseWidth = direction === "TB" ? NODE_CARD_TB.width : NODE_CARD.width;
  const boxes: Record<string, LayoutBox> = Object.fromEntries(
    spec.nodes.map((node) => {
      const at = positions?.[node.id] ?? node.position;
      return [
        node.id,
        {
          x: at.x,
          y: at.y,
          width: widths?.[node.id] ?? baseWidth,
          height: nodeCardHeight(branchesOf.get(node.id)?.length ?? 0, direction),
        },
      ];
    }),
  );
  const wiredOf = (id: string) =>
    spec.edges.filter((edge) => edge.source === id).map((edge) => edge.branch ?? "");
  const pickedNodes = new Set(selection.nodes);
  const pickedEdges = new Set(selection.edges);

  const nodes: WorkflowFlowNode[] = spec.nodes.map((node) => {
    const kindInfo = kindInfoOf(catalog, node.kind);
    const issueCount = issueCounts.get(node.id) ?? 0;
    const label = nodeLabel(node);
    const toolName = node.kind === TOOL_KIND ? toolNodeSubtitle(node.config) : null;
    const subtitle =
      node.kind === SCHEDULE_TRIGGER_KIND
        ? scheduleNodeSubtitle(node.config, now, savedSchedule)
        : node.kind === WORKFLOW_TRIGGER_KIND
          ? workflowTriggerSubtitle(node.config)
          : toolName
          ? { text: toolName, paused: false }
          : null;
    return {
      id: node.id,
      type: WORKFLOW_NODE_TYPE,
      position: { x: boxes[node.id].x, y: boxes[node.id].y },
      width: boxes[node.id].width,
      height: boxes[node.id].height,
      ...(carriedId === node.id ? { className: "wf-carried", zIndex: 1000 } : {}),
      selected: pickedNodes.has(node.id),
      // Every step, the trigger too, is deleted on the canvas (its card's
      // delete, Backspace / Delete); "exactly one trigger" is the checks' rule.
      deletable: true,
      ariaLabel: [label, kindInfo?.label ?? node.kind, issueCount ? `${issueCount} issues` : null]
        .filter(Boolean)
        .join(", "),
      data: {
        nodeId: node.id,
        kind: node.kind,
        label: node.label?.trim() ?? "",
        kindInfo,
        mode: "edit",
        branches: branchesOf.get(node.id) ?? [],
        ...((branchesOf.get(node.id) ?? []).length && nodeHasPlainOut(node, kindInfo) ? { plainOut: true } : {}),
        ...(isTurnedOff(node, kindInfo) ? { off: true } : {}),
        ...(pinnedNodes?.has(node.id) ? { pinned: true } : {}),
        isTrigger: isTrigger(node.id),
        issueCount,
        hasErrors: errorNodes.has(node.id),
        selected: pickedNodes.has(node.id),
        ...(subtitle ? { subtitle: subtitle.text, subtitlePaused: subtitle.paused } : {}),
        ...(node.kind === LLM_KIND && typeof node.config.model === "string" && node.config.model
          ? { modelSpec: node.config.model }
          : {}),
        ...(onDeleteNode ? { onDelete: onDeleteNode } : {}),
        ...(direction === "TB" ? { direction } : {}),
        ...(onAddAfter ? { onAdd: onAddAfter, wired: wiredOf(node.id) } : {}),
        ...(carriedId === node.id ? { carried: true } : {}),
      },
    };
  });

  const known = new Set(spec.nodes.map((node) => node.id));
  const valid = spec.edges.filter((edge) => known.has(edge.source) && known.has(edge.target));
  const back = findBackEdges(spec.nodes, valid, isTrigger);
  const dense = denseEdges(valid.filter((edge) => !back.has(edge.id)));
  const edges: WorkflowFlowEdge[] = valid.map((edge) => {
    const isBack = back.has(edge.id);
    return {
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: sourceHandleId(edge.branch) ?? null,
      type: WORKFLOW_EDGE_TYPE,
      selected: pickedEdges.has(edge.id),
      className: ["workflow-flow-edge", isBack ? "is-back" : null, edge.branch === ERROR_BRANCH ? "is-error-path" : null]
        .filter(Boolean)
        .join(" "),
      data: {
        mode: "edit",
        branch: edge.branch ?? null,
        back: isBack,
        ...(isBack && direction === "LR" ? { floorY: backEdgeFloor(boxes, edge.source, edge.target) } : {}),
        ...(isBack && direction === "TB" ? { sideX: backEdgeSide(boxes, edge.source, edge.target) } : {}),
        ...(onDeleteEdge ? { onDelete: onDeleteEdge } : {}),
        ...(direction === "TB" ? { direction } : {}),
        ...(onInsertOnEdge && !isBack ? { onInsert: onInsertOnEdge } : {}),
        ...(dense.has(edge.id) ? { dense: true } : {}),
        ...(dropEdgeId === edge.id ? { drop: true } : {}),
      },
    };
  });
  return { nodes, edges };
}

/** Equal as far as a card or an edge can tell: same keys, values `===` (arrays and plain objects one level down). */
function sameShallow(a: unknown, b: unknown, depth = 2): boolean {
  if (Object.is(a, b)) return true;
  if (depth === 0 || !a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && sameShallow(left[key], right[key], depth - 1));
}

/**
 * The new flow, keeping every node and edge object that did not change from
 * `previous` (and `previous`'s arrays themselves when nothing changed). A
 * keystroke in the inspector rebuilds the whole flow from the draft; without
 * this every card got a new object, so React Flow re-adopted every node and
 * re-rendered every card for a change to one. Now only the edited step's card
 * (and the edges that really changed) are new.
 */
export function reuseUnchangedFlow(
  previous: { nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] } | null,
  next: { nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] },
): { nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] } {
  if (!previous) return next;
  const keep = <T extends { id: string }>(before: readonly T[], after: T[]): T[] => {
    const byId = new Map(before.map((item) => [item.id, item]));
    let changed = before.length !== after.length;
    const merged = after.map((item, index) => {
      const old = byId.get(item.id);
      if (old && sameShallow(old, item, 3)) {
        if (before[index] !== old) changed = true;
        return old;
      }
      changed = true;
      return item;
    });
    return changed ? merged : (before as T[]);
  };
  const nodes = keep(previous.nodes, next.nodes);
  const edges = keep(previous.edges, next.edges);
  return nodes === previous.nodes && edges === previous.edges ? previous : { nodes, edges };
}

/** A note's React Flow id (prefixed: never a step's), and back. */
export const noteFlowId = (noteId: string) => `${NOTE_FLOW_PREFIX}${noteId}`;
export const noteIdOf = (flowId: string): string | null =>
  flowId.startsWith(NOTE_FLOW_PREFIX) ? flowId.slice(NOTE_FLOW_PREFIX.length) : null;

/**
 * The spec's sticky notes as React Flow nodes (plan 50 R3): at their saved
 * positions (or `positions`, keyed by note id: a phone's), never connectable,
 * drawn under the steps.
 */
export function notesToFlow(
  spec: WorkflowSpec,
  {
    positions,
    collapsed = false,
    readOnly = false,
    editingId = null,
    handlers,
  }: {
    positions?: Record<string, LayoutPoint>;
    collapsed?: boolean;
    readOnly?: boolean;
    editingId?: string | null;
    handlers: Pick<WorkflowNoteCardData, "onText" | "onWidth" | "onDelete" | "onEditingChange">;
  },
): WorkflowNoteFlowNode[] {
  return (spec.notes ?? []).map((note) => {
    const width = note.width ?? NOTE_WIDTH.default;
    return {
      id: noteFlowId(note.id),
      type: NOTE_NODE_TYPE,
      position: positions?.[note.id] ?? note.position,
      width,
      zIndex: -1,
      connectable: false,
      deletable: !readOnly,
      ariaLabel: `Note: ${note.text.split("\n")[0]?.replace(/[#*_`>]/g, "").trim() || "empty"}`,
      data: {
        noteId: note.id,
        text: note.text,
        width,
        collapsed,
        readOnly,
        editing: editingId === note.id,
        ...handlers,
      },
    };
  });
}

/**
 * A phone's notes (plan 50 D3): stacked above its top → bottom graph, left-aligned
 * with it, in the spec's order; never saved.
 */
export function phoneNotePositions(
  spec: WorkflowSpec,
  stepPositions: Record<string, LayoutPoint>,
): Record<string, LayoutPoint> {
  const points = Object.values(stepPositions);
  const left = points.length ? Math.min(...points.map((point) => point.x)) : 0;
  const top = points.length ? Math.min(...points.map((point) => point.y)) : 0;
  const notes = spec.notes ?? [];
  return Object.fromEntries(
    notes.map((note, index) => [note.id, { x: left, y: top - (notes.length - index) * 150 }]),
  );
}

/** The spec with the flow's positions and edges (branch = the edge's source handle); notes' positions too. */
export function flowToSpec(
  spec: WorkflowSpec,
  nodes: ReadonlyArray<Pick<WorkflowFlowNode, "id" | "position">>,
  edges: ReadonlyArray<Pick<WorkflowFlowEdge, "id" | "source" | "target" | "sourceHandle">>,
): WorkflowSpec {
  const positions = new Map(nodes.map((node) => [node.id, node.position]));
  const notePosition = (noteId: string) => positions.get(noteFlowId(noteId));
  return {
    ...spec,
    ...(spec.notes
      ? {
          notes: spec.notes.map((note) => {
            const position = notePosition(note.id);
            return position ? { ...note, position: { x: position.x, y: position.y } } : note;
          }),
        }
      : {}),
    nodes: spec.nodes.map((node) => {
      const position = positions.get(node.id);
      return position ? { ...node, position: { x: position.x, y: position.y } } : node;
    }),
    edges: edges.map(
      (edge): WorkflowEdgeDef => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        branch: edge.sourceHandle || null,
      }),
    ),
  };
}

/**
 * The phone's canvas (plan 50 D3): every card where the top → bottom
 * auto-layout puts it, and its width. Cards keep their full width: a wide
 * fan-out makes a wider row the phone pans across, never squeezed titles.
 * The spec's own (left → right) positions are not used and never changed by it.
 */
export function layoutSpecTB(
  spec: WorkflowSpec,
  catalog: readonly WorkflowNodeKindInfo[],
  { maxWidth = Number.POSITIVE_INFINITY }: { maxWidth?: number } = {},
): { positions: Record<string, LayoutPoint>; widths: Record<string, number> } {
  const branchesOf = branchesFor(spec, catalog);
  const { positions, widths } = layoutWorkflowTB(spec.nodes, spec.edges, {
    heightOf: (id) => nodeCardHeight(branchesOf.get(id)?.length ?? 0, "TB"),
    branchesOf: (id) => branchesOf.get(id) ?? [],
    isTrigger: (id) => {
      const node = spec.nodes.find((entry) => entry.id === id);
      return node ? isTriggerKind(catalog, node.kind) : false;
    },
    width: NODE_CARD_TB.width,
    maxWidth,
  });
  return { positions, widths };
}

/**
 * Where a phone draws each card: the top → bottom layout, with its hand moves
 * (and steps put where a finger dropped them) on top — each moved card kept
 * clear of every other (`settleMovedBoxes`), so a stale move never draws a
 * card over another after the graph changed under it.
 */
export function phoneDisplayPositions(
  spec: WorkflowSpec,
  catalog: readonly WorkflowNodeKindInfo[],
  layout: { positions: Record<string, LayoutPoint>; widths: Record<string, number> },
  moves: Record<string, LayoutPoint>,
): Record<string, LayoutPoint> {
  if (!Object.keys(moves).length) return layout.positions;
  const branchesOf = branchesFor(spec, catalog);
  return settleMovedBoxes(layout.positions, moves, (id) => ({
    width: layout.widths[id] ?? NODE_CARD_TB.width,
    height: nodeCardHeight(branchesOf.get(id)?.length ?? 0, "TB"),
  }));
}

/** Each step's box at its spec position (left → right), for the restructure helpers. */
export function specBoxes(spec: WorkflowSpec, catalog: readonly WorkflowNodeKindInfo[]): LayoutBoxes {
  const branchesOf = branchesFor(spec, catalog);
  return Object.fromEntries(
    spec.nodes.map((node) => [
      node.id,
      {
        x: node.position.x,
        y: node.position.y,
        width: NODE_CARD.width,
        height: nodeCardHeight(branchesOf.get(node.id)?.length ?? 0),
      },
    ]),
  );
}

/** A step's source-handle offset for `branch` (its row on the left → right card). */
export function specHandleTop(spec: WorkflowSpec, catalog: readonly WorkflowNodeKindInfo[]) {
  const branchesOf = branchesFor(spec, catalog);
  return (id: string, branch: string | null | undefined) => cardHandleTop(branchesOf.get(id) ?? [], branch);
}

/** "Tidy up": every node's new position, laid out left to right on the snap grid. */
export function layoutSpec(
  spec: WorkflowSpec,
  catalog: readonly WorkflowNodeKindInfo[],
): Record<string, LayoutPoint> {
  if (spec.layout?.direction === "TB") {
    // The saved orientation is top to bottom: rows of full-width cards.
    const { positions } = layoutSpecTB(spec, catalog);
    return Object.fromEntries(Object.entries(positions).map(([id, point]) => [id, snap(point)]));
  }
  const branchesOf = branchesFor(spec, catalog);
  const { positions } = layoutWorkflow(spec.nodes, spec.edges, {
    heightOf: (id) => nodeCardHeight(branchesOf.get(id)?.length ?? 0),
    handleTop: (id, branch) => cardHandleTop(branchesOf.get(id) ?? [], branch),
    isTrigger: (id) => {
      const node = spec.nodes.find((entry) => entry.id === id);
      return node ? isTriggerKind(catalog, node.kind) : false;
    },
  });
  return Object.fromEntries(Object.entries(positions).map(([id, point]) => [id, snap(point)]));
}

/**
 * Where a node added by click goes: right of the selected node (or of the
 * right-most one), so it lands next to what the user is working on.
 */
export function nextNodePosition(spec: WorkflowSpec, afterId: string | null): LayoutPoint {
  const anchor =
    spec.nodes.find((node) => node.id === afterId) ??
    [...spec.nodes].sort((a, b) => b.position.x - a.position.x)[0];
  if (!anchor) return { x: 0, y: 0 };
  if (spec.layout?.direction === "TB") {
    // Top to bottom: below it, stepping right past anything already there.
    const y = anchor.position.y + NODE_CARD_TB.headerHeight + NODE_CARD_TB.branchRowHeight + LAYOUT_GAP_TB.y;
    let x = anchor.position.x;
    while (
      spec.nodes.some(
        (node) => Math.abs(node.position.y - y) < NODE_CARD_TB.headerHeight && Math.abs(node.position.x - x) < NODE_CARD_TB.width,
      )
    ) {
      x += NODE_CARD_TB.width + LAYOUT_GAP_TB.x;
    }
    return snap({ x, y });
  }
  const x = anchor.position.x + NODE_CARD.width + LAYOUT_GAP.x;
  let y = anchor.position.y;
  // Step down past anything already standing there.
  while (
    spec.nodes.some(
      (node) => Math.abs(node.position.x - x) < NODE_CARD.width && Math.abs(node.position.y - y) < NODE_CARD.headerHeight + 16,
    )
  ) {
    y += NODE_CARD.headerHeight + LAYOUT_GAP.y;
  }
  return snap({ x, y });
}
