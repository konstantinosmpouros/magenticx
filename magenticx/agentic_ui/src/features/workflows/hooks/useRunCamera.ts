import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  ZERO_VELOCITY,
  followTarget,
  stepCamera,
  type CameraBox,
  type CameraFrame,
  type CameraViewport,
  type RunCameraFocus,
} from "@/features/workflows/lib/runCamera";

/** The part of React Flow's instance the camera drives (injected, so tests need no canvas). */
export type RunCameraFlow = {
  getViewport: () => CameraViewport;
  setViewport: (viewport: CameraViewport, options?: { duration?: number }) => unknown;
};

export type { RunCameraFocus };

/**
 * The run view's live camera (plan 50 §3.7, R8). Follows `focus` with one
 * critically damped move at a time (`lib/runCamera`): a new step in mid-move
 * bends the same motion (velocity kept), so it never restarts, snaps back or
 * overshoots; a step already well in view does not move it (the dead zone);
 * top → bottom (the phone) moves vertically only. Reduced motion jumps.
 *
 * `stop()` is a user's own pan or zoom: the move ends there and the run's
 * progress is no longer followed (`following` false) until `resume()` —
 * the view's "Follow" — which moves to the current step at once (no dead
 * zone). A step the user picks is still shown. A new `resetKey` (another
 * run) follows again.
 *
 * Moves start once `ready` (React Flow initialised and framed). The effect
 * runs when the focus, the frame or the layout change — never on a status
 * change alone, so a pan away from a picked step stays.
 */
export function useRunCamera({
  flow,
  ready,
  focus,
  boxes,
  frame,
  direction,
  reduce,
  resetKey,
}: {
  flow: RunCameraFlow;
  ready: boolean;
  focus: RunCameraFocus;
  /** Each card's box by node id, in flow coordinates. */
  boxes: Record<string, CameraBox>;
  frame: CameraFrame;
  direction: "LR" | "TB";
  reduce: boolean;
  resetKey?: string | null;
}) {
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  followingRef.current = following;
  const raf = useRef(0);
  const velocity = useRef<CameraViewport>({ ...ZERO_VELOCITY });
  const goal = useRef<CameraViewport | null>(null);
  const forced = useRef(false);
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const boxesRef = useRef(boxes);
  boxesRef.current = boxes;

  const cancel = useCallback(() => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = 0;
    goal.current = null;
    velocity.current = { ...ZERO_VELOCITY };
  }, []);

  const moveTo = useCallback(
    (to: CameraViewport, animate: boolean) => {
      if (!animate) {
        cancel();
        void flowRef.current.setViewport(to, { duration: 0 });
        return;
      }
      goal.current = to;
      if (raf.current) return; // Already moving: the running loop picks up the new goal.
      let last = performance.now();
      const frameStep = (now: number) => {
        const target = goal.current;
        if (!target) return;
        const dt = (now - last) / 1000;
        last = now;
        const next = stepCamera(flowRef.current.getViewport(), target, velocity.current, dt);
        velocity.current = next.velocity;
        void flowRef.current.setViewport(next.viewport, { duration: 0 });
        if (next.done) {
          raf.current = 0;
          goal.current = null;
          return;
        }
        raf.current = requestAnimationFrame(frameStep);
      };
      raf.current = requestAnimationFrame(frameStep);
    },
    [cancel],
  );

  useEffect(() => cancel, [cancel]);

  // Another run: follow its progress again.
  useEffect(() => {
    setFollowing(true);
  }, [resetKey]);

  // Positions only (statuses do not move cards): the effect below re-runs on a layout change.
  const layoutKey = useMemo(
    () =>
      Object.entries(boxes)
        .map(([id, b]) => `${id}:${Math.round(b.x)},${Math.round(b.y)},${Math.round(b.width)},${Math.round(b.height)}`)
        .join("|"),
    [boxes],
  );

  const focusId = focus?.nodeId ?? null;
  const focusAuto = focus?.auto ?? false;
  const bottomInset = frame.bottomInset ?? 0;
  useEffect(() => {
    if (!ready || !focusId) return;
    if (focusAuto && !followingRef.current) return;
    const box = boxesRef.current[focusId];
    if (!box) return;
    const to = followTarget({
      box,
      boxes: Object.values(boxesRef.current),
      view: goal.current ?? flowRef.current.getViewport(),
      frame: { width: frame.width, height: frame.height, bottomInset },
      direction,
      forced: forced.current,
    });
    forced.current = false;
    if (to) moveTo(to, !reduce);
  }, [ready, focusId, focusAuto, frame.width, frame.height, bottomInset, direction, layoutKey, following, reduce, moveTo]);

  /** A user's own pan or zoom: stop here, stop following the run. */
  const stop = useCallback(() => {
    cancel();
    setFollowing(false);
  }, [cancel]);

  /** "Follow": back to the run's current step at once, then keep following. */
  const resume = useCallback(() => {
    forced.current = true;
    setFollowing(true);
  }, []);

  return { following, stop, resume, cancel, moveTo };
}
