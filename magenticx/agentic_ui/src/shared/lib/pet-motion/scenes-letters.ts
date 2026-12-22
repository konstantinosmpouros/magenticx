/**
 * Letter games with the greeting's headline: tipping its first letter over
 * and pushing it back up, and juggling its full stop (or, when it has none,
 * its last letter). Only the characters'
 * transforms move (SplitText's `[data-split-char]` spans, whose text and
 * aria-label stay untouched), and every inline style a scene borrows is put
 * back when it ends or is cancelled, so the headline always ends exactly as
 * it started. Skipped without a headline.
 */
import type { PetKey, PetLeg, PetPoint, PetScene } from "@/shared/lib/types/petMotion";

import { addPose, bodyPoint, ease, feetAt, gazeAt, hopSquash, hopper, keys, lerp, osc, sample, seg } from "./math";
import { borrowStyles, box, capLine, followCues, groundShadow, headlineChars, travelTrack, unclipHeadline, visibleBetween } from "./scene-kit";

/** Hops onto the first word; its first letter wobbles and tips over; the pet pushes it back up. */
export const tipLetter: PetScene = {
  id: "tip-letter",
  label: "Tip a letter",
  make: (env) => {
    const chars = headlineChars(env);
    const el = chars[0];
    if (!el) return null;
    const S = env.S;
    const g = env.geometry;
    const MS = 4800;
    const line = capLine(env, chars);
    const b = box(env, el);
    const word = el.parentElement ? [...el.parentElement.querySelectorAll<HTMLElement>("[data-split-char]")] : [el];
    const restore = borrowStyles([[el, { transformOrigin: "0% 82%" }], ...unclipHeadline(env, el)]);
    const L1: PetLeg = { t0: 350, t1: 900, to: feetAt(S, g, { x: b.cx + 0.24 * S, y: line.stand }), h: 0.42 * S };
    const L2: PetLeg = { t0: 3350, t1: 4050, to: { x: 0, y: 0 }, h: 0.45 * S };
    const pos = hopper({ x: 0, y: 0 }, [L1, L2]);
    const squash = hopSquash([L1, L2]);
    // The letter: a wobble, a fall to the left onto its side, a little bounce, pushed back up with a spring.
    const rot = (t: number) => {
      if (t < 950) return 0;
      if (t < 1450) return osc(t, 950, 500, 11, 3.2, 1.2);
      if (t < 1760) return -90 * seg(t, 1450, 1760, ease.in);
      if (t < 2550) return -90 + Math.abs(osc(t, 1760, 400, 9, 3, 2));
      return -90 + 90 * ease.settle(seg(t, 2550, 3150));
    };
    return {
      ms: MS,
      cleanup: restore,
      body: (t) =>
        addPose(
          keys([
            [0, {}],
            [1500, {}],
            [1800, { r: -9, x: -3, y: 1 }, ease.out3],
            [2250, { r: -9, x: -3 }],
            [2400, { r: -4 }, ease.out],
            [2550, { r: -20, x: -6, sx: 1.06, sy: 0.95 }, ease.out3],
            [2950, { r: -20, x: -6 }],
            [3200, { r: 0, x: 0, sx: 1, sy: 1, y: 0 }, ease.settle],
            [MS, {}],
          ])(t),
          squash(t),
        ),
      shadow: groundShadow(pos, (t) => visibleBetween(t, 380, 4050)),
      tracks: [
        travelTrack(env, MS, (t) => ({ ...pos(t), s: 1 })),
        ...word.map((w, i) => ({
          el: w,
          frames: sample(MS, (t) => {
            const dip = t >= 900 && t < 1250 ? Math.sin(Math.PI * seg(t, 900 + i * 30, 1250)) * 3 : 0;
            return { transform: `translateY(${dip}px) rotate(${w === el ? rot(t) : 0}deg)` };
          }),
        })),
      ],
      cues: [
        { at: 0, face: "tiny", gaze: gazeAt(S, g, b.cx, b.cy) },
        { at: 900, face: "smile", gaze: [-0.4, 0.8] },
        { at: 1450, face: "wide o" },
        { at: 1800, face: "wide O", gaze: [-0.8, 0.7] },
        { at: 2250, blink: true },
        { at: 2340, blink: false, face: "squint" },
        { at: 3150, face: "smile blush", fx: "sparkle", gaze: [0, 0] },
        { at: 4300, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

/** Catches the headline's full stop (or its last letter), keeps it up on its head four times, heads it back into place. */
export const juggleStop: PetScene = {
  id: "juggle-stop",
  label: "Juggle the full stop",
  make: (env) => {
    const chars = headlineChars(env);
    const el = chars[chars.length - 1];
    if (!el) return null;
    const isStop = el.textContent === ".";
    const S = env.S;
    const g = env.geometry;
    const MS = 4200;
    const word = el.parentElement ? [...el.parentElement.querySelectorAll<HTMLElement>("[data-split-char]")] : [el];
    const r = el.getBoundingClientRect();
    const home = env.toStage(r.left + r.width / 2, r.bottom - (isStop ? 0.28 : 0.5) * r.height);
    // It flies over the pet: lifted above the stage while it plays.
    const restore = borrowStyles([[el, { transformOrigin: "50% 80%", position: "relative", zIndex: "4" }], ...unclipHeadline(env, el)]);
    const BOPS = [1100, 1560, 2020, 2480];
    const HOME_AT = 3200;
    const k: PetKey[] = [[0, {}], [BOPS[0] - 300, {}]];
    for (const tb of BOPS) {
      k.push([tb - 110, { y: 1.5, sx: 1.04, sy: 0.96 }, ease.sine]);
      k.push([tb, { y: -5, sx: 0.97, sy: 1.04 }, ease.out]);
      k.push([tb + 200, { y: 0, sx: 1, sy: 1 }, ease.sine]);
    }
    k.push([MS, {}]);
    const body = keys(k);
    const head = (t: number) => bodyPoint(S, g, body(t), 0.5, 0.02);
    const arc = (a: PetPoint, b: PetPoint, u: number, h: number) => ({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) - h * 4 * u * (1 - u) });
    const where = (t: number): PetPoint => {
      if (t < 600) return { x: home.x, y: home.y - Math.abs(osc(t, 250, 350, 4, 4, 1)) };
      if (t < BOPS[0]) return arc(home, head(BOPS[0]), seg(t, 600, BOPS[0]), 0.55 * S);
      for (let i = 0; i < BOPS.length - 1; i++) {
        if (t < BOPS[i + 1]) return arc(head(BOPS[i]), head(BOPS[i + 1]), seg(t, BOPS[i], BOPS[i + 1]), [0.45, 0.6, 0.45][i] * S);
      }
      if (t < HOME_AT) return arc(head(BOPS[BOPS.length - 1]), home, seg(t, BOPS[BOPS.length - 1], HOME_AT), 0.5 * S);
      return home;
    };
    // A full stop is tiny: it grows into a ball while it is up with the pet. A letter only a little.
    const big = (t: number) => 1 + (isStop ? 1.6 : 0.35) * (t < 600 ? 0 : t < BOPS[0] ? seg(t, 600, BOPS[0], ease.out) : t < 2480 ? 1 : 1 - seg(t, 2480, HOME_AT, ease.in));
    return {
      ms: MS,
      cleanup: restore,
      body,
      drag: 0.2,
      tracks: [
        {
          el,
          frames: sample(MS, (t) => {
            const p = where(t);
            const u = seg(t, HOME_AT, HOME_AT + 500);
            const squash = t >= HOME_AT ? Math.exp(-5 * u) * Math.cos(Math.PI * 3.5 * u) : 0;
            return { transform: `translate(${p.x - home.x}px, ${p.y - home.y}px) scale(${big(t) * (1 + squash * 0.3)}, ${big(t) * (1 - squash * 0.35)})` };
          }),
        },
        ...word
          .filter((l) => l !== el)
          .map((l, i, rest) => ({
            el: l,
            frames: sample(MS, (t) => {
              const d = rest.length - i;
              const t0 = HOME_AT + d * 50;
              const u = seg(t, t0, t0 + 280);
              return { transform: `translateY(${t >= t0 && u < 1 ? -Math.sin(Math.PI * u) * Math.max(1, 6 - d) : 0}px)` };
            }),
          })),
      ],
      cues: [
        { at: 0, still: true, face: "tiny" },
        ...followCues(env, 0, HOME_AT, (t) => {
          const p = where(t);
          return { x: p.x, y: p.y - 0.05 * S };
        }),
        { at: 500, face: "wide o" },
        { at: BOPS[0], face: "wide tiny" },
        { at: 2480, face: "squint tiny" },
        { at: HOME_AT, face: "smile blush", fx: "sparkle" },
        { at: 4000, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};
