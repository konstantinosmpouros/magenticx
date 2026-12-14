import type { WorkflowCanvasMenuTarget } from "@/shared/lib/types";
import { noteIdOf } from "./flow";

/**
 * What is under a point of the builder's canvas, read from the DOM React Flow
 * draws: a step card (`.react-flow__node[data-id]`), a note (its id is
 * `note:<id>`), an edge (its `<g>`'s
 * `data-testid="rf__edge-<id>"`, or the edge's own "+" / delete tools,
 * `[data-edge]`), the selection box, or the empty pane.
 */

/** The canvas's root element (BuilderCanvas sets this test id). */
export const CANVAS_SELECTOR = '[data-testid="workflow-canvas"]';

/** The edge under `element`, if any. */
export function edgeIdAt(element: Element | null): string | null {
  const tools = element?.closest<HTMLElement>("[data-edge]");
  if (tools?.dataset.edge) return tools.dataset.edge;
  const edge = element?.closest<HTMLElement>("[data-testid^='rf__edge-']");
  return edge?.dataset.testid ? edge.dataset.testid.replace("rf__edge-", "") : null;
}

/** Whether `element` is on the builder's canvas. */
export const isOnCanvas = (element: Element | null): boolean => Boolean(element?.closest(CANVAS_SELECTOR));

/**
 * The canvas menu's target for a right-click or long-press on `element`. A
 * step that is part of a selection of two or more opens the selection's menu.
 */
export function canvasTargetAt(
  element: Element | null,
  selection: { nodes: readonly string[]; edges: readonly string[] },
  labelOf: (nodeId: string) => string,
): WorkflowCanvasMenuTarget {
  if (element?.closest(".react-flow__nodesselection-rect") && selection.nodes.length) {
    return { type: "selection", nodeIds: [...selection.nodes], edgeIds: [...selection.edges] };
  }
  const node = element?.closest<HTMLElement>(".react-flow__node");
  const id = node?.dataset.id;
  if (id) {
    const noteId = noteIdOf(id);
    if (noteId) return { type: "note", id: noteId };
    if (selection.nodes.length > 1 && selection.nodes.includes(id)) {
      return { type: "selection", nodeIds: [...selection.nodes], edgeIds: [...selection.edges] };
    }
    return { type: "node", id, label: labelOf(id) };
  }
  const edgeId = edgeIdAt(element);
  if (edgeId) return { type: "edge", id: edgeId };
  return { type: "pane" };
}

/** A press that travels farther than this (px) before its click was a drag, not a click. */
export const CLICK_STILL_PX = 6;

/** What decides whether a click on a step card opens its editor. */
export type StepClick = {
  /**
   * How far (client px) the pointer travelled between going down and the
   * click: the press's own path, not the click's point (a phone's browser
   * may move a tap's click onto a nearby target).
   */
  travel: number;
  /** A touch long press fired during this press (it lifted the step or opened the menu). */
  longPressed: boolean;
  /** Shift / Ctrl / ⌘ held: the click adds to the selection. */
  modifier: boolean;
  /** The element clicked. */
  target: Element | null;
};

/**
 * Whether a click (or a tap) on a step card opens the step's editor: a plain,
 * still click on the card itself. Not after a drag (mouse) or a long-press
 * lift (touch), not with a modifier (multi-select), and not on the card's own
 * controls — its toolbar, its "+" buttons or a handle.
 */
export function clickOpensStep({ travel, longPressed, modifier, target }: StepClick): boolean {
  if (longPressed || modifier || travel > CLICK_STILL_PX) return false;
  return !target?.closest(".react-flow__handle, button, a, input, textarea, [role=menuitem]");
}
