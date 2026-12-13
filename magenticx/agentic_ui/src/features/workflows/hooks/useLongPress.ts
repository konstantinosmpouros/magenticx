import * as React from "react";

import { LONG_PRESS_MS, LONG_PRESS_TOLERANCE_PX } from "@/features/workflows/lib/builder/consts";

/** Where a long press happened: the client point, the element pressed and the pointer. */
export type LongPressStart = { x: number; y: number; target: Element | null; pointerId: number };

/**
 * A touch long press: `start(event)` from a `pointerdown`; `onLongPress`
 * fires once the pointer has been held `delay` ms without moving more than
 * `tolerance` px (a bigger move is a pan or a scroll: it cancels, as do
 * lifting the finger and `pointercancel`). `cancel()` drops a pending press.
 * The listeners live on `window` for the press only, and go on unmount.
 */
export function useLongPress({
  onLongPress,
  delay = LONG_PRESS_MS,
  tolerance = LONG_PRESS_TOLERANCE_PX,
}: {
  onLongPress: (start: LongPressStart) => void;
  delay?: number;
  tolerance?: number;
}) {
  const handler = React.useRef(onLongPress);
  handler.current = onLongPress;
  const pending = React.useRef<(() => void) | null>(null);

  const cancel = React.useCallback(() => {
    pending.current?.();
    pending.current = null;
  }, []);

  const start = React.useCallback(
    (event: Pick<PointerEvent, "clientX" | "clientY" | "pointerId" | "target">) => {
      cancel();
      const origin = { x: event.clientX, y: event.clientY };
      const pointerId = event.pointerId;
      const target = event.target instanceof Element ? event.target : null;
      const onMove = (move: PointerEvent) => {
        if (move.pointerId !== pointerId) return;
        if (Math.hypot(move.clientX - origin.x, move.clientY - origin.y) > tolerance) cancel();
      };
      const onEnd = (end: PointerEvent) => {
        if (end.pointerId === pointerId) cancel();
      };
      const timer = window.setTimeout(() => {
        cleanup();
        pending.current = null;
        handler.current({ ...origin, target, pointerId });
      }, delay);
      const cleanup = () => {
        window.clearTimeout(timer);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onEnd);
        window.removeEventListener("pointercancel", onEnd);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onEnd);
      window.addEventListener("pointercancel", onEnd);
      pending.current = cleanup;
    },
    [cancel, delay, tolerance],
  );

  React.useEffect(() => cancel, [cancel]);
  return { start, cancel };
}
