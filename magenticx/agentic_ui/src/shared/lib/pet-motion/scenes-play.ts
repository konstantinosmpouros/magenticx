/**
 * More scenes with little objects: juggling sparkles, an idea, a firefly that
 * makes it sneeze and a letter that arrives as a paper plane. Like
 * scenes-objects.ts: laid out against the live stage, about 4-7 s, and the
 * props are hidden again when a scene ends.
 */
import type { PetCue, PetKey, PetPoint, PetPose, PetScene } from "@/shared/lib/types/petMotion";

import { REST, addPose, bodyPoint, clamp, ease, gazeAt, jelly, keys, lerp, sample, seg } from "./math";
import { at, followCues, hidden } from "./scene-kit";

/** How many sparkles it juggles (the props layer draws them, shared/ui/pet-props.tsx). */
export const PET_SPARKS = 3;

/** Keeps three sparkles up with its head; the last one goes high and bonks it. */
export const juggleSparkles: PetScene = {
  id: "juggle-sparkles",
  label: "Juggle sparkles",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const FIRST = 900;
    const BEAT = 380;
    const FLIGHT = BEAT * PET_SPARKS;
    const BOPS = 9;
    const LAST = FIRST + (BOPS - 1) * BEAT;
    const BONK = LAST + 1500;
    const MS = BONK + 650;
    const k: PetKey[] = [[0, {}], [FIRST - 300, {}]];
    for (let i = 0; i < BOPS; i++) {
      const tb = FIRST + i * BEAT;
      k.push([tb - 110, { y: 1.5, sx: 1.04, sy: 0.96 }, ease.sine]);
      k.push([tb, { y: -5, sx: 0.97, sy: 1.04 }, ease.out]);
      k.push([tb + 190, { y: 0, sx: 1, sy: 1 }, ease.sine]);
    }
    k.push([LAST + 700, { r: -3 }, ease.sine], [BONK - 80, { r: 0 }, ease.sine]);
    k.push([BONK, { y: 2, sx: 1.12, sy: 0.86 }, ease.out]);
    k.push([MS, { y: 0, sx: 1, sy: 1, r: 0 }, ease.settle]);
    const body = keys(k);
    const head = (t: number) => bodyPoint(S, g, body(t), 0.5, 0.04);
    const H = 0.62 * S;

    // Each sparkle's flights: launch, landing, height, sideways bow. The first drops in from above.
    const flights = Array.from({ length: PET_SPARKS }, (_, j) => {
      const list = [{ t0: FIRST + j * BEAT - FLIGHT / 2, t1: FIRST + j * BEAT, h: H, dx: 0 }];
      for (let b = j; b < BOPS; b += PET_SPARKS) {
        const t0 = FIRST + b * BEAT;
        const isLast = b === BOPS - 1;
        list.push({ t0, t1: isLast ? BONK : t0 + FLIGHT, h: isLast ? 1.05 * S : H, dx: isLast ? 0 : (b % 2 ? 1 : -1) * 0.34 * S });
      }
      return list;
    });
    const where = (j: number, t: number) => {
      const f = flights[j].find((x) => t >= x.t0 && t <= x.t1);
      if (!f) return null;
      const u = (t - f.t0) / (f.t1 - f.t0);
      const b = head(f.t1);
      const dropsIn = f.t0 < FIRST;
      const a = dropsIn ? { x: b.x + 0.02 * S * (j - 1), y: b.y - f.h } : head(f.t0);
      return {
        x: lerp(a.x, b.x, u) + (dropsIn ? 0 : Math.sin(Math.PI * u) * f.dx),
        y: dropsIn ? lerp(a.y, b.y, u * u) : lerp(a.y, b.y, u) - f.h * 4 * u * (1 - u),
        u,
        dropsIn,
        // The first two are let go near the end; only the last goes high.
        leaving: j < PET_SPARKS - 1 && f.t1 > LAST && !dropsIn,
        t0: f.t0,
      };
    };
    const bonked = head(BONK);
    return {
      ms: MS,
      body,
      drag: 0.2,
      glow: (t) => (t > BONK ? 1 - seg(t, BONK, MS) : 0),
      tracks: [
        ...flights.map((_, j) => ({
          el: env.prop(`spark-${j}`),
          frames: sample(MS, (t) => {
            const w = where(j, t);
            if (!w) {
              if (j !== PET_SPARKS - 1 || t < BONK || t > BONK + 380) return hidden;
              const u = seg(t, BONK, BONK + 380, ease.out3);
              return at(bonked.x, bonked.y, 1 + u * 1.6, 0, 1 - u);
            }
            const gone = w.leaving ? seg(w.u, 0.35, 0.6) : 0;
            return at(w.x, w.y, 1 + gone * 0.8, w.u * 300 * (j === 1 ? -1 : 1), w.dropsIn ? seg(t, w.t0, w.t0 + 250) : 1 - gone);
          }),
        })),
        {
          el: env.prop("twinkles"),
          frames: sample(MS, (t) => {
            if (t < BONK) return hidden;
            const u = seg(t, BONK, MS, ease.out3);
            return at(bonked.x, bonked.y - 0.05 * S, 0.6 + u * 0.9, u * 40, 1 - seg(t, BONK + 250, MS));
          }),
        },
      ],
      cues: [
        { at: 0, still: true, face: "wide" },
        { at: FIRST, face: "tiny" },
        ...followCues(env, 300, BONK, (t) => {
          const j = t > LAST ? PET_SPARKS - 1 : Math.max(0, Math.ceil((t - FIRST) / BEAT)) % PET_SPARKS;
          return where(j, t) ?? head(t);
        }),
        { at: LAST + 300, face: "wide o" },
        { at: BONK, face: "closed", fx: "sparkle", gaze: [0, 0] },
        { at: BONK + 220, face: "smile blush" },
        { at: MS - 20, face: "base", fx: "base", gaze: "base", still: "base" },
      ],
    };
  },
};

/** Thinks, then a light bulb pops up over its head and it lights up too. */
export const idea: PetScene = {
  id: "idea",
  label: "Idea!",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 3900;
    const DING = 1500;
    const top = bodyPoint(S, g, REST, 0.5, 0);
    const spot = { x: top.x, y: top.y - 0.3 * S };
    return {
      ms: MS,
      body: keys([
        [0, {}],
        [700, { r: -3 }, ease.sine],
        [1350, { r: 2 }, ease.sine],
        [DING, { r: 0, sx: 1.07, sy: 0.92, y: 1 }, ease.out],
        [DING + 170, { y: -13, sx: 0.9, sy: 1.12 }, ease.out3],
        [DING + 600, { y: 0, sx: 1, sy: 1 }, ease.settle],
        [MS, {}],
      ]),
      glow: (t) => (t < DING ? 0 : 0.8 * (1 - seg(t, DING + 400, MS))),
      tracks: [
        {
          el: env.prop("bulb"),
          frames: sample(MS, (t) => {
            if (t < DING + 40) return hidden;
            const pop = seg(t, DING + 40, DING + 240, ease.out3);
            const s = t < DING + 240 ? pop * 1.18 : 1.18 - 0.18 * ease.settle(seg(t, DING + 240, DING + 700));
            const up = seg(t, 2700, MS, ease.in);
            return at(spot.x, spot.y - up * 0.18 * S + Math.sin(t / 260) * 1.5, s * (1 - up * 0.25), Math.sin(t / 180) * 4 * (1 - pop * 0.5), 1 - up);
          }),
        },
      ],
      cues: [
        { at: 0, state: "thinking" },
        { at: DING, state: "idle", face: "wide O", gaze: [0, -0.2] },
        { at: DING + 220, gaze: gazeAt(S, g, spot.x, spot.y) },
        { at: DING + 380, face: "smile blush", fx: "sparkle" },
        { at: 3100, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base", state: "base" },
      ],
    };
  },
};

/** A firefly circles it and lands on its head: cross-eyed, a tickle, a sneeze that blows it away. */
export const firefly: PetScene = {
  id: "firefly",
  label: "Firefly sneeze",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 5500;
    const LAND = 2400;
    const CHOO = 3950;
    const pose = keys([
      [0, {}],
      [3300, {}],
      [3520, { r: -6, y: -2, sy: 1.05, sx: 0.97 }, ease.out],
      [3620, { r: -3, y: -1, sy: 1.02, sx: 0.99 }, ease.sine],
      [3880, { r: -10, y: -3, sy: 1.08, sx: 0.95 }, ease.out],
      [CHOO + 60, { r: 11, y: 3, sy: 0.88, sx: 1.12 }, ease.out5],
      [4450, { r: 0, y: 0, sy: 1, sx: 1 }, ease.settle],
      [MS, {}],
    ]);
    const body = (t: number): PetPose => addPose(pose(t), jelly(t, 4600, 800, 0.07));
    const landing = { x: 0.5 * S, y: 0.08 * S };
    // A figure of eight around the head.
    const loop = (t: number): PetPoint => {
      const w = ((t - 500) / 1000) * Math.PI * 1.6;
      return { x: 0.5 * S + Math.sin(w) * 0.62 * S, y: 0.07 * S + Math.sin(2 * w) * 0.22 * S };
    };
    const fly = (t: number): PetPoint => {
      if (t < 500) {
        const u = seg(t, 0, 500, ease.out);
        const l = loop(500);
        return { x: lerp(-0.8 * S, l.x, u), y: lerp(-0.25 * S, l.y, u) };
      }
      if (t < 2000) return loop(t);
      if (t < LAND) {
        const u = seg(t, 2000, LAND, ease.out3);
        const l = loop(2000);
        return { x: lerp(l.x, landing.x, u), y: lerp(l.y, landing.y, u) - Math.sin(Math.PI * u) * 0.12 * S };
      }
      const h = bodyPoint(S, g, body(Math.min(t, CHOO)), 0.5, -0.02);
      if (t < CHOO) return { x: h.x, y: h.y - 0.04 * S + Math.sin(t / 160) * 0.6 };
      const u = seg(t, CHOO, CHOO + 900, ease.out);
      return { x: h.x + u * 1.3 * S, y: h.y - u * 0.9 * S + Math.sin(u * 10) * 0.05 * S };
    };
    return {
      ms: MS,
      body,
      drag: 0.25,
      tracks: [
        {
          el: env.prop("firefly"),
          frames: sample(MS, (t) => {
            const p = fly(t);
            const flying = t < LAND || t > CHOO;
            const tilt = flying ? clamp((fly(t + 40).x - p.x) * 4, -30, 30) : 0;
            return at(p.x, p.y, 1, tilt + (t > CHOO ? (t - CHOO) * 0.6 : 0), t > CHOO + 500 ? 1 - seg(t, CHOO + 500, CHOO + 900) : seg(t, 0, 200));
          }),
        },
        {
          el: env.prop("twinkles"),
          frames: sample(MS, (t) => {
            if (t < CHOO || t > CHOO + 600) return hidden;
            const u = seg(t, CHOO, CHOO + 600, ease.out3);
            return at(landing.x, landing.y, 0.35 + u * 0.6, 0, 1 - u);
          }),
        },
      ],
      cues: [
        { at: 0, still: true, face: "wide" },
        ...followCues(env, 0, LAND - 100, fly),
        { at: LAND - 100, face: "cross", gaze: [0, -0.7] },
        { at: 3300, face: "cross o" },
        { at: 3620, face: "cross" },
        { at: 3700, face: "squint O" },
        { at: CHOO, face: "closed O" },
        { at: CHOO + 300, face: "wide o", gaze: [0.6, -0.6] },
        { at: 4450, blink: true },
        { at: 4540, blink: false, face: "smile blush" },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};

/** A paper plane loops in and lands: it opens it, reads it line by line, smiles, and throws it on. */
export const paperPlane: PetScene = {
  id: "paper-plane",
  label: "Paper plane",
  make: (env) => {
    const S = env.S;
    const g = env.geometry;
    const MS = 5600;
    const CATCH = 2100;
    const TOSS = 4250;
    const R = 0.32 * S;
    const centre = { x: 1.25 * S, y: -0.02 * S };
    const bottom = { x: centre.x, y: centre.y + R };
    const front = { x: 0.52 * S, y: 0.66 * S };
    const held = { x: front.x + 0.12 * S, y: front.y };
    const path = (t: number): PetPoint => {
      if (t < 500) {
        const u = seg(t, 0, 500);
        return { x: lerp(2.3 * S, bottom.x, u), y: lerp(bottom.y + 0.1 * S, bottom.y, u) };
      }
      if (t < 1450) {
        const a = Math.PI / 2 + seg(t, 500, 1450, ease.sine) * Math.PI * 2;
        return { x: centre.x + Math.cos(a) * R, y: centre.y + Math.sin(a) * R };
      }
      if (t < CATCH) {
        const u = seg(t, 1450, CATCH, ease.out);
        return { x: lerp(bottom.x, held.x, u), y: lerp(bottom.y, held.y, u) - Math.sin(Math.PI * u) * 0.06 * S };
      }
      if (t < TOSS) return held;
      const u = seg(t, TOSS, TOSS + 900, ease.in);
      return { x: held.x + u * 1.5 * S, y: held.y - u * 1.1 * S - Math.sin(u * Math.PI) * 0.15 * S };
    };
    // It reads the note's three lines, left to right.
    const reading: PetCue[] = [
      [0.42, 0.27],
      [0.55, 0.27],
      [0.68, 0],
    ].flatMap(([y, end], i) => {
      const t0 = CATCH + 650 + i * 520;
      return [
        { at: t0, gaze: [-0.45, y] as [number, number] },
        { at: t0 + 380, gaze: [end, y] as [number, number] },
      ];
    });
    return {
      ms: MS,
      body: keys([
        [0, {}],
        [1850, {}],
        [2000, { y: 1, sx: 1.05, sy: 0.95, r: 3 }, ease.out],
        [CATCH, { sx: 1.08, sy: 0.92 }, ease.out],
        [2450, { sx: 1, sy: 1, r: 0, y: 1.5 }, ease.settle],
        [3700, { y: 1.5 }],
        [3800, { y: -3, sx: 0.96, sy: 1.05 }, ease.out],
        [4050, { y: 0, sx: 1, sy: 1 }, ease.settle],
        [TOSS - 120, { r: -4, sx: 1.04, sy: 0.96 }, ease.out],
        [TOSS + 60, { r: 8, y: -4, sx: 0.95, sy: 1.06 }, ease.out3],
        [4800, { r: 0, y: 0, sx: 1, sy: 1 }, ease.settle],
        [MS, {}],
      ]),
      tracks: [
        {
          el: env.prop("plane"),
          frames: sample(MS, (t) => {
            // Unfolded into the note meanwhile.
            if ((t > CATCH + 150 && t < 3950) || t > TOSS + 900) return hidden;
            const p = path(t);
            const q = path(t + 30);
            const angle = t >= CATCH && t < TOSS ? 180 : (Math.atan2(q.y - p.y, q.x - p.x) * 180) / Math.PI;
            const o = t < CATCH + 150 ? seg(t, 0, 200) * (1 - seg(t, CATCH, CATCH + 150)) : t < TOSS ? seg(t, 3950, 4100) : 1 - seg(t, TOSS + 600, TOSS + 900);
            return at(p.x, p.y, t < TOSS && t > 3950 ? 0.85 : 1, angle, o);
          }),
        },
        {
          el: env.prop("note"),
          frames: sample(MS, (t) => {
            if (t < CATCH + 100 || t > 4050) return hidden;
            const open = ease.settle(seg(t, CATCH + 100, CATCH + 600));
            const close = seg(t, 3850, 4050, ease.in);
            const unfold = ` scale(${lerp(0.4, 1, open) * (1 - close * 0.6)}, ${lerp(0.1, 1, open) * (1 - close * 0.85)})`;
            return at(front.x, front.y + 0.1 * S, 1, -3 + Math.sin(t / 500) * 1.5, 1 - close, unfold);
          }),
        },
      ],
      cues: [
        { at: 0, face: "wide" },
        ...followCues(env, 0, CATCH, path),
        { at: CATCH, face: "wide o" },
        { at: CATCH + 400, face: "wide" },
        ...reading,
        { at: 3700, face: "smile blush", fx: "sparkle", gaze: [0, 0] },
        { at: TOSS, face: "smile", gaze: gazeAt(S, g, 2 * S, -0.4 * S) },
        { at: 4700, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};
