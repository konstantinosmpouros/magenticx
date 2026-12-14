/**
 * The run view's live camera, as pure maths (plan 50 §3.7, R8): where the
 * camera should go to show the running step, whether it needs to move at all
 * (the dead zone), and one frame of the move itself.
 *
 * The move is Unity's SmoothDamp: critically damped, so it never overshoots,
 * and it keeps its velocity when the goal changes mid-move, so a new step
 * bends the same motion instead of restarting it from rest (React Flow's own
 * d3 transition restarts and "flies", which reads as a tremble). The hook in
 * `hooks/useRunCamera.ts` runs it on animation frames.
 */

export type CameraViewport = { x: number; y: number; zoom: number };

/**
 * What the camera shows: a step id, and whether it is the run's own progress
 * (`auto`: the step that started last, which a user's pan stops following) or
 * a step the user picked (always shown, once).
 */
export type RunCameraFocus = { nodeId: string; auto: boolean } | null;

/** A card on the canvas, in flow coordinates (top-left corner + size). */
export type CameraBox = { x: number; y: number; width: number; height: number };

/** The canvas on screen (px) and how much of its bottom a sheet covers (the phone's run sheet). */
export type CameraFrame = { width: number; height: number; bottomInset?: number };

export const RUN_CAMERA = {
  /** Smoothing time (s): a critically damped move settles in about 3.5× this (~0.55 s). */
  smoothTime: 0.16,
  /** Longest frame step integrated: a busy frame slows the move instead of jumping it. */
  maxDt: 1 / 60,
  /** Left → right: a card closer than this (px) to an edge is not "well in view". */
  margin: 72,
  /** Top → bottom (phone): the same, vertically. */
  marginTB: 56,
  /** Left → right: the zoom the camera keeps while following (the user's, clamped to this range). */
  followZoom: { min: 0.7, max: 1 },
  /** Top → bottom: the graph's top sits this far below the canvas's top on the first frame. */
  topTB: 64,
  /** Close enough to the goal to land on it (px / zoom). */
  settle: { position: 0.25, zoom: 0.0005 },
} as const;

/**
 * One frame of a critically damped follow of `target` (Unity's SmoothDamp).
 * Returns the new value and velocity. Never passes the target: a frame that
 * would cross it lands on it with zero velocity instead.
 */
export function smoothDamp(
  current: number,
  target: number,
  velocity: number,
  dt: number,
  smoothTime: number = RUN_CAMERA.smoothTime,
): [number, number] {
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  let nextVelocity = (velocity - omega * temp) * decay;
  let next = target + (change + temp) * decay;
  // Overshoot guard: moving up and now above the target (or down and below) → land on it.
  if (target - current > 0 === next > target) {
    next = target;
    nextVelocity = 0;
  }
  return [next, nextVelocity];
}

export const ZERO_VELOCITY: CameraViewport = { x: 0, y: 0, zoom: 0 };

/** One frame of the camera's move towards `goal`; `done` once it has landed (then it sits exactly on `goal`). */
export function stepCamera(
  current: CameraViewport,
  goal: CameraViewport,
  velocity: CameraViewport,
  dtSeconds: number,
): { viewport: CameraViewport; velocity: CameraViewport; done: boolean } {
  const dt = Math.min(RUN_CAMERA.maxDt, Math.max(0, dtSeconds));
  const [x, vx] = smoothDamp(current.x, goal.x, velocity.x, dt);
  const [y, vy] = smoothDamp(current.y, goal.y, velocity.y, dt);
  const [zoom, vz] = smoothDamp(current.zoom, goal.zoom, velocity.zoom, dt);
  const done =
    Math.abs(goal.x - x) < RUN_CAMERA.settle.position &&
    Math.abs(goal.y - y) < RUN_CAMERA.settle.position &&
    Math.abs(goal.zoom - zoom) < RUN_CAMERA.settle.zoom;
  if (done) return { viewport: { ...goal }, velocity: { ...ZERO_VELOCITY }, done: true };
  return { viewport: { x, y, zoom }, velocity: { x: vx, y: vy, zoom: vz }, done: false };
}

/** Where a card sits on screen at `viewport`. */
export function screenRect(box: CameraBox, viewport: CameraViewport) {
  const left = box.x * viewport.zoom + viewport.x;
  const top = box.y * viewport.zoom + viewport.y;
  return {
    left,
    top,
    right: left + box.width * viewport.zoom,
    bottom: top + box.height * viewport.zoom,
  };
}

/** The visible height: the canvas minus what a sheet covers. */
const visibleHeight = (frame: CameraFrame) => frame.height - Math.max(0, frame.bottomInset ?? 0);

/** Whether a card is already well in view (inside the canvas with `margin` around it). */
export function wellInView(
  box: CameraBox,
  viewport: CameraViewport,
  frame: CameraFrame,
  margin: number = RUN_CAMERA.margin,
): boolean {
  const r = screenRect(box, viewport);
  return (
    r.left > margin &&
    r.right < frame.width - margin &&
    r.top > margin &&
    r.bottom < visibleHeight(frame) - margin
  );
}

/** The graph's extent in flow coordinates. */
export function graphBounds(boxes: readonly CameraBox[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { minX, minY, maxX, maxY };
}

/** Top → bottom: the zoom that fits the graph's width, and the x that centres it (never change while following). */
export function fitWidthTB(boxes: readonly CameraBox[], frame: CameraFrame): { x: number; zoom: number } {
  const b = graphBounds(boxes);
  if (!Number.isFinite(b.minX)) return { x: 0, zoom: 1 };
  const zoom = Math.min(1, (frame.width - 16) / (b.maxX - b.minX + 48));
  return { x: frame.width / 2 - ((b.minX + b.maxX) / 2) * zoom, zoom };
}

/**
 * Top → bottom, with nothing to follow: the graph fitted to the width, its
 * top just under the canvas's top (the phone's first frame).
 */
export function topFrameTB(boxes: readonly CameraBox[], frame: CameraFrame): CameraViewport {
  const { x, zoom } = fitWidthTB(boxes, frame);
  const b = graphBounds(boxes);
  const minY = Number.isFinite(b.minY) ? b.minY : 0;
  return { x, y: RUN_CAMERA.topTB - minY * zoom, zoom };
}

/**
 * Left → right, the whole graph framed: fitted and centred between the
 * paddings (never past 1:1), or — a graph too long to fit at `minZoom` (a
 * narrow canvas) — from its start: the first step clear of the left edge, at
 * `minZoom`, centred in the height, instead of centred with steps cut at both
 * edges; the rest pans in. From the layout's own boxes, so it needs no
 * measured DOM. Null with nothing to frame.
 */
export function frameLR(
  boxes: readonly CameraBox[],
  frame: { width: number; height: number },
  pad: { top: number; right: number; bottom: number; left: number },
  minZoom: number,
): CameraViewport | null {
  const b = graphBounds(boxes);
  if (!Number.isFinite(b.minX)) return null;
  const across = frame.width - pad.left - pad.right;
  const down = frame.height - pad.top - pad.bottom;
  if (across <= 0 || down <= 0) return null;
  const width = Math.max(1, b.maxX - b.minX);
  const height = Math.max(1, b.maxY - b.minY);
  const zoom = Math.max(minZoom, Math.min(1, across / width, down / height));
  const x = width * zoom <= across ? pad.left + (across - width * zoom) / 2 - b.minX * zoom : pad.left - b.minX * zoom;
  return { x, y: pad.top + down / 2 - ((b.minY + b.maxY) / 2) * zoom, zoom };
}

/**
 * Where the camera goes to show `box`, or null when it should stay put
 * (the dead zone: the card is already well in view at the zoom it would
 * use). `view` is where the camera is headed (or is). `forced` skips the dead
 * zone (the user asked to follow again).
 *
 * - Left → right: the card centred, at the user's zoom clamped to
 *   `RUN_CAMERA.followZoom`.
 * - Top → bottom (phone): the graph fits the width; only y moves, so the card
 *   sits in the middle of what the sheet leaves visible.
 */
export function followTarget({
  box,
  boxes,
  view,
  frame,
  direction,
  forced = false,
}: {
  box: CameraBox;
  boxes: readonly CameraBox[];
  view: CameraViewport;
  frame: CameraFrame;
  direction: "LR" | "TB";
  forced?: boolean;
}): CameraViewport | null {
  if (frame.width <= 0 || frame.height <= 0) return null;
  const visible = visibleHeight(frame);
  if (direction === "TB") {
    const { x, zoom } = fitWidthTB(boxes, frame);
    const atZoom = { x, y: view.y, zoom };
    const sameZoom = Math.abs(view.zoom - zoom) < 0.001 && Math.abs(view.x - x) < 1;
    if (!forced && sameZoom) {
      const r = screenRect(box, atZoom);
      if (r.top > RUN_CAMERA.marginTB && r.bottom < visible - RUN_CAMERA.marginTB) return null;
    }
    const centreY = (box.y + box.height / 2) * zoom;
    return { x, y: visible / 2 - centreY, zoom };
  }
  const zoom = Math.min(RUN_CAMERA.followZoom.max, Math.max(RUN_CAMERA.followZoom.min, view.zoom));
  if (!forced && Math.abs(view.zoom - zoom) < 0.001 && wellInView(box, view, frame)) return null;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  return { x: frame.width / 2 - cx * zoom, y: visible / 2 - cy * zoom, zoom };
}
