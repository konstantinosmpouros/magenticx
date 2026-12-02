/**
 * The page pointer, for scenes that wait for it (Boo! pops up when the
 * pointer comes near). One passive listener for the whole page, installed on
 * first use and never per frame, so a hold can test "is the pointer here?"
 * cheaply each frame.
 */
import type { PetPoint } from "@/shared/lib/types/petMotion";

const state = { x: -1e5, y: -1e5, t: 0, installed: false };

/** Starts tracking the pointer (once per page). */
export function trackPointer() {
  if (state.installed || typeof window === "undefined") return;
  state.installed = true;
  window.addEventListener(
    "pointermove",
    (e) => {
      state.x = e.clientX;
      state.y = e.clientY;
      state.t = performance.now();
    },
    { passive: true },
  );
}

/** The last pointer position (page px) and when it moved. */
export function pointerNow(): PetPoint & { t: number } {
  return { x: state.x, y: state.y, t: state.t };
}

/** Whether the pointer is within `radius` px of a page point. */
export function pointerWithin(point: PetPoint, radius: number) {
  return Math.hypot(state.x - point.x, state.y - point.y) < radius;
}
