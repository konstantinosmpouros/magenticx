/**
 * The nine silhouettes, as clay: distances to soft blended forms, and a surface found on them ray by ray.
 * The same forms as avatar-3d/src/fluffs.py, where their pictures are made. x is right, y up, z ahead.
 */
import * as THREE from "three";

import type { ShapeId } from "./fluffs";

type Form = (x: number, y: number, z: number) => number;

/** How much bigger they stand in a space than they were drawn. */
export const SIZE = 1.55;

function blend(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}
const egg =
  (cx: number, cy: number, rx: number, ry: number, rz: number): Form =>
  (x, y, z) => {
    const a = (x - cx) / rx,
      b = (y - cy) / ry,
      c = z / rz,
      k = Math.hypot(a, b, c);
    return (k * (k - 1)) / (Math.hypot(a / rx, b / ry, c / rz) + 1e-9);
  };
/** A chain of tapered rods: x, y and a radius at each point. */
const rod =
  (...at: [number, number, number][]): Form =>
  (x, y, z) => {
    let best = 9;
    for (let i = 1; i < at.length; i++) {
      const [ax, ay, ar] = at[i - 1],
        [bx, by, br] = at[i],
        dx = bx - ax,
        dy = by - ay,
        t = THREE.MathUtils.clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy), 0, 1);
      best = blend(
        best,
        Math.hypot(x - ax - t * dx, y - ay - t * dy, z) - ar - (br - ar) * t,
        0.02,
      );
    }
    return best;
  };
const join =
  (k: number, ...forms: Form[]): Form =>
  (x, y, z) =>
    forms.reduce((near, f) => blend(near, f(x, y, z), k), 9);
const twin =
  (f: Form): Form =>
  (x, y, z) =>
    f(Math.abs(x), y, z);

/** A lick of fur on top, for the shapes that have nothing else up there. */
const lick = (x: number, y: number) =>
  rod([x, y - 0.05, 0.05], [x + 0.005, y + 0.03, 0.032], [x + 0.04, y + 0.085, 0.012]);
const slab: Form = (x, y, z) => {
  const r = 0.21,
    a = Math.abs(x) - 0.41 + r,
    b = Math.abs(y - 0.45) - 0.38 + r,
    c = Math.abs(z) - 0.36 + r;
  return (
    Math.hypot(Math.max(a, 0), Math.max(b, 0), Math.max(c, 0)) + Math.min(Math.max(a, b, c), 0) - r
  );
};

const FORMS: Record<ShapeId, Form> = {
  cloud: join(
    0.07,
    egg(0, 0.31, 0.36, 0.26, 0.36),
    twin(egg(0.3, 0.34, 0.2, 0.21, 0.3)),
    twin(egg(0.2, 0.62, 0.19, 0.19, 0.28)),
    egg(0, 0.74, 0.19, 0.19, 0.28),
    egg(0, 0.46, 0.34, 0.28, 0.41),
  ),
  heart: join(
    0.07,
    twin(egg(0.2, 0.65, 0.24, 0.25, 0.32)),
    egg(0, 0.45, 0.37, 0.3, 0.36),
    egg(0, 0.25, 0.31, 0.22, 0.33),
  ),
  clover: join(
    0.09,
    twin(egg(0.23, 0.67, 0.21, 0.21, 0.28)),
    twin(egg(0.24, 0.26, 0.22, 0.21, 0.3)),
    egg(0, 0.47, 0.36, 0.32, 0.41),
  ),
  tulip: join(
    0.12,
    egg(0, 0.41, 0.41, 0.36, 0.38),
    rod([0, 0.7, 0.15], [0, 0.96, 0.05]),
    twin(rod([0.24, 0.62, 0.14], [0.33, 0.87, 0.055])),
  ),
  drop: join(
    0.16,
    egg(0, 0.43, 0.4, 0.37, 0.38),
    rod([0, 0.68, 0.2], [0.03, 0.87, 0.1], [0.1, 0.99, 0.04]),
  ),
  mag: join(
    0.12,
    egg(0, 0.45, 0.41, 0.39, 0.38),
    twin(rod([0.21, 0.7, 0.13], [0.275, 0.87, 0.085])),
  ),
  petal: (x, y, z) => {
    const up = y - 0.47,
      k = 5 * (Math.atan2(up, x) - Math.PI / 2),
      edge = 0.42 * (1 + 0.17 * Math.cos(k) + 0.03 * Math.cos(2 * k));
    return (Math.sqrt((x * x + up * up) / (edge * edge) + (z / 0.36) ** 2 + 1e-9) - 1) * 0.3;
  },
  pad: join(0.05, slab, lick(-0.07, 0.83)),
  peak: join(
    0.16,
    twin(egg(0.2, 0.33, 0.25, 0.26, 0.33)),
    egg(0, 0.46, 0.31, 0.33, 0.34),
    rod([0, 0.6, 0.23], [0, 0.83, 0.1]),
    lick(0, 0.92),
  ),
};

/** Where things go on a shape, as it was drawn. */
export type Plan = {
  /** The height of the eyes, and the top of the body. */
  eyes: number;
  top: number;
  /** What bends on top, from this height up; `side`: two of them, this far from the middle.
   *  `across`: they reach out sideways instead, and are its arms. */
  crown: { from: number; side: number; across?: boolean };
  /** Where the arms are hinged. Without `arms` they are tucked into the fur until it needs them. */
  arm: { x: number; y: number };
  arms: boolean;
  /** Where a hat's brim lies and how wide it is. `fold`: what is above it goes down inside. */
  hat: { y: number; size: number; fold: boolean };
};
export const PLANS: Record<ShapeId, Plan> = {
  cloud: {
    eyes: 0.47,
    top: 0.94,
    crown: { from: 0.72, side: 0 },
    arm: { x: 0.38, y: 0.42 },
    arms: false,
    hat: { y: 0.8, size: 0.44, fold: true },
  },
  heart: {
    eyes: 0.53,
    top: 0.91,
    crown: { from: 0.72, side: 0.2 },
    arm: { x: 0.36, y: 0.42 },
    arms: false,
    hat: { y: 0.9, size: 0.42, fold: false },
  },
  clover: {
    eyes: 0.5,
    top: 0.89,
    crown: { from: 0.72, side: 0.22 },
    arm: { x: 0.35, y: 0.45 },
    arms: false,
    hat: { y: 0.88, size: 0.42, fold: false },
  },
  tulip: {
    eyes: 0.48,
    top: 1.01,
    crown: { from: 0.74, side: 0.28 },
    arm: { x: 0.37, y: 0.4 },
    arms: false,
    hat: { y: 0.92, size: 0.38, fold: false },
  },
  drop: {
    eyes: 0.49,
    top: 1.03,
    crown: { from: 0.72, side: 0 },
    arm: { x: 0.33, y: 0.44 },
    arms: true,
    hat: { y: 0.74, size: 0.52, fold: true },
  },
  mag: {
    eyes: 0.5,
    top: 0.95,
    crown: { from: 0.72, side: 0.22 },
    arm: { x: 0.35, y: 0.42 },
    arms: true,
    hat: { y: 0.86, size: 0.36, fold: false },
  },
  petal: {
    eyes: 0.52,
    top: 0.97,
    crown: { from: 0.56, side: 0.24, across: true },
    arm: { x: 0.3, y: 0.5 },
    arms: false,
    hat: { y: 0.76, size: 0.46, fold: true },
  },
  pad: {
    eyes: 0.52,
    top: 0.93,
    crown: { from: 0.82, side: 0 },
    arm: { x: 0.36, y: 0.42 },
    arms: true,
    hat: { y: 0.8, size: 0.62, fold: true },
  },
  peak: {
    eyes: 0.46,
    top: 1,
    crown: { from: 0.68, side: 0 },
    arm: { x: 0.37, y: 0.36 },
    arms: false,
    hat: { y: 0.72, size: 0.5, fold: true },
  },
};

/** From the middle of the body outwards every direction meets the surface once: that is how it is found. */
const MIDDLE = 0.45;
function reach(f: Form, dx: number, dy: number, dz: number) {
  let r = 0.85;
  for (let i = 0; i < 40; i++) {
    const d = f(dx * r, MIDDLE + dy * r, dz * r);
    if (d < 4e-4) break;
    r -= d * 0.85;
  }
  return r;
}

const skins = new Map<ShapeId, THREE.BufferGeometry>();
/** A shape's skin, in the size it stands. Made once, shared by everyone of that shape. */
export function skinOf(id: ShapeId): THREE.BufferGeometry {
  const known = skins.get(id);
  if (known) return known;
  const f = FORMS[id],
    g = new THREE.SphereGeometry(1, 104, 78),
    pos = g.getAttribute("position") as THREE.BufferAttribute,
    normal = g.getAttribute("normal") as THREE.BufferAttribute,
    e = 2e-3;
  for (let i = 0; i < pos.count; i++) {
    const dx = pos.getX(i),
      dy = pos.getY(i),
      dz = pos.getZ(i),
      r = reach(f, dx, dy, dz),
      x = dx * r,
      y = MIDDLE + dy * r,
      z = dz * r;
    pos.setXYZ(i, x * SIZE, y * SIZE, z * SIZE);
    const nx = f(x + e, y, z) - f(x - e, y, z),
      ny = f(x, y + e, z) - f(x, y - e, z),
      nz = f(x, y, z + e) - f(x, y, z - e),
      n = Math.hypot(nx, ny, nz) || 1;
    normal.setXYZ(i, nx / n, ny / n, nz / n);
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  skins.set(id, g);
  return g;
}

/** The point of the skin in front of (x, y), and the way it faces there; all in the size it stands. */
export function front(id: ShapeId, x: number, y: number) {
  const f = FORMS[id],
    a = x / SIZE,
    b = y / SIZE,
    e = 2e-3;
  let z = 0.7;
  for (let i = 0; i < 60; i++) {
    const d = f(a, b, z);
    if (d < 3e-4) break;
    z -= d * 0.8;
  }
  const n = new THREE.Vector3(
    f(a + e, b, z) - f(a - e, b, z),
    f(a, b + e, z) - f(a, b - e, z),
    f(a, b, z + e) - f(a, b, z - e),
  ).normalize();
  return { at: new THREE.Vector3(a, b, z).multiplyScalar(SIZE), n };
}
