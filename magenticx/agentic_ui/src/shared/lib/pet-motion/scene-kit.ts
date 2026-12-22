/**
 * Building blocks the scenes share: placing a prop by its centre, measuring
 * page targets in stage px, the travel wrapper's track, the hiding line, a
 * shadow that stays on the ground, gaze cues that follow a moving point, and
 * borrowing (then restoring) inline styles on page elements.
 */
import type { PetCue, PetEnv, PetPoint, PetTrack } from "@/shared/lib/types/petMotion";

import { gazeAt, sample, seg } from "./math";

/** A prop placed by its centre at stage px (x, y), turned r degrees, scaled s. */
export const at = (x: number, y: number, s = 1, r = 0, o = 1, extra = ""): Keyframe => ({
  transform: `translate(${x}px, ${y}px) translate(-50%, -50%) rotate(${r}deg) scale(${s})${extra}`,
  opacity: o,
});

/** A prop off stage. */
export const hidden: Keyframe = { opacity: 0, transform: "translate(0, 0) scale(0)" };

/** A page element's box in stage px. */
export function box(env: PetEnv, el: Element) {
  const r = el.getBoundingClientRect();
  const a = env.toStage(r.left, r.top);
  return { left: a.x, top: a.y, right: a.x + r.width, bottom: a.y + r.height, cx: a.x + r.width / 2, cy: a.y + r.height / 2, w: r.width, h: r.height, page: r };
}

/** The headline's characters (SplitText's `[data-split-char]` spans), or none. */
export function headlineChars(env: PetEnv): HTMLElement[] {
  return env.targets.headline ? [...env.targets.headline.querySelectorAll<HTMLElement>("[data-split-char]")] : [];
}

/** The headline's cap line in stage px (the pet stands just above it), from its characters. */
export function capLine(env: PetEnv, chars: HTMLElement[]) {
  const boxes = chars.map((c) => box(env, c));
  const top = Math.min(...boxes.map((b) => b.top));
  const h = boxes[0]?.h ?? 24;
  return { y: top + 0.14 * h, stand: top - 0.02 * h, boxes };
}

/**
 * The headline's first line: its characters and words with the line's cap
 * height, or null without a headline. A long greeting wraps on a phone; the
 * pet stands on the line it can reach.
 */
export function headlineTopLine(env: PetEnv) {
  const all = headlineChars(env);
  if (!all.length) return null;
  const top = Math.min(...all.map((c) => box(env, c).top));
  const chars = all.filter((c) => {
    const b = box(env, c);
    return b.top <= top + b.h / 2;
  });
  const words = [...new Set(chars.map((c) => c.parentElement))].filter((w): w is HTMLElement => !!w);
  return { chars, words, ...capLine(env, chars) };
}

/** Cuts the stage off below a line (stage px): whatever goes under it is behind something. */
export function clipBelow(env: PetEnv, y: number): PetTrack {
  const clipPath = `inset(-2000px -2000px ${env.S - y}px -2000px)`;
  return { el: env.root, frames: [{ clipPath }, { clipPath }] };
}

/** The travel wrapper's track: the whole pet (body, halo, shadow) moved and scaled. */
export function travelTrack(env: PetEnv, ms: number, pos: (t: number) => PetPoint & { s: number }): PetTrack {
  return {
    el: env.part("travel"),
    frames: sample(ms, (t) => {
      const p = pos(t);
      return { transform: `translate(${p.x}px, ${p.y}px) scale(${p.s})` };
    }),
  };
}

/** A shadow that stays on the ground under travel hops, faded by `visible`. */
export const groundShadow =
  (pos: (t: number) => { arc: number; s: number }, visible: (t: number) => number = () => 1) =>
  (t: number) => {
    const p = pos(t);
    return { s: 1 - Math.min(0.4, p.arc * 0.004), o: visible(t), x: 0, ypx: p.arc / p.s };
  };

/** 1 outside [a, b], 0 inside, with short fades (a shadow hidden while the pet is away). */
export const visibleBetween = (t: number, a: number, b: number) => 1 - seg(t, a, a + 120) + seg(t, b - 120, b);

/** Gaze cues following a moving stage point, every `every` ms (the pet's own travel subtracted by the caller). */
export function followCues(env: PetEnv, t0: number, t1: number, point: (t: number) => PetPoint, every = 90): PetCue[] {
  const out: PetCue[] = [];
  for (let t = t0; t <= t1; t += every) {
    const p = point(t);
    out.push({ at: t, gaze: gazeAt(env.S, env.geometry, p.x, p.y) });
  }
  return out;
}

/**
 * Sets inline styles on page elements for the length of a scene and returns
 * the undo: the headline must end exactly as it started.
 */
export function borrowStyles(changes: [HTMLElement, Partial<CSSStyleDeclaration>][]) {
  const saved = changes.map(([el, styles]) => {
    const before: Record<string, string> = {};
    for (const key of Object.keys(styles)) {
      before[key] = el.style.getPropertyValue(toKebab(key));
      el.style.setProperty(toKebab(key), String((styles as Record<string, string>)[key]));
    }
    return { el, before };
  });
  return () => {
    for (const { el, before } of saved) {
      for (const [key, value] of Object.entries(before)) {
        if (value) el.style.setProperty(toKebab(key), value);
        else el.style.removeProperty(toKebab(key));
      }
    }
  };
}

const toKebab = (key: string) => key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);

/**
 * Lets characters fly out of the headline: every ancestor between them and
 * the headline target that clips (SplitText's `overflow-hidden`) shows its
 * overflow for the scene.
 */
export function unclipHeadline(env: PetEnv, from: HTMLElement): [HTMLElement, Partial<CSSStyleDeclaration>][] {
  const out: [HTMLElement, Partial<CSSStyleDeclaration>][] = [];
  const stop = env.targets.headline;
  for (let el = from.parentElement; el && stop && stop.contains(el); el = el.parentElement) {
    if (getComputedStyle(el).overflow !== "visible") out.push([el, { overflow: "visible" }]);
    if (el === stop) break;
  }
  return out;
}
