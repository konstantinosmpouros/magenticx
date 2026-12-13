import * as React from "react";

import { DRAG_START_PX } from "@/features/workflows/lib/builder/consts";
import { edgeIdAt, isOnCanvas } from "@/features/workflows/lib/builder/canvasTargets";
import { useLongPress } from "./useLongPress";

/** A step being carried from the picker: its kind and where the pointer is (client px). */
export type StepCarry = { kind: string; x: number; y: number };

/** Where a carried step was let go: on an edge (insert), on the canvas, or neither (dropped nowhere). */
export type StepDrop = { kind: string; x: number; y: number; edgeId: string | null; onCanvas: boolean };

/**
 * Dragging a step from the picker onto the canvas, with a mouse or a finger,
 * on pointer events (not HTML drag and drop, which touch screens lack): a
 * mouse drag starts once the pointer has moved `DRAG_START_PX`; a finger
 * first holds still for the long press (so the list still scrolls), then the
 * step follows it and the page stops scrolling. While it is carried the edge
 * under the pointer is reported (`onHoverEdge`, the canvas highlights it);
 * letting go reports the drop. A click after a drag is swallowed, so the
 * drop does not also add the step by click.
 */
export function useStepDrag({
  onLift,
  onHoverEdge,
  onDrop,
}: {
  /** The step left the picker (the phone's sheet steps aside). */
  onLift?: () => void;
  onHoverEdge: (edgeId: string | null) => void;
  onDrop: (drop: StepDrop) => void;
}) {
  const [carry, setCarry] = React.useState<StepCarry | null>(null);
  const handlers = React.useRef({ onLift, onHoverEdge, onDrop });
  handlers.current = { onLift, onHoverEdge, onDrop };
  const swallowClick = React.useRef(false);
  const stop = React.useRef<(() => void) | null>(null);

  /** Carry `kind` with this pointer until it is let go. */
  const lift = React.useCallback((kind: string, pointerId: number, x: number, y: number) => {
    stop.current?.();
    setCarry({ kind, x, y });
    handlers.current.onLift?.();
    let hovered: string | null = null;
    const at = (event: PointerEvent) => document.elementFromPoint(event.clientX, event.clientY);
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      setCarry({ kind, x: event.clientX, y: event.clientY });
      const edge = edgeIdAt(at(event));
      if (edge !== hovered) {
        hovered = edge;
        handlers.current.onHoverEdge(edge);
      }
    };
    // A finger carrying a step never scrolls the list or the page under it.
    const noScroll = (event: TouchEvent) => event.preventDefault();
    const finish = (event: PointerEvent | null) => {
      cleanup();
      setCarry(null);
      handlers.current.onHoverEdge(null);
      if (!event) return;
      swallowClick.current = true;
      window.setTimeout(() => {
        swallowClick.current = false;
      }, 0);
      const element = at(event);
      handlers.current.onDrop({
        kind,
        x: event.clientX,
        y: event.clientY,
        edgeId: edgeIdAt(element),
        onCanvas: isOnCanvas(element),
      });
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId === pointerId) finish(event);
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) finish(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish(null);
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("touchmove", noScroll);
      window.removeEventListener("keydown", onKey);
      stop.current = null;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("touchmove", noScroll, { passive: false });
    window.addEventListener("keydown", onKey);
    stop.current = () => finish(null);
  }, []);

  React.useEffect(() => () => stop.current?.(), []);

  const pressKind = React.useRef<string | null>(null);
  const longPress = useLongPress({
    onLongPress: ({ x, y, pointerId }) => {
      if (pressKind.current) lift(pressKind.current, pointerId, x, y);
    },
  });

  /** The picker row's pointer-down: a mouse drag or a finger's long press may carry `kind` from here. */
  const onPointerDown = React.useCallback(
    (kind: string, event: React.PointerEvent) => {
      if (event.pointerType === "touch" || event.pointerType === "pen") {
        pressKind.current = kind;
        longPress.start(event.nativeEvent);
        return;
      }
      if (event.button !== 0) return;
      const origin = { x: event.clientX, y: event.clientY };
      const pointerId = event.pointerId;
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        if (Math.hypot(move.clientX - origin.x, move.clientY - origin.y) < DRAG_START_PX) return;
        off();
        lift(kind, pointerId, move.clientX, move.clientY);
      };
      const off = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", off);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", off);
    },
    [lift, longPress],
  );

  /** Whether a click on a row should be ignored (it ended a drag). */
  const clickIsDrop = React.useCallback(() => swallowClick.current, []);

  return { carry, onPointerDown, clickIsDrop };
}
