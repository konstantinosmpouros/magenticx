import "@xyflow/react/dist/style.css";
import "@/styles/agent-map-flow.css";
import "@/styles/workflow-flow.css";

import * as React from "react";
import {
  Background,
  BackgroundVariant,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
} from "@xyflow/react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { LocateFixed } from "lucide-react";

import type {
  WorkflowBuilderSelection,
  WorkflowGraphMenu,
  WorkflowNodeKindInfo,
  WorkflowRunView,
  WorkflowSchedule,
  WorkflowSpec,
} from "@/shared/lib/types";
import { graphFitView } from "@/features/workflows/lib/consts";
import {
  buildWorkflowFlow,
  type WorkflowFlowEdge,
  type WorkflowFlowNode,
} from "@/features/workflows/lib/graph";
import { WORKFLOW_EDGE_TYPE, WORKFLOW_NODE_TYPE } from "@/features/workflows/lib/nodeCard";
import { frameLR, topFrameTB, type CameraBox } from "@/features/workflows/lib/runCamera";
import { useRunCamera, type RunCameraFocus } from "@/features/workflows/hooks/useRunCamera";
import { useCanvasMenu } from "@/features/workflows/hooks/useCanvasMenu";
import { useLongPress } from "@/features/workflows/hooks/useLongPress";
import { useTouchKey } from "@/features/workflows/hooks/useTouchKey";
import { canvasMenuSections, canvasMenuTitle } from "@/features/workflows/lib/builder/canvasMenu";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { WorkflowEdge } from "../workflow_parts/WorkflowEdge";
import { WorkflowNodeCard } from "../workflow_parts/WorkflowNodeCard";
import { ZoomPill } from "../builder/builder_parts/ZoomPill";
import { CanvasContextMenu } from "../builder/builder_parts/CanvasContextMenu";
import { CanvasMenuSheet } from "../builder/builder_parts/CanvasMenuSheet";
import { useTranslation } from "react-i18next";

// The workflow view's graph: the spec drawn read-only with React Flow (lazy:
// this module, the library and its stylesheets load the first time a workflow
// opens) on the agent builder's canvas (dot grid, controls, attribution —
// agent-map-flow.css), with the shared node card and edge the builder uses
// (workflow_parts/, styled by workflow-flow.css). Left to right: the spec's own
// positions when they read cleanly, else lib/layout's auto-layout; loops close
// with an arc under the cards. The run's overlay comes from lib/graph. Pan and
// zoom only; a click (or Enter on a focused node) selects that node's latest
// execution. It fits itself on open and again when the node count changes,
// never on a status change — the user's pan stays.
//
// The run view's live camera (plan 50 R8, hooks/useRunCamera): with a `focus`
// the camera follows the running step with one critically damped move, stays
// put while that step is already well in view, and stops following when the
// user pans or zooms; a "Follow" pill (while the run is live) resumes it. On a
// phone (`direction` TB) the graph reads top → bottom, fitted to the width,
// and the camera moves vertically only, clear of the run sheet
// (`bottomInset`). Zoom is the builder's pill (+ / − / fit).
//
// With `menu` (the run view) a right-click opens the builder's canvas menu,
// read only (lib/builder/canvasMenu, `mode: "view"`); on a phone a long press
// opens it as the same sheet. The React Flow canvas is keyed on the device's
// touch input (hooks/useTouchKey): d3-zoom binds its touch listeners only at
// mount, so a desktop → phone switch (DevTools' device toolbar) remounts it
// or a touch pan would do nothing.

const NODE_TYPES: NodeTypes = { [WORKFLOW_NODE_TYPE]: WorkflowNodeCard };
const EDGE_TYPES: EdgeTypes = { [WORKFLOW_EDGE_TYPE]: WorkflowEdge };

/** The run view picks nothing: the menu's target is a step or the canvas. */
const NO_SELECTION: WorkflowBuilderSelection = { nodes: [], edges: [] };


export type WorkflowGraphProps = {
  spec: WorkflowSpec;
  view: WorkflowRunView | null;
  catalog: WorkflowNodeKindInfo[];
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string) => void;
  /** The workflow's live schedule: the schedule trigger's card shows its next run. */
  schedule?: WorkflowSchedule | null;
  /**
   * How much of the canvas's right edge something covers (px) — the builder's
   * History drawer while a version is previewed — so the graph frames clear of it.
   */
  rightInset?: number;
  /** Which way the graph reads (the phone: top → bottom). */
  direction?: "LR" | "TB";
  /** What the live camera shows (null / absent: no camera, the user's pan only). */
  focus?: RunCameraFocus;
  /** The run is live: a "Follow" pill comes up once the user's pan stopped the camera. */
  live?: boolean;
  /** How much of the canvas's bottom a sheet covers (px): the camera frames above it. */
  bottomInset?: number;
  /** Another run (its id): the camera follows again. */
  runKey?: string | null;
  /** "Follow" was pressed (the view also follows the newest step in its panel again). */
  onFollow?: () => void;
  /** The run view's read-only canvas menu (absent: no menu, the browser's own). */
  menu?: WorkflowGraphMenu;
};

/** The bottom inset the left → right framing keeps (top → bottom frames from its top; the camera minds the sheet). */
/** The fit options' padding ("56px" each side) in px. */
const fitPaddingPx = (padding: Record<"top" | "right" | "bottom" | "left", string>) => ({
  top: parseFloat(padding.top),
  right: parseFloat(padding.right),
  bottom: parseFloat(padding.bottom),
  left: parseFloat(padding.left),
});

const fitBottomInset = (direction: "LR" | "TB", bottomInset: number) => (direction === "TB" ? 0 : bottomInset);

function GraphCanvas({
  spec,
  view,
  catalog,
  selectedNodeId,
  onSelectNode,
  schedule = null,
  rightInset = 0,
  direction = "LR",
  focus = null,
  live = false,
  bottomInset = 0,
  runKey = null,
  onFollow,
  menu,
}: WorkflowGraphProps) {
  const { t } = useTranslation("workflows");
  // React Flow's own screen-reader strings, in the language on screen.
  const ariaLabels = React.useMemo(
    () => ({
      "node.a11yDescription.default": t("graph.a11yNode"),
      "node.a11yDescription.keyboardDisabled": t("graph.a11yNode"),
      "controls.ariaLabel": t("graph.zoomControls"),
    }),
    [t],
  );
  const reduceMotion = useReducedMotion() ?? false;
  const flow = useReactFlow();
  const { fitView, setViewport } = flow;
  // Framed clear of the zoom pill and, in the stacked layout, of the run sheet's peek.
  const fitOptions = React.useMemo(
    () => graphFitView(rightInset, 0, fitBottomInset(direction, bottomInset)),
    [rightInset, direction, bottomInset],
  );
  const tb = direction === "TB";
  const { nodes, edges } = React.useMemo(
    () =>
      buildWorkflowFlow({
        spec,
        view,
        catalog,
        selectedNodeId,
        animate: !reduceMotion,
        schedule,
        direction,
      }),
    [spec, view, catalog, selectedNodeId, reduceMotion, schedule, direction],
  );
  const duration = reduceMotion ? 0 : 300;

  // The canvas's size, for the camera's framing.
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState({ width: 0, height: 0 });
  React.useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const boxes = React.useMemo<Record<string, CameraBox>>(
    () =>
      Object.fromEntries(
        nodes.map((node) => [
          node.id,
          { x: node.position.x, y: node.position.y, width: node.width ?? 0, height: node.height ?? 0 },
        ]),
      ),
    [nodes],
  );
  const boxesRef = React.useRef(boxes);
  boxesRef.current = boxes;

  /** The whole graph in view: fitted (left → right), or fitted to the width from its top (top → bottom). */
  const frameAll = React.useCallback(
    (animate: boolean) => {
      const element = wrapRef.current;
      if (tb && element) {
        void setViewport(
          topFrameTB(Object.values(boxesRef.current), {
            width: element.clientWidth,
            height: element.clientHeight,
          }),
          { duration: animate ? duration : 0 },
        );
        return;
      }
      // Fitted, or — too long even at the smallest fit zoom — from its start.
      const start = element
        ? frameLR(
            Object.values(boxesRef.current),
            { width: element.clientWidth, height: element.clientHeight },
            fitPaddingPx(fitOptions.padding),
            fitOptions.minZoom,
          )
        : null;
      if (start) {
        void setViewport(start, { duration: animate ? duration : 0 });
        return;
      }
      void fitView({ ...fitOptions, duration: animate ? duration : 0 });
    },
    [tb, setViewport, fitView, fitOptions, duration],
  );

  const [ready, setReady] = React.useState(false);
  const camera = useRunCamera({
    flow,
    ready,
    focus,
    boxes,
    frame: { width: size.width, height: size.height, bottomInset },
    direction,
    reduce: reduceMotion,
    resetKey: runKey,
  });

  // Re-frame when nodes come or go (another version) or the direction flips, never on a status change.
  const count = nodes.length;
  const fittedCount = React.useRef(`${count}:${direction}`);
  React.useEffect(() => {
    const key = `${count}:${direction}`;
    if (key === fittedCount.current) return;
    fittedCount.current = key;
    const frame = window.requestAnimationFrame(() => frameAll(true));
    return () => window.cancelAnimationFrame(frame);
  }, [count, direction, frameAll]);

  // The canvas changed size (the layout stacked or unstacked, a panel came or
  // went, the window resized): framed again so no card is cut at an edge —
  // unless the camera is following a step (it re-aims by itself).
  const cameraAims = Boolean(focus) && camera.following;
  const framedSize = React.useRef<{ width: number; height: number } | null>(null);
  React.useEffect(() => {
    if (!ready || !size.width || !size.height) return;
    const last = framedSize.current;
    framedSize.current = size;
    if (!last || (last.width === size.width && last.height === size.height) || cameraAims) return;
    const timer = window.setTimeout(() => frameAll(false), 120);
    return () => window.clearTimeout(timer);
  }, [ready, size, cameraAims, frameAll]);

  const showFollow = Boolean(focus) && live && !camera.following;
  const touchKey = useTouchKey();

  // The read-only canvas menu (right-click; a long press on a phone).
  const labelOf = React.useCallback(
    (nodeId: string) => spec.nodes.find((node) => node.id === nodeId)?.label || nodeId,
    [spec],
  );
  const canvasMenu = useCanvasMenu({ selection: NO_SELECTION, labelOf, mobile: menu?.mobile ?? false });
  const longPressed = React.useRef(false);
  const longPress = useLongPress({
    onLongPress: (start) => {
      longPressed.current = true;
      canvasMenu.press(start.target, start.x, start.y);
    },
  });
  const menuSections = menu
    ? canvasMenuSections({
        mode: "view",
        target: canvasMenu.menu.target,
        isEmpty: nodes.length === 0,
        direction,
        mobile: menu.mobile,
        hasRun: menu.hasRun,
        canEdit: menu.canEdit,
        canRun: menu.canRun,
        notLive: menu.notLive,
        stepStateOf: menu.stepStateOf,
        actions: {
          fit: () => {
            camera.stop();
            frameAll(true);
          },
          zoomIn: () => {
            camera.stop();
            void flow.zoomIn({ duration });
          },
          zoomOut: () => {
            camera.stop();
            void flow.zoomOut({ duration });
          },
          zoom100: () => {
            camera.stop();
            void flow.zoomTo(1, { duration });
          },
          setDirection: menu.onDirection,
          openEditor: menu.onOpenEditor,
          copyRunId: menu.onCopyRunId,
          runAgain: menu.onRunAgain,
          openStep: menu.onOpenStep,
          copyOutput: menu.onCopyOutput,
        },
      })
    : [];

  const nodeIdFromEvent = (event: React.SyntheticEvent): string | null => {
    const target = event.target as HTMLElement;
    if (!target.classList?.contains("react-flow__node")) return null;
    return target.getAttribute("data-id");
  };

  const canvas = (
    <div
      ref={wrapRef}
      className="relative h-full w-full"
      onPointerDown={(event) => {
        longPressed.current = false;
        if (!menu || event.pointerType === "mouse") return;
        longPress.start(event.nativeEvent);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const id = nodeIdFromEvent(event);
        if (!id) return;
        event.preventDefault();
        onSelectNode(id);
      }}
    >
      <ReactFlow<WorkflowFlowNode, WorkflowFlowEdge>
        key={touchKey}
        className="agent-map-flow workflow-flow"
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeClick={(_, node) => {
          // A long press opened the menu: its lift is not a tap.
          if (longPressed.current) return;
          onSelectNode(node.id);
        }}
        fitView={false}
        fitViewOptions={fitOptions}
        onInit={() => {
          // The first frame (the camera, once ready, may move on to a step).
          frameAll(false);
          setReady(true);
        }}
        onMove={(event) => {
          // A pan, wheel or pinch by the user (the camera's own moves carry no
          // event; a click on a card starts a gesture but never moves).
          if (event) camera.stop();
        }}
        panOnScroll={tb}
        minZoom={0.2}
        maxZoom={1.75}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        edgesFocusable={false}
        zoomOnDoubleClick={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        ariaLabelConfig={ariaLabels}
        // MIT licensed; the attribution stays (React Flow asks that only Pro
        // subscribers remove it), restyled to sit quietly in a corner.
        proOptions={{ hideAttribution: false }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={18}
          size={1.2}
          className="agent-map-flow-background"
        />
      </ReactFlow>
      <ZoomPill
        duration={duration}
        onUserZoom={camera.stop}
        onFit={() => {
          camera.stop();
          frameAll(true);
        }}
        className={tb ? "right-3" : "bottom-4 left-4"}
        style={tb || bottomInset ? { bottom: bottomInset + 12 } : undefined}
      />
      <AnimatePresence>
        {showFollow ? (
          <motion.button
            key="follow"
            type="button"
            onClick={() => {
              camera.resume();
              onFollow?.();
            }}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="absolute right-3 top-3 z-20 inline-flex h-8 items-center gap-1.5 rounded-full border border-border/70 bg-card/95 px-3 text-[12.5px] font-medium text-foreground shadow-[0_8px_24px_-16px_hsl(var(--foreground)/0.5)] backdrop-blur transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-y-1.5 [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:content-['']"
            data-testid="workflow-camera-follow"
          >
            <LocateFixed className="h-3.5 w-3.5 text-primary" aria-hidden />
            {t("graph.follow")}
          </motion.button>
        ) : null}
      </AnimatePresence>
    </div>
  );
  if (!menu) return canvas;
  return (
    <>
      <CanvasContextMenu sections={menuSections} onTarget={canvasMenu.aim} disabled={menu.mobile}>
        {canvas}
      </CanvasContextMenu>
      <CanvasMenuSheet
        open={canvasMenu.sheetOpen}
        title={canvasMenuTitle(canvasMenu.menu.target)}
        sections={menuSections}
        onClose={canvasMenu.closeSheet}
      />
    </>
  );
}

/** The graph; default export for React.lazy. */
export default function WorkflowGraph(props: WorkflowGraphProps) {
  return (
    <ReactFlowProvider>
      <TooltipProvider delayDuration={200}>
        <GraphCanvas {...props} />
      </TooltipProvider>
    </ReactFlowProvider>
  );
}
