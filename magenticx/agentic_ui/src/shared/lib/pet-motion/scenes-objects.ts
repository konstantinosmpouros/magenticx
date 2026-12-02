/**
 * Scenes with little objects: a bubble, a falling star, a wish on a shooting
 * star, a dandelion, a bubble trampoline and a balloon ride. Each is laid out
 * against the live stage, runs 4-6 s and leaves nothing behind (its props
 * are hidden again when it ends).
 */
import type { PetLeg, PetPoint, PetPose, PetScene, PetTrack } from "@/shared/lib/types/petMotion";

import { addPose, bezier, bodyPoint, ease, feetAt, gazeAt, hopSquash, hopper, jelly, keys, lerp, osc, sample, seg } from "./math";
import { at, capLine, followCues, groundShadow, headlineChars, hidden, travelTrack } from "./scene-kit";

/** How many dandelion seeds the props layer draws (shared/ui/pet-props.tsx). */
export const PET_SEEDS = 12;

/** Blows a bubble that grows from its mouth, floats up, pops; startled, then a laugh. */
export const bubble: PetScene = {
  id: "bubble",
  label: "Bubble",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 4800;
    const body = (t: number): PetPose =>
      addPose(
        keys([
          [0, {}],
          [450, { y: -3, sx: 1.06, sy: 1.05 }, ease.sine],
          [700, { y: -2, sx: 1.09, sy: 1.03 }, ease.out],
          [1950, { y: 0, sx: 0.97, sy: 0.97 }, ease.lin],
          [2250, { sx: 1, sy: 1 }, ease.settle],
          [3350, {}],
          [3450, { y: -9, sx: 0.93, sy: 1.09 }, ease.out3],
          [3800, { y: 0, sx: 1, sy: 1 }, ease.settle],
          [MS, {}],
        ])(t),
        jelly(t, 3800, 900, 0.07),
      );
    // It grows from the mouth down and to the side, so it never covers the eyes.
    const RMAX = 0.22 * S;
    const mouth = (t: number) => bodyPoint(S, g, body(t), 0.5, 0.67);
    const dir = { x: 0.8, y: 0.6 };
    const m0 = mouth(1950);
    const born = { x: m0.x + dir.x * RMAX, y: m0.y + dir.y * RMAX };
    const end = { x: 0.5 * S + 0.6 * S, y: -0.16 * S };
    const pos = (t: number) => {
      if (t < 1950) {
        const R = RMAX * seg(t, 700, 1950, ease.out);
        const m = mouth(t);
        return { x: m.x + dir.x * R, y: m.y + dir.y * R, s: R / RMAX };
      }
      const u = seg(t, 1950, 3350, ease.sine);
      return { x: lerp(born.x, end.x, u) + Math.sin(u * Math.PI * 2.2) * 0.06 * S, y: lerp(born.y, end.y, u), s: 1 };
    };
    return {
      ms: MS,
      body,
      tracks: [
        {
          el: env.prop("bubble"),
          frames: sample(MS, (t) => {
            if (t < 700 || t > 3440) return hidden;
            const p = pos(Math.min(t, 3350));
            const pop = seg(t, 3350, 3440);
            const wob = t > 1950 ? Math.sin((t / 1000) * Math.PI * 2 * 2.3) * 0.04 : 0;
            return at(p.x, p.y, p.s * (1 + pop * 0.3), 0, 1 - pop, ` scale(${1 + wob}, ${1 - wob})`);
          }),
        },
        {
          el: env.prop("pop"),
          frames: sample(MS, (t) => {
            if (t < 3350 || t > 3750) return hidden;
            return at(end.x, end.y, 0.5 + seg(t, 3350, 3750, ease.out3) * 1.1, 0, 1 - seg(t, 3450, 3750));
          }),
        },
      ],
      cues: [
        { at: 0, still: true },
        { at: 250, face: "pucker blush" },
        ...followCues(env, 700, 3350, (t) => pos(t)),
        { at: 3350, face: "wide o", gaze: gazeAt(S, g, end.x, end.y) },
        { at: 3800, face: "smile blush", gaze: [0, 0] },
        { at: 4650, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};

/** A falling star: it scoots under it, jumps, catches it; the star melts into its glow. */
export const catchStar: PetScene = {
  id: "catch-star",
  label: "Catch a star",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 4900;
    const CATCH = 1720;
    const body = keys([
      [0, {}],
      [120, { y: -5, sx: 0.95, sy: 1.06 }, ease.out3],
      [320, { y: 0, sx: 1, sy: 1, r: -5 }, ease.soft],
      [850, { x: -3, r: -6 }, ease.sine],
      [960, { x: -4, sx: 1.07, sy: 0.93, r: 0 }, ease.out],
      [1100, { x: 12, y: -9, sx: 0.95, sy: 1.05 }, ease.out],
      [1240, { x: 22, y: 0, sx: 1.08, sy: 0.92 }, ease.in],
      [1380, { x: 33, y: -7, sx: 0.96, sy: 1.04 }, ease.out],
      [1500, { x: 42, y: 0, sx: 1.1, sy: 0.9 }, ease.in],
      [1560, { sx: 1.12, sy: 0.88 }],
      [CATCH, { y: -20, sx: 0.88, sy: 1.14 }, ease.out3],
      [CATCH + 90, { y: -17, sx: 1.08, sy: 0.92 }, ease.out],
      [2000, { y: 0, sx: 0.96, sy: 1.04 }, ease.in],
      [2070, { sx: 1.14, sy: 0.86 }, ease.out],
      [2500, { sx: 1, sy: 1 }, ease.settle],
      [2700, { sx: 1.06, sy: 0.94 }, ease.out],
      [2880, { x: 28, y: -10, sx: 0.96, sy: 1.05 }, ease.out],
      [3050, { x: 16, y: 0, sx: 1.07, sy: 0.93 }, ease.in],
      [3220, { x: 6, y: -7, sx: 0.97, sy: 1.03 }, ease.out],
      [3380, { x: 0, y: 0, sx: 1.08, sy: 0.92 }, ease.in],
      [3900, { sx: 1, sy: 1 }, ease.settle],
      [MS, {}],
    ]);
    const c = bodyPoint(S, g, body(CATCH), 0.5, 0.05);
    const p0 = { x: -1.15 * S, y: -0.85 * S };
    const ctl = { x: -0.1 * S, y: -1.05 * S };
    const path = (t: number) => {
      const u = seg(t, 250, CATCH, (v) => v ** 1.35);
      const a = (1 - u) ** 2;
      const b = 2 * (1 - u) * u;
      const d = u * u;
      return { x: a * p0.x + b * ctl.x + d * c.x, y: a * p0.y + b * ctl.y + d * c.y, u };
    };
    return {
      ms: MS,
      body,
      glow: (t) => (t < CATCH ? 0 : Math.max(0, 1 - (t - CATCH) / 2200) ** 1.5),
      tracks: [
        {
          el: env.prop("star"),
          frames: sample(MS, (t) => {
            if (t < 250 || t > CATCH + 260) return hidden;
            if (t > CATCH) {
              const u = seg(t, CATCH, CATCH + 260, ease.out3);
              const h = bodyPoint(S, g, body(t), 0.5, 0.2);
              return { ...at(lerp(c.x, h.x, u), lerp(c.y, h.y, u), 1 - u * 0.8, 0, 1 - u), ["--pet-trail" as string]: "0" };
            }
            const p = path(t);
            const q = path(t + 30);
            const ang = (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
            return { ...at(p.x, p.y, 0.7 + p.u * 0.3, ang, seg(t, 250, 420)), ["--pet-trail" as string]: "1" };
          }),
        },
        {
          el: env.prop("twinkles"),
          frames: sample(MS, (t) => {
            if (t < CATCH || t > CATCH + 900) return hidden;
            const u = seg(t, CATCH, CATCH + 900, ease.out3);
            return at(c.x, c.y + 0.12 * S, 0.5 + u, u * 50, 1 - seg(t, CATCH + 300, CATCH + 900));
          }),
        },
      ],
      cues: [
        { at: 0, face: "wide o" },
        ...followCues(env, 250, CATCH, (t) => path(t)),
        { at: 380, face: "wide" },
        { at: 960, face: "squint" },
        { at: CATCH - 120, face: "wide O" },
        { at: CATCH + 40, face: "closed smile blush", fx: "sparkle", gaze: [0, 0] },
        { at: 2300, face: "smile blush" },
        { at: 3300, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

/** A shooting star: it chases it, catches it, holds it and makes a wish (eyes closed), a sparkle burst. */
export const wish: PetScene = {
  id: "wish",
  label: "Make a wish",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 5400;
    const L1: PetLeg = { t0: 650, t1: 980, to: { x: -0.36 * S, y: 0 }, h: 0.14 * S };
    const L2: PetLeg = { t0: 1000, t1: 1330, to: { x: -0.72 * S, y: 0 }, h: 0.14 * S };
    const L3: PetLeg = { t0: 1380, t1: 1980, to: { x: -0.72 * S, y: 0 }, h: 0.5 * S };
    const L4: PetLeg = { t0: 4150, t1: 4850, to: { x: 0, y: 0 }, h: 0.32 * S };
    const pos = hopper({ x: 0, y: 0 }, [L1, L2, L3, L4]);
    const squash = hopSquash([L1, L2, L3, L4]);
    const CATCH = 1680;
    const head = (t: number) => {
      const p = pos(t);
      return { x: 0.5 * S + p.x, y: 0.15 * S + p.y };
    };
    const chest = (t: number) => {
      const p = pos(t);
      return { x: 0.5 * S + p.x, y: 0.63 * S + p.y };
    };
    const c = head(CATCH);
    const p0 = { x: 0.5 * S + 1.7 * S, y: -0.32 * S };
    const ctl = { x: 0.3 * S, y: -0.6 * S };
    const path = (t: number) => {
      const u = seg(t, 150, CATCH, (v) => 1 - (1 - v) ** 1.6);
      const a = (1 - u) ** 2;
      const b = 2 * (1 - u) * u;
      const d = u * u;
      return { x: a * p0.x + b * ctl.x + d * c.x, y: a * p0.y + b * ctl.y + d * c.y, u };
    };
    return {
      ms: MS,
      body: (t) =>
        addPose(
          keys([[0, {}], [CATCH + 300, {}], [2300, { y: 1, sx: 1.02, sy: 0.98 }, ease.out], [3300, {}], [3420, { y: -5, sx: 0.95, sy: 1.06 }, ease.out], [3800, { y: 0, sx: 1, sy: 1 }, ease.settle], [MS, {}]])(t),
          squash(t),
        ),
      glow: (t) => (t < CATCH ? 0 : t < 3300 ? 0.4 + 0.4 * seg(t, 2300, 3200) : 0.8 * (1 - seg(t, 3300, 4300))),
      shadow: groundShadow(pos),
      tracks: [
        travelTrack(env, MS, pos),
        {
          el: env.prop("star"),
          frames: sample(MS, (t) => {
            if (t < 150) return hidden;
            if (t < CATCH) {
              const p = path(t);
              const q = path(t + 30);
              return { ...at(p.x, p.y, 0.75 + p.u * 0.35, (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI, seg(t, 150, 300)), ["--pet-trail" as string]: "1" };
            }
            if (t < 3300) {
              // Held: it rides down in front of the pet, glowing, while it wishes.
              const u = seg(t, CATCH, 2300, ease.io);
              const h = head(t);
              const ch = chest(t);
              const pulse = 1 + Math.sin((t - CATCH) / 140) * 0.06 * seg(t, 2300, 2600);
              return { ...at(lerp(h.x, ch.x, u), lerp(h.y - 0.05 * S, ch.y, u), (1.1 + u * 0.4) * pulse), ["--pet-trail" as string]: "0" };
            }
            const u = seg(t, 3300, 4100, ease.in);
            const ch = chest(3300);
            return { ...at(ch.x + u * 0.25 * S, ch.y - u * 1.1 * S, 1.5 - u * 0.7, -75, 1 - seg(t, 3700, 4100)), ["--pet-trail" as string]: String(0.45 * seg(t, 3300, 3500)) };
          }),
        },
        {
          el: env.prop("twinkles"),
          frames: sample(MS, (t) => {
            if (t < 3300 || t > 4200) return hidden;
            const u = seg(t, 3300, 4200, ease.out3);
            const ch = chest(3300);
            return at(ch.x, ch.y - 0.1 * S, 0.6 + u * 1.1, u * 40, 1 - seg(t, 3600, 4200));
          }),
        },
      ],
      cues: [
        { at: 0, face: "wide o" },
        ...followCues(env, 150, CATCH, (t) => {
          const p = path(t);
          const o = pos(t);
          return { x: p.x - o.x, y: p.y - o.y };
        }),
        { at: 600, face: "squint" },
        { at: CATCH - 160, face: "wide O" },
        { at: CATCH + 60, face: "smile", gaze: [0, 0.3] },
        { at: 2350, face: "closed blush" },
        { at: 3300, face: "smile blush", fx: "sparkle", gaze: gazeAt(S, g, 0.6 * S, -0.5 * S) },
        { at: 4400, fx: "base", gaze: [0, 0] },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

/** A dandelion pops up beside it; it blows, and the seeds drift out and back across the greeting. */
export const dandelion: PetScene = {
  id: "dandelion",
  label: "Dandelion",
  make: (env) => {
    const S = env.S;
    const MS = 5600;
    const W = 0.46 * S;
    const Hh = (W * 110) / 60;
    const ground = 0.86 * S;
    const cx = 0.5 * S + 0.64 * S;
    const center = { x: cx, y: ground - Hh * 0.48 };
    const head = { x: cx, y: center.y - Hh * 0.5 + Hh * (40 / 110) };
    const BLOW = 1550;
    const right = env.toStage(document.documentElement.clientWidth, 0).x - 0.12 * S;
    const chars = headlineChars(env);
    // Without a headline they drift across where it would be: just below the pet.
    const line = chars.length ? capLine(env, chars) : { y: 1.15 * S, boxes: [] };
    const leftEnd = (line.boxes[0]?.left ?? -0.6 * S) - 0.1 * S;
    const seeds = Array.from({ length: PET_SEEDS }, (_, i) => {
      const a = (i / PET_SEEDS) * Math.PI * 2;
      // Fixed pseudo-random spread per seed, so every playing looks alike.
      const rnd = (k: number) => Math.abs((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1);
      const r1 = rnd(1);
      const r2 = rnd(2);
      const start = { x: head.x + Math.cos(a) * 0.12 * S, y: head.y + Math.sin(a) * 0.12 * S };
      const out = Math.min(right, start.x + (0.7 + r1 * 0.6) * S);
      const p: [PetPoint, PetPoint, PetPoint, PetPoint] = [
        start,
        { x: out, y: start.y - (0.25 + r2 * 0.3) * S },
        { x: out + 0.1 * S, y: line.y + (0.05 + r2 * 0.25) * S },
        { x: leftEnd + r1 * 0.8 * S, y: line.y - (0.1 + r2 * 0.45) * S },
      ];
      return { p, t0: BLOW + i * 45 + r2 * 120, dur: 3000 + r1 * 700, spin: (r2 - 0.5) * 80, ph: r1 * 6 };
    });
    const seedAt = (s: (typeof seeds)[number], u: number) => bezier(s.p[0], s.p[1], s.p[2], s.p[3], ease.sine(u));
    const seedTracks: PetTrack[] = seeds.map((s, i) => ({
      el: env.prop(`seed-${i}`),
      frames: sample(MS, (t) => {
        if (t < s.t0) return at(s.p[0].x, s.p[0].y, 0.9, 0, 0);
        const u = seg(t, s.t0, s.t0 + s.dur);
        if (u >= 1) return hidden;
        const q = seedAt(s, u);
        return at(q.x, q.y + Math.sin(u * 9 + s.ph) * 0.03 * S, 0.9, s.spin * u + Math.sin(u * 7 + s.ph) * 14, 1 - seg(u, 0.75, 1));
      }),
    }));
    const puff = env.root.querySelector('[data-pet-prop="dandelion"] [data-pet-puff]');
    return {
      ms: MS,
      body: keys([
        [0, {}],
        [700, {}],
        [1150, { x: 5, r: 7, y: -2, sx: 1.06, sy: 1.06 }, ease.sine],
        [BLOW, { x: 8, r: 11, sx: 1.08, sy: 1.04 }, ease.out],
        [2300, { x: 9, r: 13, sx: 0.96, sy: 0.95 }, ease.lin],
        [2700, { x: 0, r: 0, sx: 1, sy: 1, y: 0 }, ease.settle],
        [MS, {}],
      ]),
      tracks: [
        {
          el: env.prop("dandelion"),
          frames: sample(MS, (t) => {
            if (t > 5000) return hidden;
            const grow = ease.settle(seg(t, 0, 650));
            const shrink = seg(t, 4500, 5000, ease.in);
            const sway = Math.sin(t / 380) * 3 + (t > BLOW && t < BLOW + 900 ? osc(t, BLOW, 900, 10, 2.2, 2) : 0);
            return at(center.x, center.y, 1, sway, 1 - seg(t, 4800, 5000), ` scale(1, ${grow * (1 - shrink)})`);
          }),
        },
        { el: puff, frames: sample(MS, (t) => ({ opacity: 1 - seg(t, BLOW, BLOW + 700), transform: `scale(${1 + seg(t, BLOW, BLOW + 700) * 0.3})` })) },
        ...seedTracks,
      ],
      cues: [
        { at: 0, still: true },
        { at: 500, face: "wide o", gaze: gazeAt(S, env.geometry, head.x, head.y) },
        { at: 1000, face: "closed blush" },
        { at: BLOW, face: "pucker blush" },
        ...followCues(env, 2200, 4600, (t) => seedAt(seeds[3], seg(t, seeds[3].t0, seeds[3].t0 + seeds[3].dur)), 160),
        { at: 2500, face: "smile blush" },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};

/**
 * Blows a big bubble, hops onto it and bounces: each landing sinks into the
 * bubble with it before it springs back up; the third landing pops it into
 * sparkles and the pet drops to the ground.
 */
export const bubbleTrampoline: PetScene = {
  id: "bubble-trampoline",
  label: "Bubble trampoline",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 6200;
    const R = 0.3 * S;
    const ground = (g.top + g.size * 0.98) * S;
    const B = { x: 0.5 * S + 0.74 * S, y: ground - R };
    const top = { x: B.x, y: B.y - R };
    // Landings on the bubble, then how long the pet rides it down and back up.
    const CONTACT = 200;
    const L1: PetLeg = { t0: 2250, t1: 2700, to: feetAt(S, g, top), h: 0.3 * S };
    const L2: PetLeg = { t0: 2700 + CONTACT, t1: 3380, to: feetAt(S, g, top), h: 0.42 * S };
    const L3: PetLeg = { t0: 3380 + CONTACT, t1: 4100, to: feetAt(S, g, top), h: 0.55 * S };
    const POP = 4100;
    const L4: PetLeg = { t0: POP + 60, t1: POP + 290, to: feetAt(S, g, { x: B.x, y: ground }), h: 0 };
    const L5: PetLeg = { t0: 4950, t1: 5550, to: { x: 0, y: 0 }, h: 0.3 * S };
    const hops = hopper({ x: 0, y: 0 }, [L1, L2, L3, L4, L5]);
    const squash = hopSquash([L1, L2, L3, L5]);
    /** How far the bubble is pressed (0..1 of its height) at t: under the pet, then a little wobble. */
    const press = (t: number) => {
      for (const tl of [L1.t1, L2.t1]) {
        if (t >= tl && t < tl + CONTACT) return 0.2 * Math.sin(Math.PI * ((t - tl) / CONTACT));
        if (t >= tl + CONTACT && t < tl + CONTACT + 300) return -0.05 * Math.sin(Math.PI * ((t - tl - CONTACT) / 300));
      }
      if (t >= L3.t1 - 40 && t < POP + 60) return 0.14 * seg(t, L3.t1 - 40, POP + 60);
      return 0;
    };
    // The pet rides the bubble's top down and up while they touch.
    const pos = (t: number) => {
      const p = hops(t);
      const touching = [L1.t1, L2.t1].some((tl) => t >= tl && t < tl + CONTACT);
      return touching ? { ...p, y: p.y + press(t) * 2 * R } : p;
    };
    const blow = keys([
      [0, {}],
      [400, { y: -3, sx: 1.06, sy: 1.05 }, ease.sine],
      [650, { sx: 1.09, sy: 1.03 }, ease.out],
      [1500, { sx: 0.97, sy: 0.97 }, ease.lin],
      [1800, { sx: 1, sy: 1, y: 0 }, ease.settle],
      [L4.t1, {}],
      [L4.t1 + 70, { sx: 1.16, sy: 0.84 }, ease.out],
      [L4.t1 + 520, { sx: 1, sy: 1 }, ease.settle],
      [MS, {}],
    ]);
    const mouth = (t: number) => bodyPoint(S, g, blow(t), 0.5, 0.67);
    // The bubble prop is 44% of the stage wide at scale 1.
    const unit = (2 * R) / (0.44 * S);
    return {
      ms: MS,
      body: (t) => addPose(addPose(blow(t), squash(t)), jelly(t, L4.t1 + 220, 700, 0.07)),
      shadow: groundShadow(hops),
      tracks: [
        travelTrack(env, MS, pos),
        {
          el: env.prop("bubble"),
          frames: sample(MS, (t) => {
            if (t < 650 || t > POP + 60) return hidden;
            if (t < 1500) {
              const r = R * seg(t, 650, 1500, ease.out);
              const m = mouth(t);
              return at(m.x + 0.8 * r, m.y + 0.6 * r, (2 * r) / (0.44 * S));
            }
            if (t < 2100) {
              const u = seg(t, 1500, 2100, ease.io);
              const m = mouth(1500);
              return at(lerp(m.x + 0.8 * R, B.x, u), lerp(m.y + 0.6 * R, B.y, u) - Math.sin(Math.PI * u) * 0.12 * S, unit);
            }
            // Pressed from the top, its bottom stays on the ground; it pops on the third landing.
            const v = press(t);
            const sy = 1 - v;
            const pop = seg(t, POP, POP + 60);
            const wob = Math.sin(t / 180) * 0.02;
            return at(B.x, B.y + R * (1 - sy), unit * (1 + pop * 0.25), 0, 1 - pop, ` scale(${1 + v * 0.7 + wob}, ${sy - wob})`);
          }),
        },
        {
          el: env.prop("twinkles"),
          frames: sample(MS, (t) => {
            if (t < POP || t > POP + 600) return hidden;
            const u = seg(t, POP, POP + 600, ease.out3);
            return at(B.x, B.y, 0.7 + u * 1.1, u * 30, 1 - seg(t, POP + 200, POP + 600));
          }),
        },
      ],
      cues: [
        { at: 0, still: true, face: "pucker blush" },
        { at: 1500, face: "wide", gaze: gazeAt(S, g, B.x, B.y) },
        { at: 2100, face: "squint tiny" },
        { at: L1.t1, face: "smile blush", gaze: [0, 0.4] },
        { at: POP, face: "wide O", fx: "sparkle", gaze: [0, 0] },
        { at: L4.t1, face: "closed" },
        { at: L4.t1 + 220, face: "smile blush" },
        { at: 5300, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};

/** A balloon floats up; it grabs the string, rides up a little, lets go and drops with a squash. */
export const balloonRide: PetScene = {
  id: "balloon-ride",
  label: "Balloon ride",
  make: (env) => {
    const S = env.S;
    const MS = 5600;
    const GRAB = 1650;
    const GO = 3300;
    const LAND = 3700;
    const L1: PetLeg = { t0: 1300, t1: GRAB, to: { x: -0.3 * S, y: 0 }, h: 0.16 * S };
    const L2: PetLeg = { t0: 4150, t1: 4750, to: { x: 0, y: 0 }, h: 0.22 * S };
    const hop = hopper({ x: 0, y: 0 }, [L1, L2]);
    const squash = hopSquash([L1, L2]);
    const LIFT = 0.55 * S;
    const trav = (t: number) => {
      const p = hop(t);
      if (t < GRAB || t > LAND + 400) return p;
      let y = 0;
      if (t < GO) y = -LIFT * seg(t, GRAB, GO - 300, ease.io);
      else if (t < LAND) y = -LIFT * (1 - seg(t, GO, LAND, ease.in));
      const sway = t < GO ? osc(t, GRAB, GO - GRAB, 0.06 * S, 0.9, 0.2) : 0;
      return { ...p, x: p.x + sway, y: p.y + y, arc: p.arc - y };
    };
    const mouth = (t: number) => {
      const p = trav(t);
      return { x: 0.5 * S + p.x, y: 0.61 * S + p.y };
    };
    // The balloon prop is anchored by its string's end (its bottom centre, its transform origin).
    const H = 0.9 * S;
    const end = (t: number) => {
      if (t < GRAB) {
        const u = seg(t, 0, GRAB, ease.out);
        const m = mouth(GRAB);
        return { x: lerp(0.5 * S - 1.0 * S, m.x, u) + Math.sin(t / 300) * 0.04 * S * (1 - u), y: lerp(1.3 * S, m.y, u) };
      }
      if (t < GO) return mouth(t);
      const u = seg(t, GO, GO + 1300, ease.in);
      const m = mouth(GO);
      return { x: m.x + u * 0.5 * S, y: m.y - u * 1.5 * S };
    };
    return {
      ms: MS,
      body: (t) =>
        addPose(
          keys([
            [0, {}],
            [GRAB, {}],
            [GRAB + 300, { sy: 1.06, sx: 0.96 }, ease.out],
            [GO, { sy: 1.06, sx: 0.96 }],
            [LAND - 60, { sy: 1.08, sx: 0.94 }, ease.in],
            [LAND + 70, { sy: 0.84, sx: 1.15 }, ease.out],
            [LAND + 500, { sy: 1, sx: 1 }, ease.settle],
            [MS, {}],
          ])(t),
          { ...squash(t), r: t > GRAB && t < GO ? osc(t, GRAB, GO - GRAB, 6, 0.9, 0.2) * -1.2 : 0 },
        ),
      shadow: (t) => {
        const p = trav(t);
        return { s: 1 - Math.min(0.5, p.arc * 0.005), o: 1 - Math.min(0.7, p.arc * 0.007), x: 0, ypx: p.arc };
      },
      tracks: [
        travelTrack(env, MS, (t) => ({ ...trav(t), s: 1 })),
        {
          el: env.prop("balloon"),
          frames: sample(MS, (t) => {
            if (t > GO + 1300) return hidden;
            const e = end(t);
            const held = seg(t, GRAB - 200, GRAB + 200, ease.io) * (1 - seg(t, GO, GO + 500));
            const lean = -26 * held + (t > GRAB && t < GO ? osc(t, GRAB, GO - GRAB, 7, 0.9, 0.2) : Math.sin(t / 420) * 4);
            return at(e.x, e.y - H / 2, 1, lean, t > GO ? 1 - seg(t, GO + 700, GO + 1300) : seg(t, 0, 250));
          }),
        },
      ],
      cues: [
        { at: 0, still: true },
        { at: 300, face: "wide o" },
        ...followCues(env, 300, GRAB - 200, (t) => {
          const e = end(t);
          const p = trav(t);
          return { x: e.x - p.x, y: e.y - H * 0.75 - p.y };
        }),
        { at: 1200, face: "squint" },
        { at: GRAB, face: "wide pucker blush", gaze: [-0.1, -0.7] },
        { at: GO, face: "wide o", gaze: [0.3, -0.9] },
        { at: LAND, face: "closed" },
        { at: LAND + 250, face: "smile blush", gaze: [0.35, -0.85] },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};
