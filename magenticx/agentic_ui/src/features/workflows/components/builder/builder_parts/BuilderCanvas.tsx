import "@xyflow/react/dist/style.css";
import "@/styles/agent-map-flow.css";
import "@/styles/workflow-flow.css";

import * as React from "react";
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  ReactFlow,
  ReactFlowProvider,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type EdgeTypes,
  type FinalConnectionState,
  type NodeChange,
  type NodeTypes,
} from "@xyflow/react";
import { useReducedMotion } from "framer-motion";
import { Plus } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type {
  WorkflowBuilderSelection,
  WorkflowCanvasMenuSection,
  WorkflowLayoutDirection,
  WorkflowNodeKindInfo,
  WorkflowNoteCardData,
  WorkflowSchedule,
  WorkflowSpec,
} from "@/shared/lib/types";
import type { WorkflowFlowEdge, WorkflowFlowNode, WorkflowNoteFlowNode } from "@/features/workflows/lib/graph";
import { NOTE_NODE_TYPE, WORKFLOW_EDGE_TYPE, WORKFLOW_NODE_TYPE } from "@/features/workflows/lib/nodeCard";
import { GRAPH_FIT_VIEW, graphFitView } from "@/features/workflows/lib/consts";
import { BAR_SECONDARY, SNAP_PX, TB_MIN_FIT_ZOOM } from "@/features/workflows/lib/builder/consts";
import { clickOpensStep } from "@/features/workflows/lib/builder/canvasTargets";
import { SNAP_GRID, snap } from "@/features/workflows/lib/builder/draft";
import { noteIdOf, notesToFlow, reuseUnchangedFlow, specToFlow } from "@/features/workflows/lib/builder/flow";
import { canConnect } from "@/features/workflows/lib/builder/graph";
import { useLongPress } from "@/features/workflows/hooks/useLongPress";
import { useTouchKey } from "@/features/workflows/hooks/useTouchKey";
import { WorkflowEdge } from "../../workflow_parts/WorkflowEdge";
import { WorkflowNodeCard } from "../../workflow_parts/WorkflowNodeCard";
import { CanvasContextMenu } from "./CanvasContextMenu";
import { NoteNode } from "./NoteNode";
import { ZoomPill } from "./ZoomPill";
import { Trans, useTranslation } from "react-i18next";

// The builder's canvas (lazy: this module, React Flow and its stylesheets load
// when the builder opens): the draft drawn with the shared node card and edge
// in edit mode, on the agent builder's dotted canvas (plan 50 R2). A click or
// tap on a step opens its editor; drag a step to move it (snapped to 16px) —
// on touch, hold it still for a moment first, then drag (neither opens it);
// drag a handle to another step to connect them (checked as you
// go), or to empty canvas to add a step there, pre-connected; "+" on a
// dangling handle or an edge opens the step picker; right-click (a phone:
// long-press) opens the canvas menu; the zoom pill zooms and fits. Every
// change goes back to the builder as a draft action. Notes (R3) are nodes too,
// drawn behind the steps with ids `note:<id>`: never connected, never part of
// the builder's step selection; their moves go back as `onMoveNotes`.

const NODE_TYPES: NodeTypes = { [WORKFLOW_NODE_TYPE]: WorkflowNodeCard, [NOTE_NODE_TYPE]: NoteNode };
const EDGE_TYPES: EdgeTypes = { [WORKFLOW_EDGE_TYPE]: WorkflowEdge };
const DELETE_KEYS = ["Backspace", "Delete"];
/** A window resize frames again once it has stopped for this long (ms). */
const RESIZE_FIT_DEBOUNCE_MS = 200;
/**
 * Just after it opens the canvas is still settling (the builder's focus mode
 * folding the app sidebar away): a size change in this window (ms) frames the
 * graph again once it stops, as part of the first load.
 */
const FIRST_LOAD_SETTLE_MS = 1000;
/** A canvas size change smaller than this (px) is rounding: the view is left alone. */
const RESIZE_EPSILON_PX = 0.5;
/** A lifted step let go within this far (px) of where it was pressed was not moved: its menu opens. */
const LIFT_STILL_PX = 8;
/** Top → bottom framing: room left and right of the graph, and above it (px). */
const TB_FRAME = { side: 24, top: 28 } as const;


/** What the builder may ask of the canvas's camera (set by the canvas, inside React Flow's provider). */
/** A node on the canvas: a step or a note. */
type CanvasNode = WorkflowFlowNode | WorkflowNoteFlowNode;

/** Split React Flow ids into steps and notes (note ids unprefixed). */
function splitIds(ids: readonly string[]) {
  const steps: string[] = [];
  const notes: string[] = [];
  for (const id of ids) {
    const noteId = noteIdOf(id);
    if (noteId) notes.push(noteId);
    else steps.push(id);
  }
  return { steps, notes };
}

/** Whether two note nodes draw the same (their handlers are stable). */
const sameNote = (a: WorkflowNoteFlowNode, b: WorkflowNoteFlowNode) =>
  a.position.x === b.position.x &&
  a.position.y === b.position.y &&
  a.width === b.width &&
  a.data.text === b.data.text &&
  a.data.collapsed === b.data.collapsed &&
  a.data.readOnly === b.data.readOnly &&
  a.data.editing === b.data.editing;

export type BuilderCanvasApi = {
  screenToFlow: (point: { x: number; y: number }) => { x: number; y: number };
  fit: () => void;
  zoomTo: (zoom: number) => void;
  zoomToNodes: (nodeIds: string[]) => void;
};

export type BuilderCanvasProps = {
  spec: WorkflowSpec;
  catalog: readonly WorkflowNodeKindInfo[];
  issueCounts: ReadonlyMap<string, number>;
  errorNodes: ReadonlySet<string>;
  /** Steps with a pinned output (plan 50 R7): a "Pinned" badge on their card. */
  pinnedNodes?: ReadonlySet<string>;
  selection: WorkflowBuilderSelection;
  onSelectionChange: (selection: WorkflowBuilderSelection) => void;
  /** Steps let go after a move (drag, or a touch lift): their new top-left corners, snapped. */
  onMove: (positions: Record<string, { x: number; y: number }>) => void;
  onConnect: (connection: { source: string; target: string; branch: string | null }) => void;
  /** A connection dropped where it may not go: why. */
  onRefused: (reason: string) => void;
  onRemove: (nodeIds: string[], edgeIds: string[]) => void;
  /** Enter on a focused step, or a click / tap on it: its editor. */
  onActivate: (nodeId: string) => void;
  /** The empty canvas's "Add a step". */
  onOpenPicker: () => void;
  /** "+" past a dangling handle (`branch` null = the plain output). */
  onAddAfter: (nodeId: string, branch: string | null) => void;
  /** "+" on an edge. */
  onInsertOnEdge: (edgeId: string) => void;
  /** A handle dragged from a step to empty canvas: the picker opens there, pre-connected. */
  onHandleDrop: (nodeId: string, branch: string | null, at: { x: number; y: number }) => void;
  /** The edge a step dragged from the picker is over (highlighted). */
  dropEdgeId: string | null;
  /** The canvas menu's rows for what it was last opened on. */
  menuSections: WorkflowCanvasMenuSection[];
  /** A right-click landed on `element`: the menu is for it. */
  onMenuTarget: (element: Element | null, x: number, y: number) => void;
  /** A touch long press that did not lift a step (the pane, an edge) or a lifted step let go unmoved. */
  onLongPressMenu: (element: Element | null, x: number, y: number) => void;
  /** A phone: no right-click menu (a long press opens the sheet); the zoom pill sits right. */
  mobile?: boolean;
  /** Which way the canvas reads; a phone is top → bottom (plan 50 D3). */
  direction?: WorkflowLayoutDirection;
  /** Where each card is drawn instead of its spec position (the phone's layout), and its width. */
  displayPositions?: Record<string, { x: number; y: number }>;
  displayWidths?: Record<string, number>;
  /** Bumped to frame the whole graph again (after Tidy up). */
  fitSignal: number;
  /** Bumped to bring a step into view (`centre`: always centred on it, an issue picked). */
  reveal: { nodeId: string; at: number; centre?: boolean } | null;
  /**
   * How much of the canvas's right edge a panel covers (px: the inspector
   * drawer or the step picker): framing and reveal keep clear of it. The
   * panels are overlays: a change here never moves the graph by itself.
   */
  rightInset?: number;
  /** The saved workflow's live schedule: the schedule trigger's card shows its next run. */
  savedSchedule?: WorkflowSchedule | null;
  /** The builder's handle on the camera. */
  apiRef?: React.MutableRefObject<BuilderCanvasApi | null>;
  /** Notes let go after a move: their new top-left corners (note ids), snapped. */
  onMoveNotes: (positions: Record<string, { x: number; y: number }>) => void;
  onRemoveNotes: (noteIds: string[]) => void;
  onNoteText: (noteId: string, text: string) => void;
  onNoteWidth: (noteId: string, width: number) => void;
  /** The note being edited in place (null: none). */
  editingNoteId?: string | null;
  onEditNote: (noteId: string | null) => void;
  /** Notes folded to their first line (Collapse notes; not saved). */
  notesCollapsed?: boolean;
  /** Where each note is drawn instead of its spec position (the phone's layout). */
  notePositions?: Record<string, { x: number; y: number }>;
};

/** Whether a touch on `element` is one the canvas's long press handles (not a handle or a button). */
const isPlainTouch = (element: Element | null) =>
  !element?.closest(".react-flow__handle, button, a, input, textarea, [role=menuitem]");

function Canvas({
  spec,
  catalog,
  issueCounts,
  errorNodes,
  pinnedNodes,
  selection,
  onSelectionChange,
  onMove,
  onConnect,
  onRefused,
  onRemove,
  onActivate,
  onOpenPicker,
  onAddAfter,
  onInsertOnEdge,
  onHandleDrop,
  dropEdgeId,
  menuSections,
  onMenuTarget,
  onLongPressMenu,
  mobile = false,
  direction = "LR",
  displayPositions,
  displayWidths,
  fitSignal,
  reveal,
  rightInset = 0,
  savedSchedule = null,
  apiRef,
  onMoveNotes,
  onRemoveNotes,
  onNoteText,
  onNoteWidth,
  editingNoteId = null,
  onEditNote,
  notesCollapsed = false,
  notePositions,
}: BuilderCanvasProps) {
  const { t } = useTranslation("workflows");
  // React Flow's own screen-reader strings, in the language on screen.
  const ariaLabels = React.useMemo(
    () => ({
      "node.a11yDescription.default": t("canvas.a11yNode"),
      "node.a11yDescription.keyboardDisabled": t("canvas.a11yNodeLocked"),
      "controls.ariaLabel": t("graph.zoomControls"),
    }),
    [t],
  );
  const reduceMotion = useReducedMotion() ?? false;
  // A phone frames its top → bottom graph by width from the top; a desktop frames
  // either orientation whole (React Flow's fitView).
  const phoneFrame = mobile && direction === "TB";
  const flowApi = useReactFlow();
  const { fitView, screenToFlowPosition, getViewport, setCenter, setViewport } = flowApi;
  const duration = reduceMotion ? 0 : 300;
  const durationRef = React.useRef(duration);
  durationRef.current = duration;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const fitOptions = React.useMemo(() => graphFitView(rightInset), [rightInset]);
  const fitOptionsRef = React.useRef(fitOptions);
  fitOptionsRef.current = fitOptions;
  const rightInsetRef = React.useRef(rightInset);
  rightInsetRef.current = rightInset;
  // True while the view is the builder's own framing: nothing the user panned
  // or zoomed to is lost by framing again on a window resize.
  const autoFit = React.useRef(true);
  const [carriedId, setCarriedId] = React.useState<string | null>(null);
  // The current press: where it went down, how far it has travelled (client
  // px) and whether a touch long press fired in it — a click after a drag or a
  // lift is a move, never "open this step".
  const press = React.useRef<{ x: number; y: number; travel: number } | null>(null);
  const longPressed = React.useRef(false);
  /** Write the canvas's zoom to `--wf-zoom` (no re-render: a style on the container). */
  const setZoomVar = React.useCallback((zoom: number) => {
    containerRef.current?.style.setProperty("--wf-zoom", String(zoom));
  }, []);

  // The builder's handlers change with every draft (they close over it): read
  // through refs, so the cards' actions and React Flow's connection checks
  // stay the same functions and a keystroke changes no card by itself.
  const latest = React.useRef({
    spec,
    catalog,
    onRemove,
    onRefused,
    onAddAfter,
    onInsertOnEdge,
    onHandleDrop,
    onMove,
    onLongPressMenu,
    onMoveNotes,
    onRemoveNotes,
    onNoteText,
    onNoteWidth,
    onEditNote,
  });
  latest.current = {
    spec,
    catalog,
    onRemove,
    onRefused,
    onAddAfter,
    onInsertOnEdge,
    onHandleDrop,
    onMove,
    onLongPressMenu,
    onMoveNotes,
    onRemoveNotes,
    onNoteText,
    onNoteWidth,
    onEditNote,
  };
  const removeNode = React.useCallback((nodeId: string) => latest.current.onRemove([nodeId], []), []);
  const removeEdge = React.useCallback((edgeId: string) => latest.current.onRemove([], [edgeId]), []);
  const addAfter = React.useCallback(
    (nodeId: string, branch: string | null) => latest.current.onAddAfter(nodeId, branch),
    [],
  );
  const insertOnEdge = React.useCallback((edgeId: string) => latest.current.onInsertOnEdge(edgeId), []);
  // React Flow's SelectionListener re-emits its current selection whenever this
  // handler changes identity: stable, it reports only a selection that changed.
  const selectionHandler = React.useRef(onSelectionChange);
  selectionHandler.current = onSelectionChange;
  const emitSelection = React.useCallback(
    ({ nodes: picked, edges: pickedEdges }: { nodes: CanvasNode[]; edges: WorkflowFlowEdge[] }) =>
      selectionHandler.current({
        nodes: picked.filter((node) => node.type !== NOTE_NODE_TYPE).map((node) => node.id),
        edges: pickedEdges.map((edge) => edge.id),
      }),
    [],
  );
  // Notes' handlers: the same functions for the canvas's life (read through `latest`).
  const noteHandlers = React.useMemo<
    Pick<WorkflowNoteCardData, "onText" | "onWidth" | "onDelete" | "onEditingChange">
  >(
    () => ({
      onText: (noteId, text) => latest.current.onNoteText(noteId, text),
      onWidth: (noteId, width) => latest.current.onNoteWidth(noteId, width),
      onDelete: (noteId) => latest.current.onRemoveNotes([noteId]),
      onEditingChange: (noteId) => latest.current.onEditNote(noteId),
    }),
    [],
  );
  const previousNotes = React.useRef<Map<string, WorkflowNoteFlowNode>>(new Map());
  const noteNodes = React.useMemo(() => {
    const next = notesToFlow(spec, {
      positions: notePositions,
      collapsed: notesCollapsed,
      readOnly: mobile,
      editingId: editingNoteId,
      handlers: noteHandlers,
    }).map((node) => {
      const before = previousNotes.current.get(node.id);
      return before && sameNote(before, node) ? before : node;
    });
    previousNotes.current = new Map(next.map((node) => [node.id, node]));
    return next;
  }, [spec, notePositions, notesCollapsed, mobile, editingNoteId, noteHandlers]);
  const previousFlow = React.useRef<{ nodes: WorkflowFlowNode[]; edges: WorkflowFlowEdge[] } | null>(null);
  const flow = React.useMemo(() => {
    const next = reuseUnchangedFlow(
      previousFlow.current,
      specToFlow(spec, {
        catalog,
        issueCounts,
        errorNodes,
        pinnedNodes,
        selection,
        onDeleteNode: removeNode,
        onDeleteEdge: removeEdge,
        savedSchedule,
        direction,
        positions: displayPositions,
        widths: displayWidths,
        onAddAfter: addAfter,
        onInsertOnEdge: insertOnEdge,
        dropEdgeId,
        carriedId,
      }),
    );
    previousFlow.current = next;
    return next;
  }, [
    spec,
    catalog,
    issueCounts,
    errorNodes,
    pinnedNodes,
    selection,
    removeNode,
    removeEdge,
    savedSchedule,
    direction,
    displayPositions,
    displayWidths,
    addAfter,
    insertOnEdge,
    dropEdgeId,
    carriedId,
  ]);

  // React Flow edits its own copy while a drag is under way; the draft is
  // written when a move settles. A new draft replaces the copy, except where a
  // node is mid-drag (its position is the pointer's until it is let go).
  // Notes first: drawn behind the steps.
  const flowNodes = React.useMemo<CanvasNode[]>(() => [...noteNodes, ...flow.nodes], [noteNodes, flow.nodes]);
  const [nodes, setNodes] = React.useState<CanvasNode[]>(flowNodes);
  const [edges, setEdges] = React.useState<WorkflowFlowEdge[]>(flow.edges);
  const nodesRef = React.useRef(nodes);
  nodesRef.current = nodes;
  const adoptedNodes = React.useRef(flowNodes);
  React.useEffect(() => {
    const before = new Map(adoptedNodes.current.map((node) => [node.id, node]));
    adoptedNodes.current = flowNodes;
    setNodes((previous) => {
      const copies = new Map(previous.map((node) => [node.id, node]));
      let changed = previous.length !== flowNodes.length;
      const next = flowNodes.map((node, index): CanvasNode => {
        const copy = copies.get(node.id);
        if (!copy) {
          changed = true;
          return node;
        }
        if (before.get(node.id) === node) {
          if (previous[index] !== copy) changed = true;
          return copy;
        }
        changed = true;
        return {
          ...node,
          ...(copy.measured ? { measured: copy.measured } : {}),
          ...(copy.dragging ? { position: copy.position, dragging: true } : {}),
          // A note's selection is React Flow's own (steps' comes from the builder).
          ...(node.type === NOTE_NODE_TYPE && copy.selected ? { selected: true } : {}),
        } as CanvasNode;
      });
      return changed ? next : previous;
    });
  }, [flowNodes]);
  React.useEffect(() => setEdges(flow.edges), [flow.edges]);

  const onNodesChange = React.useCallback(
    (changes: NodeChange<CanvasNode>[]) => {
      // Removal goes through onDelete → the draft; the copy follows the draft.
      const kept = changes.filter((change) => change.type !== "remove");
      setNodes((current) => applyNodeChanges(kept, current));
      const settled: Record<string, { x: number; y: number }> = {};
      const settledNotes: Record<string, { x: number; y: number }> = {};
      for (const change of kept) {
        if (change.type === "position" && change.position && !change.dragging) {
          const noteId = noteIdOf(change.id);
          if (noteId) settledNotes[noteId] = change.position;
          else settled[change.id] = change.position;
        }
      }
      if (Object.keys(settled).length) onMove(settled);
      if (Object.keys(settledNotes).length) latest.current.onMoveNotes(settledNotes);
    },
    [onMove],
  );
  const onEdgesChange = React.useCallback((changes: EdgeChange<WorkflowFlowEdge>[]) => {
    setEdges((current) => applyEdgeChanges(changes.filter((change) => change.type !== "remove"), current));
  }, []);

  const toConnection = (connection: Connection | Edge) => ({
    source: connection.source,
    target: connection.target,
    branch: connection.sourceHandle ?? null,
  });

  const isValidConnection = React.useCallback(
    (connection: Connection | Edge) =>
      canConnect(latest.current.spec, latest.current.catalog, toConnection(connection)).ok,
    [],
  );

  const onConnectEnd = React.useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || !state.fromNode || !state.fromHandle) return;
      if (!state.toNode) {
        // Let go on empty canvas from a step's output: the picker opens there, pre-connected.
        if (state.fromHandle.type !== "source") return;
        const point = "changedTouches" in event ? event.changedTouches[0] : event;
        if (!point) return;
        const at = screenToFlowPosition({ x: point.clientX, y: point.clientY });
        latest.current.onHandleDrop(state.fromNode.id, state.fromHandle.id ?? null, at);
        return;
      }
      // Dragged from a target handle: the other end is the source.
      const fromTarget = state.fromHandle.type === "target";
      const check = canConnect(latest.current.spec, latest.current.catalog, {
        source: fromTarget ? state.toNode.id : state.fromNode.id,
        target: fromTarget ? state.fromNode.id : state.toNode.id,
        branch: (fromTarget ? state.toHandle?.id : state.fromHandle.id) ?? null,
      });
      if (!check.ok) latest.current.onRefused(check.reason);
    },
    [screenToFlowPosition],
  );

  // ---- framing ----------------------------------------------------------------
  /** The cards' bounds at their drawn positions (flow px). */
  const graphBounds = React.useCallback(() => {
    const list = nodesRef.current;
    if (!list.length) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of list) {
      minX = Math.min(minX, node.position.x);
      minY = Math.min(minY, node.position.y);
      maxX = Math.max(maxX, node.position.x + (node.width ?? 0));
      maxY = Math.max(maxY, node.position.y + (node.height ?? 0));
    }
    return { minX, minY, maxX, maxY };
  }, []);

  // Top → bottom (a phone): fit the graph's width, start at its top; the camera never zooms past 1.
  const fitWidth = React.useCallback(
    (animate: boolean) => {
      const element = containerRef.current;
      const bounds = graphBounds();
      if (!element || !bounds) return;
      const width = element.clientWidth;
      // Fit the width, but never so small the titles stop reading: a wider
      // fan-out overflows both sides (centred on the graph's spine) and pans.
      const zoom = Math.max(
        TB_MIN_FIT_ZOOM,
        Math.min(1, (width - TB_FRAME.side * 2) / Math.max(1, bounds.maxX - bounds.minX)),
      );
      const x = width / 2 - ((bounds.minX + bounds.maxX) / 2) * zoom;
      const y = TB_FRAME.top - bounds.minY * zoom;
      void setViewport({ x, y, zoom }, { duration: animate ? durationRef.current : 0 });
    },
    [graphBounds, setViewport],
  );

  const fitAll = React.useCallback(() => {
    autoFit.current = true;
    if (phoneFrame) fitWidth(true);
    else void fitView({ ...fitOptionsRef.current, duration: durationRef.current });
  }, [phoneFrame, fitView, fitWidth]);
  const fitAllRef = React.useRef(fitAll);
  fitAllRef.current = fitAll;

  // A phone's first framing (React Flow's own `fitView` frames left → right only).
  const framedTB = React.useRef(false);
  React.useEffect(() => {
    if (!phoneFrame || framedTB.current || !nodes.length) return;
    framedTB.current = true;
    const frame = window.requestAnimationFrame(() => fitWidth(false));
    return () => window.cancelAnimationFrame(frame);
  }, [phoneFrame, nodes.length, fitWidth]);

  // Frame again on request (Tidy up): the builder's framing from here on.
  const fitted = React.useRef(fitSignal);
  React.useEffect(() => {
    if (fitSignal === fitted.current) return;
    fitted.current = fitSignal;
    const frame = window.requestAnimationFrame(() => fitAllRef.current());
    return () => window.cancelAnimationFrame(frame);
  }, [fitSignal]);

  // The canvas changed size (the app sidebar toggled, the window resized): the
  // graph stays where it is on screen (the view shifts by however far the
  // canvas's edge moved, in the same frame). Framing again is kept for the
  // first load and a window resize, once either stops, and only while the
  // view is the builder's own.
  const openedAt = React.useRef(0);
  const viewApi = React.useRef({ getViewport, setViewport });
  viewApi.current = { getViewport, setViewport };
  React.useEffect(() => {
    openedAt.current = Date.now();
  }, []);
  React.useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let fitTimer = 0;
    const fitWhenSettled = () => {
      window.clearTimeout(fitTimer);
      fitTimer = window.setTimeout(() => {
        if (autoFit.current) fitAllRef.current();
      }, RESIZE_FIT_DEBOUNCE_MS);
    };
    let last = element.getBoundingClientRect();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        const box = element.getBoundingClientRect();
        if (!box.width || !box.height) return;
        const resized =
          Math.abs(box.width - last.width) >= RESIZE_EPSILON_PX ||
          Math.abs(box.height - last.height) >= RESIZE_EPSILON_PX;
        if (!resized) return;
        const dx = Math.abs(box.left - last.left) >= RESIZE_EPSILON_PX ? box.left - last.left : 0;
        const dy = Math.abs(box.top - last.top) >= RESIZE_EPSILON_PX ? box.top - last.top : 0;
        const wasShown = last.width > 0 && last.height > 0;
        last = box;
        if (wasShown && (dx || dy)) {
          const view = viewApi.current.getViewport();
          void viewApi.current.setViewport({ x: view.x - dx, y: view.y - dy, zoom: view.zoom }, { duration: 0 });
        }
        if (Date.now() - openedAt.current < FIRST_LOAD_SETTLE_MS) fitWhenSettled();
      });
      observer.observe(element);
    }
    window.addEventListener("resize", fitWhenSettled);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fitWhenSettled);
      window.clearTimeout(fitTimer);
    };
  }, []);

  // Bring a step into view when asked: only if it is off screen, or always centred (`centre`).
  const revealNode = React.useCallback(
    (nodeId: string, centre: boolean) => {
      const node = nodesRef.current.find((entry) => entry.id === nodeId);
      const element = containerRef.current;
      if (!node || !element) return;
      const width = node.width ?? 0;
      const height = node.height ?? 0;
      const inset = Math.min(rightInsetRef.current, element.clientWidth / 2);
      const { x, y, zoom } = getViewport();
      const left = node.position.x * zoom + x;
      const top = node.position.y * zoom + y;
      const visibleWidth = Math.max(element.clientWidth - inset, width);
      const inView =
        left >= 0 && top >= 0 && left + width * zoom <= visibleWidth && top + Math.min(height, 64) * zoom <= element.clientHeight;
      if (inView && !centre) return;
      const nextZoom = phoneFrame ? zoom : Math.max(zoom, 0.8);
      autoFit.current = false;
      // Centre it in what the panel leaves of the canvas; a phone moves up and
      // down, and sideways only when the card is off a side (a wide row).
      if (phoneFrame) {
        const offSide = left < 0 || left + width * zoom > element.clientWidth;
        void setViewport(
          {
            x: offSide ? element.clientWidth / 2 - (node.position.x + width / 2) * zoom : x,
            y: element.clientHeight / 2 - (node.position.y + height / 2) * zoom,
            zoom,
          },
          { duration },
        );
        return;
      }
      void setCenter(node.position.x + width / 2 + inset / 2 / nextZoom, node.position.y + height / 2, {
        zoom: nextZoom,
        duration,
      });
    },
    [getViewport, setCenter, setViewport, duration, phoneFrame],
  );
  const revealRef = React.useRef(revealNode);
  revealRef.current = revealNode;
  const revealAt = reveal?.at;
  const revealId = reveal?.nodeId;
  const revealCentre = Boolean(reveal?.centre);
  React.useEffect(() => {
    if (revealId) revealRef.current(revealId, revealCentre);
  }, [revealAt, revealId, revealCentre]);

  // ---- the builder's handle on the camera ----------------------------------------
  React.useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      screenToFlow: (point) => screenToFlowPosition(point),
      fit: () => fitAllRef.current(),
      zoomTo: (zoom) => {
        autoFit.current = false;
        void flowApi.zoomTo(zoom, { duration: durationRef.current });
      },
      zoomToNodes: (nodeIds) => {
        if (!nodeIds.length) return;
        autoFit.current = false;
        void fitView({ ...fitOptionsRef.current, nodes: nodeIds.map((id) => ({ id })), duration: durationRef.current });
      },
    };
    return () => {
      apiRef.current = null;
    };
  }, [apiRef, screenToFlowPosition, flowApi, fitView]);

  // ---- touch: a long press lifts a step (then it follows the finger), or opens the menu ----
  /** Carry `nodeId` with this finger until it lets go. */
  const lift = React.useCallback(
    (nodeId: string, start: { x: number; y: number; pointerId: number; target: Element | null }) => {
      const node = nodesRef.current.find((entry) => entry.id === nodeId);
      if (!node) return;
      const origin = screenToFlowPosition({ x: start.x, y: start.y });
      const offset = { x: origin.x - node.position.x, y: origin.y - node.position.y };
      setCarriedId(nodeId);
      navigator.vibrate?.(12);
      let last = { x: start.x, y: start.y };
      const place = (clientX: number, clientY: number) => {
        const point = screenToFlowPosition({ x: clientX, y: clientY });
        return { x: point.x - offset.x, y: point.y - offset.y };
      };
      const onMove = (event: PointerEvent) => {
        if (event.pointerId !== start.pointerId) return;
        last = { x: event.clientX, y: event.clientY };
        const position = place(event.clientX, event.clientY);
        setNodes((current) => current.map((entry) => (entry.id === nodeId ? { ...entry, position } : entry)));
      };
      // A finger carrying a step never pans the page under it.
      const noScroll = (event: TouchEvent) => event.preventDefault();
      const finish = (event: PointerEvent) => {
        if (event.pointerId !== start.pointerId) return;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        window.removeEventListener("touchmove", noScroll);
        setCarriedId(null);
        if (event.type === "pointercancel") {
          setNodes(adoptedNodes.current);
          return;
        }
        if (Math.hypot(last.x - start.x, last.y - start.y) < LIFT_STILL_PX) {
          // Held and let go where it was: the step's menu.
          latest.current.onLongPressMenu(start.target, start.x, start.y);
          return;
        }
        const noteId = noteIdOf(nodeId);
        const at = snap(place(last.x, last.y));
        if (noteId) latest.current.onMoveNotes({ [noteId]: at });
        else latest.current.onMove({ [nodeId]: at });
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      window.addEventListener("touchmove", noScroll, { passive: false });
    },
    [screenToFlowPosition],
  );
  // d3-zoom binds touch only at mount: a desktop → phone switch remounts the canvas (hooks/useTouchKey).
  const touchKey = useTouchKey();
  const longPress = useLongPress({
    onLongPress: (start) => {
      longPressed.current = true;
      const nodeId = start.target?.closest<HTMLElement>(".react-flow__node")?.dataset.id;
      if (nodeId) lift(nodeId, start);
      else latest.current.onLongPressMenu(start.target, start.x, start.y);
    },
  });
  // A touch on a step never starts React Flow's own drag (or a pan): the long press decides.
  React.useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const block = (event: TouchEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".react-flow__node") && isPlainTouch(target)) event.stopPropagation();
    };
    element.addEventListener("touchstart", block, { capture: true });
    return () => element.removeEventListener("touchstart", block, { capture: true });
  }, []);

  return (
    <CanvasContextMenu sections={menuSections} onTarget={onMenuTarget} disabled={mobile}>
      <div
        ref={containerRef}
        className="relative h-full w-full"
        data-testid="workflow-canvas"
        data-direction={direction}
        onPointerDownCapture={(event) => {
          press.current = { x: event.clientX, y: event.clientY, travel: 0 };
          longPressed.current = false;
        }}
        onPointerMoveCapture={(event) => {
          const current = press.current;
          if (!current) return;
          current.travel = Math.max(current.travel, Math.hypot(event.clientX - current.x, event.clientY - current.y));
        }}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse") return;
          const target = event.target instanceof Element ? event.target : null;
          if (!isPlainTouch(target)) return;
          longPress.start(event.nativeEvent);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          const target = event.target as HTMLElement;
          if (!target.classList?.contains("react-flow__node")) return;
          const id = target.getAttribute("data-id");
          if (!id) return;
          event.preventDefault();
          const noteId = noteIdOf(id);
          if (noteId) {
            if (!mobile) onEditNote(noteId);
            return;
          }
          onSelectionChange({ nodes: [id], edges: [] });
          onActivate(id);
        }}
      >
        <ReactFlow<CanvasNode, WorkflowFlowEdge>
          key={touchKey}
          className="agent-map-flow workflow-flow workflow-builder-flow"
          aria-label={t("canvas.label")}
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onSelectionChange={emitSelection}
          // A click or tap opens the step's editor — not after a drag or a
          // long-press lift, not on the card's own buttons or handles, not with
          // a multi-select modifier (a note edits itself on a double-click).
          onNodeClick={(event, node) => {
            if (noteIdOf(node.id)) return;
            const open = clickOpensStep({
              travel: press.current?.travel ?? 0,
              longPressed: longPressed.current,
              modifier: event.shiftKey || event.ctrlKey || event.metaKey,
              target: event.target instanceof Element ? event.target : null,
            });
            if (!open) return;
            onSelectionChange({ nodes: [node.id], edges: [] });
            onActivate(node.id);
          }}
          onConnect={(connection) => onConnect(toConnection(connection))}
          onConnectEnd={onConnectEnd}
          isValidConnection={isValidConnection}
          onDelete={({ nodes: gone, edges: goneEdges }) => {
            const ids = splitIds(gone.map((node) => node.id));
            if (ids.steps.length || goneEdges.length) onRemove(ids.steps, goneEdges.map((edge) => edge.id));
            if (ids.notes.length) onRemoveNotes(ids.notes);
          }}
          connectionLineType={ConnectionLineType.Bezier}
          connectionRadius={28}
          deleteKeyCode={DELETE_KEYS}
          // Dragging a step moves it and nothing else: only a click picks it.
          selectNodesOnDrag={false}
          snapToGrid
          snapGrid={SNAP_GRID}
          fitView={!phoneFrame}
          fitViewOptions={GRAPH_FIT_VIEW}
          onMoveStart={(event) => {
            // A pan or zoom by the user (programmatic moves carry no event).
            if (event) autoFit.current = false;
          }}
          // The zoom as a CSS variable: the cards' and edges' buttons scale
          // back by it, so they keep the header's size on screen when zoomed out.
          onInit={(instance) => setZoomVar(instance.getViewport().zoom)}
          onMove={(_, viewport) => setZoomVar(viewport.zoom)}
          minZoom={0.2}
          maxZoom={1.75}
          zoomOnDoubleClick={false}
          panOnScroll={phoneFrame}
          elevateEdgesOnSelect
          ariaLabelConfig={ariaLabels}
          // MIT licensed; the attribution stays (React Flow asks that only Pro
          // subscribers remove it), restyled to sit quietly in a corner.
          proOptions={{ hideAttribution: false }}
        >
          <Background variant={BackgroundVariant.Dots} gap={SNAP_PX} size={1.2} className="agent-map-flow-background" />
          <ZoomPill
            onFit={fitAll}
            onUserZoom={() => {
              autoFit.current = false;
            }}
            duration={reduceMotion ? 0 : 200}
            className={mobile ? "bottom-[4.75rem] right-3" : "bottom-4 left-4"}
          />
        </ReactFlow>
        {spec.nodes.length === 0 ? (
          // An empty canvas says where a workflow begins; it lies over the
          // canvas without taking its clicks or drops.
          <div
            className="pointer-events-none absolute inset-0 z-[5] flex items-center justify-center p-6"
            style={{ paddingRight: Math.round(rightInset) + 24 }}
            data-testid="workflow-canvas-empty"
          >
            <div
              data-tour="workflow-trigger"
              className="pointer-events-auto max-w-[19rem] rounded-2xl border border-dashed border-border/80 bg-card/80 px-5 py-4 text-center shadow-sm backdrop-blur"
            >
              <p className="text-sm font-semibold text-foreground">{t("canvas.emptyTitle")}</p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <Trans
                  t={t}
                  i18nKey="canvas.emptyBody"
                  components={{ b: <span className="font-medium text-foreground" /> }}
                />
              </p>
              <button type="button" onClick={onOpenPicker} className={cn(BAR_SECONDARY, "mt-3 bg-card")}>
                <Plus className="h-3.5 w-3.5" aria-hidden />
                {t("ws.addStepTip")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </CanvasContextMenu>
  );
}

/** The builder's canvas; default export for React.lazy. */
export default function BuilderCanvas(props: BuilderCanvasProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
