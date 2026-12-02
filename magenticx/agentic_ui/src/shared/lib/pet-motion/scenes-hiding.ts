/**
 * Hide-and-seek scenes behind the composer: peekaboo (dives behind its top
 * edge, peeks out, pops back home) and Boo! (lurks with its eyes on the
 * pointer and pops up when the pointer comes near). The composer's card is
 * opaque and stacked above the greeting, so it hides whatever goes below its
 * edge. Both are skipped when there is no composer.
 */
import type { PetLeg, PetScene } from "@/shared/lib/types/petMotion";

import { addPose, ease, feetAt, gazeAt, hopSquash, hopper, jelly, keys, lerp, osc, seg } from "./math";
import { pointerNow, pointerWithin } from "./pointer";
import { box, groundShadow, travelTrack, visibleBetween } from "./scene-kit";

/** Peekaboo: hops behind the composer's top edge, peeks over it left and right, pops back home. */
export const peekaboo: PetScene = {
  id: "peekaboo",
  label: "Peekaboo",
  make: (env) => {
    if (!env.targets.composer) return null;
    const S = env.S;
    const MS = 5700;
    const cb = box(env, env.targets.composer);
    const dx = cb.right - Math.min(0.12 * cb.w, 70) - 0.5 * S;
    const dyPeek = cb.top - 0.56 * S;
    const dyHide = cb.top - 0.06 * S;
    const travel = (t: number) => {
      if (t < 360) return { x: 0, y: 0 };
      if (t < 1050) {
        const u = seg(t, 360, 1050);
        return { x: dx * ease.io(u), y: lerp(0, dyHide, u * u) - 0.5 * S * 4 * u * (1 - u) };
      }
      if (t < 1650) return { x: dx, y: dyHide };
      if (t < 2050) return { x: dx, y: lerp(dyHide, dyPeek, seg(t, 1650, 2050, ease.out3)) };
      if (t < 3300) return { x: dx + osc(t, 2100, 1200, 5, 1.2, 0.5), y: dyPeek };
      if (t < 3480) return { x: dx, y: lerp(dyPeek, dyHide, seg(t, 3300, 3480, ease.in)) };
      if (t < 3800) return { x: dx, y: dyHide };
      if (t < 4020) return { x: dx, y: lerp(dyHide, dyPeek - 0.28 * S, seg(t, 3800, 4020, ease.out3)) };
      if (t < 4800) {
        const u = seg(t, 4020, 4800);
        return { x: lerp(dx, 0, ease.io(u)), y: lerp(dyPeek - 0.28 * S, 0, u * u) - 0.25 * S * 4 * u * (1 - u) * (1 - u) };
      }
      return { x: 0, y: 0 };
    };
    const corner = { x: dx + 0.5 * S, y: cb.top };
    return {
      ms: MS,
      pivot: 0.4,
      body: keys([
        [0, {}],
        [280, { sx: 1.1, sy: 0.9 }, ease.out],
        [420, { sx: 0.9, sy: 1.12 }, ease.out3],
        [720, { sx: 1, sy: 1, r: 10 }, ease.out],
        [1000, { sx: 0.93, sy: 1.08, r: 0 }, ease.in],
        [1150, { sx: 1, sy: 1 }],
        [1700, {}],
        [1900, { sy: 1.05, sx: 0.96 }, ease.out],
        [2300, { sy: 1, sx: 1 }, ease.settle],
        [3300, {}],
        [3480, { sy: 0.9, sx: 1.08 }, ease.in],
        [3800, { sy: 1, sx: 1 }],
        [3900, { sx: 0.88, sy: 1.14 }, ease.out3],
        [4300, { sx: 1, sy: 1, r: -360 }, ease.io],
        [4760, { sx: 0.94, sy: 1.06 }, ease.in],
        [4850, { sx: 1.15, sy: 0.85 }, ease.out],
        [5450, { sx: 1, sy: 1 }, ease.settle],
        [MS, {}],
      ]),
      shadow: (t) => ({ s: 1, x: 0, o: visibleBetween(t, 300, 4850) }),
      tracks: [travelTrack(env, MS, (t) => ({ ...travel(t), s: 1 }))],
      cues: [
        { at: 0, face: "squint tiny", gaze: gazeAt(S, env.geometry, corner.x, corner.y) },
        { at: 1050, face: "base" },
        { at: 1900, face: "wide", gaze: [0, 0.2] },
        { at: 2200, gaze: [-0.95, 0.15] },
        { at: 2600, blink: true },
        { at: 2690, blink: false, gaze: [0.95, 0.1] },
        { at: 3000, gaze: [0, -0.5], face: "smile" },
        { at: 3300, face: "closed" },
        { at: 3820, face: "wide", gaze: [0, 0] },
        { at: 4850, face: "smile blush" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

/** Boo!: lurks behind the composer's edge, eyes on the pointer; when the pointer comes near, pops up. */
export const boo: PetScene = {
  id: "boo",
  label: "Boo!",
  make: (env) => {
    if (!env.targets.composer) return null;
    const S = env.S;
    const g = env.geometry;
    const cb = box(env, env.targets.composer);
    const x = cb.left + Math.min(0.2 * cb.w, 120);
    const L1: PetLeg = { t0: 300, t1: 950, to: feetAt(S, g, { x, y: cb.top + 0.8 * S }), h: 0.45 * S };
    const L2: PetLeg = { t0: 1150, t1: 1450, to: feetAt(S, g, { x, y: cb.top + 0.28 * S }), h: 0 };
    const L3: PetLeg = { t0: 1650, t1: 1900, to: feetAt(S, g, { x, y: cb.top - 0.22 * S }), h: 0.12 * S };
    const L4: PetLeg = { t0: 2650, t1: 3400, to: { x: 0, y: 0 }, h: 0.5 * S };
    const MS = 4100;
    const pos = hopper({ x: 0, y: 0 }, [L1, L2, L3, L4]);
    const squash = hopSquash([L1, L3, L4]);
    // The lurking spot in page px, read live: the page may scroll while it waits.
    const spot = () => {
      const r = env.root.getBoundingClientRect();
      return { x: r.left + x, y: r.top + cb.top };
    };
    return {
      ms: MS,
      interactive: true,
      body: (t) =>
        addPose(
          addPose(keys([[0, {}], [1650, {}], [1760, { sx: 0.86, sy: 1.18 }, ease.out3], [2000, { sx: 1, sy: 1 }, ease.settle], [MS, {}]])(t), squash(t)),
          jelly(t, 2050, 600),
        ),
      shadow: groundShadow(pos, (t) => visibleBetween(t, 330, 3400)),
      tracks: [travelTrack(env, MS, pos)],
      holds: [
        {
          at: 1600,
          max: 2400,
          until: () => pointerWithin(spot(), 150),
          // Its eyes follow the pointer from the hiding place.
          gaze: () => {
            const p = pointerNow();
            if (performance.now() - p.t > 4000) return null;
            const r = env.root.getBoundingClientRect();
            return gazeAt(S, g, p.x - r.left - L2.to.x, p.y - r.top - L2.to.y);
          },
        },
      ],
      cues: [
        { at: 0, face: "squint tiny", gaze: gazeAt(S, g, x, cb.top) },
        { at: 700, face: "closed" },
        { at: 1450, face: "squint", gaze: [0, -0.1] },
        { at: 1650, face: "wide O", fx: "burst", gaze: [0, 0] },
        { at: 2050, face: "smile blush", fx: null },
        { at: MS - 20, face: "base", gaze: "base", fx: "base" },
      ],
    };
  },
};
