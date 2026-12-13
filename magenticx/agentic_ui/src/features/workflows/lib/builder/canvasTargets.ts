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
