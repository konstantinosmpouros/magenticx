/**
 * The pet-motion engine's math: easing curves, piecewise poses, damped
 * wobbles, hops, and the geometry that turns a pose into stage px (where the
 * head or mouth is, where to look). Pure functions, so scenes are plain data
 * over time and every frame can be computed (and tested) on its own.
 */
import type { PetEase, PetGeometry, PetHead, PetKey, PetLeg, PetPoint, PetPose } from "@/shared/lib/types/petMotion";

/** The pose at rest. */
export const REST: PetPose = { x: 0, y: 0, sx: 1, sy: 1, r: 0 };

/** A damped spring as an easing curve: overshoots and settles (stiffness w, damping ratio z). */
function springEase(w: number, z: number): PetEase {
  const wd = w * Math.sqrt(1 - z * z);
  return (u) => 1 - Math.exp(-z * w * u) * (Math.cos(wd * u) + ((z * w) / wd) * Math.sin(wd * u));
}

/** The easing curves scenes use. */
export const ease = {
  lin: ((u) => u) as PetEase,
  in: ((u) => u * u) as PetEase,
  out: ((u) => 1 - (1 - u) * (1 - u)) as PetEase,
  out3: ((u) => 1 - (1 - u) ** 3) as PetEase,
  out5: ((u) => 1 - (1 - u) ** 5) as PetEase,
  io: ((u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2)) as PetEase,
  sine: ((u) => -(Math.cos(Math.PI * u) - 1) / 2) as PetEase,
  /** The default settle: two visible overshoots, then still. */
  settle: springEase(19, 0.3),
  soft: springEase(13, 0.45),
};

export const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Progress of t through [t0, t1], clamped and eased. */
export const seg = (t: number, t0: number, t1: number, e: PetEase = ease.lin) => e(clamp((t - t0) / (t1 - t0), 0, 1));

const mix = (a: PetPose, b: PetPose, u: number): PetPose => ({
  x: lerp(a.x, b.x, u),
  y: lerp(a.y, b.y, u),
  sx: lerp(a.sx, b.sx, u),
  sy: lerp(a.sy, b.sy, u),
  r: lerp(a.r, b.r, u),
});

/**
 * A piecewise pose over time. Each key carries the previous one forward, and
 * a segment eases with its end key's curve (a spring makes it overshoot and
 * settle on that key).
 */
export function keys(list: PetKey[]): (t: number) => PetPose {
  const full: [number, PetPose, PetEase][] = [];
  let prev = REST;
  for (const [t, p, e] of list) {
    prev = { ...prev, ...p };
    full.push([t, prev, e ?? ease.io]);
  }
  return (t) => {
    if (t <= full[0][0]) return full[0][1];
    for (let i = 1; i < full.length; i++) {
      const [t1, p1, e] = full[i];
      if (t <= t1) {
        const [t0, p0] = full[i - 1];
        return mix(p0, p1, t1 === t0 ? 1 : e((t - t0) / (t1 - t0)));
      }
    }
    return full[full.length - 1][1];
  };
}

/** Adds partial pose deltas to a pose. */
export const addPose = (p: PetPose, d: Partial<PetPose>): PetPose => ({
  x: p.x + (d.x ?? 0),
  y: p.y + (d.y ?? 0),
  sx: p.sx + (d.sx ?? 0),
  sy: p.sy + (d.sy ?? 0),
  r: p.r + (d.r ?? 0),
});

/** A damped wobble that starts at t0 and dies out over dur ms. */
export function osc(t: number, t0: number, dur: number, amp: number, hz: number, decay = 4) {
  if (t < t0 || t > t0 + dur) return 0;
  const u = (t - t0) / dur;
  return amp * Math.exp(-decay * u) * Math.sin(2 * Math.PI * hz * ((t - t0) / 1000)) * (1 - u ** 8);
}

/** A jelly wobble (volume kept: wider as it gets shorter), with a little rock. */
export const jelly = (t: number, t0: number, dur: number, a = 0.08): Partial<PetPose> => {
  const w = osc(t, t0, dur, a, 6, 3);
  return { sx: w, sy: -w, r: osc(t, t0 + 40, dur, 5, 4, 3) };
};

/** The pose with its rotation moved to a pivot `pivot` (fraction of the body) above the feet. */
export function resolve(p: PetPose, pivot = 0): PetPose {
  if (!pivot || !p.r) return p;
  const a = pivot * 100;
  const r = (p.r * Math.PI) / 180;
  return { ...p, x: p.x - a * Math.sin(r), y: p.y + a * (Math.cos(r) - 1) };
}

/**
 * Where the body's centre has moved, in % of the body: the halo, the shadow
 * and the face drag follow the centre, not the pivot-compensated translate.
 */
export function centre(raw: PetPose, pivot = 0): PetPoint {
  const p = resolve(raw, pivot);
  const r = (p.r * Math.PI) / 180;
  const dy = -40 * p.sy;
  return { x: p.x - dy * Math.sin(r), y: p.y + dy * Math.cos(r) + 40 };
}

/**
 * A point of the body (u, v as fractions of the body box) in stage px, for a
 * resolved pose. The body transforms about its feet (50%, 90%).
 */
export function bodyPoint(S: number, g: PetGeometry, p: PetPose, u: number, v: number): PetPoint {
  const W = g.size * S;
  const ox = g.left * S + 0.5 * W;
  const oy = g.top * S + 0.9 * W;
  const dx = (u - 0.5) * W * p.sx;
  const dy = (v - 0.9) * W * p.sy;
  const r = (p.r * Math.PI) / 180;
  return {
    x: ox + dx * Math.cos(r) - dy * Math.sin(r) + (p.x / 100) * W,
    y: oy + dx * Math.sin(r) + dy * Math.cos(r) + (p.y / 100) * W,
  };
}

/** The gaze (each axis -1..1) from the eyes towards a stage-px point. */
export function gazeAt(S: number, g: PetGeometry, x: number, y: number, reach = 1.6): [number, number] {
  const eyes = { x: (g.left + g.size / 2) * S, y: (g.top + g.size * 0.46) * S };
  let gx = (x - eyes.x) / (reach * S);
  let gy = (y - eyes.y) / (reach * S);
  const m = Math.hypot(gx, gy);
  if (m > 1) {
    gx /= m;
    gy /= m;
  }
  return [gx, gy];
}

/** Keyframes for an element, sampled at ~60 fps from a function of time. */
export function sample(ms: number, fn: (t: number) => Keyframe, step = 1000 / 60): Keyframe[] {
  const n = Math.max(2, Math.ceil(ms / step));
  const out: Keyframe[] = [];
  for (let i = 0; i <= n; i++) out.push({ ...fn((i / n) * ms), offset: i / n });
  return out;
}

/** A point on a cubic Bézier curve. */
export function bezier(p0: PetPoint, p1: PetPoint, p2: PetPoint, p3: PetPoint, u: number): PetPoint {
  const a = (1 - u) ** 3;
  const b = 3 * (1 - u) ** 2 * u;
  const c = 3 * (1 - u) * u * u;
  const d = u ** 3;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

/** The travel offset over hops: x straight, y along a parabola per leg. */
export function hopper(start: PetPoint, legs: PetLeg[], startScale = 1) {
  return (t: number): PetPoint & { arc: number; s: number } => {
    let from = start;
    let fs = startScale;
    for (const L of legs) {
      if (t < L.t0) return { ...from, arc: 0, s: fs };
      if (t <= L.t1) {
        const u = (t - L.t0) / (L.t1 - L.t0);
        const arc = L.h * 4 * u * (1 - u);
        return {
          x: lerp(from.x, L.to.x, u),
          y: lerp(from.y, L.to.y, u) - arc,
          arc,
          s: lerp(fs, L.s ?? fs, ease.io(u)),
        };
      }
      from = L.to;
      fs = L.s ?? fs;
    }
    return { ...from, arc: 0, s: fs };
  };
}

/** Squash and stretch for hops: crouch, launch stretch, stretch before impact, a squashy landing. */
export function hopSquash(legs: PetLeg[], k = 1) {
  return (t: number): Partial<PetPose> => {
    let v = 0;
    for (const L of legs) {
      if (t >= L.t0 - 120 && t < L.t0) v += -0.11 * k * Math.sin((Math.PI / 2) * ((t - L.t0 + 120) / 120));
      else if (t >= L.t0 && t < L.t0 + 80) v += lerp(-0.11 * k, 0.1 * k, ease.out((t - L.t0) / 80));
      else if (t >= L.t0 + 80 && t < Math.min(L.t1 - 70, L.t0 + 260)) v += 0.1 * k * (1 - ease.out((t - L.t0 - 80) / 180));
      if (t >= L.t1 - 70 && t < L.t1) v += 0.06 * k * ((t - L.t1 + 70) / 70);
      else if (t >= L.t1 && t < L.t1 + 420) {
        const u = (t - L.t1) / 420;
        v += -0.14 * k * Math.exp(-5 * u) * Math.cos(3 * Math.PI * u);
      }
    }
    v = clamp(v, -0.16, 0.13);
    return { sx: -v * 0.9, sy: v };
  };
}

/**
 * The hover lean: tilted and squished toward the pointer (page px), from the
 * stage's box. The pointer above-right makes it lean up and to the right.
 */
export function hoverLean(stage: DOMRect, x: number, y: number): PetHead {
  const dx = clamp((x - (stage.left + stage.width / 2)) / (stage.width / 2), -1, 1);
  const dy = clamp((y - (stage.top + stage.height / 2)) / (stage.height / 2), -1, 1);
  return { x: dx * 4, y: -1.5 + dy * 1.5, r: dx * 9, sx: 1.07, sy: 0.94 };
}

/** The travel offset that puts the pet's feet at F (stage px), at travel scale s. */
export function feetAt(S: number, g: PetGeometry, F: PetPoint, s = 1): PetPoint {
  const feet = g.top + g.size * 0.97 - 0.5;
  return { x: F.x - 0.5 * S, y: F.y - 0.5 * S - feet * S * s };
}
