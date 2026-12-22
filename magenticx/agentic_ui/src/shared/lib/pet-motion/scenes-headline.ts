/**
 * Scenes around the greeting's headline: peeking over it, hiding behind one
 * of its words until the pointer finds it, hopping along its words, and
 * playing with one of its letters. The pet "goes behind" the headline by
 * being clipped at the letters' cap line. Only the characters' transforms
 * move and every borrowed style is returned, so the headline ends exactly as
 * it started. A headline on two lines is played on its first one. All are
 * skipped without a headline.
 */
import type { PetCue, PetLeg, PetPoint, PetPose, PetScene } from "@/shared/lib/types/petMotion";

import { REST, addPose, bodyPoint, clamp, ease, feetAt, gazeAt, hopSquash, hopper, jelly, keys, lerp, osc, sample, seg } from "./math";
import { pointerNow } from "./pointer";
import { borrowStyles, box, clipBelow, followCues, groundShadow, headlineTopLine, travelTrack, unclipHeadline, visibleBetween } from "./scene-kit";

/** Dives behind the headline, slides along hidden (the letters ripple), peeks out at the far end and hops home. */
export const peekHeadline: PetScene = {
  id: "peek-headline",
  label: "Peek over the headline",
  make: (env) => {
    const line = headlineTopLine(env);
    if (!line) return null;
    const S = env.S;
    const g = env.geometry;
    const MS = 5000;
    // Kept on the page: on a phone the headline can reach the screen's edges.
    const min = env.toStage(0, 0).x + 0.4 * S;
    const max = env.toStage(window.innerWidth, 0).x - 0.4 * S;
    const left = clamp(Math.min(...line.boxes.map((b) => b.left)) - 0.06 * S, min, max);
    const right = clamp(Math.max(...line.boxes.map((b) => b.right)) + 0.06 * S, min, max);
    const L1: PetLeg = { t0: 380, t1: 1000, to: feetAt(S, g, { x: left, y: line.y + 0.8 * S }), h: 0.5 * S };
    const L2: PetLeg = { t0: 1000, t1: 1900, to: feetAt(S, g, { x: right, y: line.y + 0.8 * S }), h: 0 };
    const L3: PetLeg = { t0: 1900, t1: 2250, to: feetAt(S, g, { x: right, y: line.y + 0.28 * S }), h: 0 };
    const L4: PetLeg = { t0: 3200, t1: 3520, to: feetAt(S, g, { x: right, y: line.stand }), h: 0.32 * S };
    const L5: PetLeg = { t0: 3700, t1: 4450, to: { x: 0, y: 0 }, h: 0.45 * S };
    const pos = hopper({ x: 0, y: 0 }, [L1, L2, L3, L4, L5]);
    const squash = hopSquash([L1, L4, L5]);
    return {
      ms: MS,
      body: (t) =>
        addPose(keys([[0, {}], [1900, {}], [2250, { sy: 1.04, sx: 0.97 }, ease.out], [2600, { sy: 1, sx: 1 }, ease.settle], [MS, {}]])(t), squash(t)),
      glow: (t) => -(seg(t, 650, 850) - seg(t, 3300, 3500)),
      shadow: groundShadow(pos, (t) => visibleBetween(t, 400, 4450)),
      tracks: [
        travelTrack(env, MS, pos),
        clipBelow(env, line.y),
        // The letters ripple as it passes underneath, hidden.
        ...line.chars.map((el, i) => ({
          el,
          frames: sample(MS, (t) => {
            if (t < 1000 || t > 1950) return { transform: "translateY(0)" };
            const d = Math.abs(pos(t).x + 0.5 * S - line.boxes[i].cx) / (0.22 * S);
            return { transform: `translateY(${d < 1 ? -Math.cos((d * Math.PI) / 2) * 3 : 0}px)` };
          }),
        })),
      ],
      cues: [
        { at: 0, face: "squint tiny", gaze: gazeAt(S, g, left, line.y) },
        { at: 700, face: "closed" },
        { at: 2250, face: "wide", gaze: [-0.95, 0.05] },
        { at: 2650, blink: true },
        { at: 2740, blink: false, gaze: [0, -0.35], face: "wide o" },
        { at: 3200, face: "smile blush", fx: "sparkle", gaze: [0, 0] },
        { at: 4300, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

// Which word hides it next, so it is not the same one every time.
let seekTurn = 0;

/** Hides behind a word, whose letters jiggle to give it away; found by the pointer (or after a while), it pops up laughing. */
export const hideAndSeek: PetScene = {
  id: "hide-seek",
  label: "Hide & seek",
  make: (env) => {
    const line = headlineTopLine(env);
    const words = line?.words.filter((w) => (w.textContent ?? "").trim().length > 1) ?? [];
    if (!line || !words.length) return null;
    const S = env.S;
    const g = env.geometry;
    const MS = 3900;
    const word = words[seekTurn++ % words.length];
    const wb = box(env, word);
    const L1: PetLeg = { t0: 350, t1: 1000, to: feetAt(S, g, { x: wb.cx, y: line.y + 0.8 * S }), h: 0.5 * S };
    const L2: PetLeg = { t0: 1300, t1: 1620, to: feetAt(S, g, { x: wb.cx, y: line.stand }), h: 0.3 * S };
    const L3: PetLeg = { t0: 2550, t1: 3300, to: { x: 0, y: 0 }, h: 0.5 * S };
    const pos = hopper({ x: 0, y: 0 }, [L1, L2, L3]);
    const squash = hopSquash([L1, L2, L3]);
    const letters = [...word.querySelectorAll<HTMLElement>("[data-split-char]")];
    let hint: Animation[] = [];
    return {
      ms: MS,
      body: (t) => addPose(addPose(REST, squash(t)), jelly(t, 1700, 800, 0.09)),
      glow: (t) => -(seg(t, 650, 850) - seg(t, 1350, 1550)),
      shadow: groundShadow(pos, (t) => visibleBetween(t, 380, 3300)),
      tracks: [travelTrack(env, MS, pos), clipBelow(env, line.y)],
      holds: [
        {
          at: 1250,
          max: 3400,
          until: () => {
            const p = pointerNow();
            const r = word.getBoundingClientRect();
            return p.x > r.left - 14 && p.x < r.right + 14 && p.y > r.top - 14 && p.y < r.bottom + 14;
          },
          start: () => {
            hint = letters.map((l, i) =>
              l.animate(
                [
                  { transform: "translateY(0)", offset: 0 },
                  { transform: "translateY(0)", offset: Math.min(0.9, 0.62 + i * 0.02) },
                  { transform: "translateY(-3px) rotate(-4deg)", offset: Math.min(0.95, 0.7 + i * 0.02) },
                  { transform: "translateY(0)", offset: 1 },
                ],
                { duration: 1400, iterations: Infinity },
              ),
            );
          },
          stop: () => {
            hint.forEach((a) => a.cancel());
            hint = [];
          },
        },
      ],
      cues: [
        { at: 0, face: "squint tiny", gaze: gazeAt(S, g, wb.cx, wb.cy) },
        { at: 700, face: "closed" },
        { at: 1300, face: "smile blush", fx: "sparkle", gaze: [0, -0.2] },
        { at: 2400, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base" },
      ],
    };
  },
};

/** Hops from word to word; each word's letters dip under the landing. */
export const hopWords: PetScene = {
  id: "hop-words",
  label: "Hop along the words",
  make: (env) => {
    const line = headlineTopLine(env);
    if (!line) return null;
    const S = env.S;
    const g = env.geometry;
    const boxes = line.words.map((w) => box(env, w));
    const legs: PetLeg[] = [];
    let at = 350;
    boxes.forEach((b, i) => {
      const d = i === 0 ? 520 : 400;
      legs.push({ t0: at, t1: at + d, to: feetAt(S, g, { x: b.cx, y: line.stand }), h: (i === 0 ? 0.42 : 0.26) * S });
      at += d + 40;
    });
    const back: PetLeg = { t0: at + 120, t1: at + 870, to: { x: 0, y: 0 }, h: 0.45 * S };
    const hops = [...legs, back];
    const MS = back.t1 + 650;
    const pos = hopper({ x: 0, y: 0 }, hops);
    const squash = hopSquash(hops);
    const cues: PetCue[] = [{ at: 0, face: "wide", gaze: gazeAt(S, g, boxes[0].cx, boxes[0].cy) }];
    legs.forEach((l, i) => {
      cues.push({ at: l.t0, face: "smile" });
      if (boxes[i + 1]) cues.push({ at: l.t1 + 10, face: "wide tiny", gaze: [0.6, 0.55] });
    });
    cues.push(
      { at: back.t0, face: "smile blush", gaze: [0, 0] },
      { at: back.t1, fx: "sparkle" },
      { at: MS - 200, fx: "base" },
      { at: MS - 20, face: "base", gaze: "base" },
    );
    return {
      ms: MS,
      body: (t) => addPose(REST, squash(t)),
      shadow: groundShadow(pos, (t) => visibleBetween(t, 380, back.t1)),
      tracks: [
        travelTrack(env, MS, (t) => ({ ...pos(t), s: 1 })),
        ...line.words.flatMap((w, i) => {
          const letters = [...w.querySelectorAll<HTMLElement>("[data-split-char]")];
          const mid = (letters.length - 1) / 2;
          return letters.map((el, j) => {
            const land = legs[i].t1 + Math.abs(j - mid) * 35;
            return {
              el,
              frames: sample(MS, (t) => {
                const u = seg(t, land, land + 420);
                const d = t >= land && u < 1 ? 4.5 * Math.exp(-4 * u) * Math.cos(2.5 * Math.PI * u) : 0;
                return { transform: `translateY(${d}px)` };
              }),
            };
          });
        }),
      ],
      cues,
    };
  },
};

/** The letter it plays with: an "i" (it looks like a toy) nearest the end, else the last word's first letter. */
function toyLetter(chars: HTMLElement[], words: HTMLElement[]): HTMLElement | null {
  const i = chars.filter((c) => /^[iíïιίϊΐ]$/i.test(c.textContent ?? "")).at(-1);
  if (i) return i;
  const word = words.filter((w) => (w.textContent ?? "").length > 2).at(-1);
  return word?.querySelector<HTMLElement>("[data-split-char]") ?? null;
}

/** Calls a letter over, wears it on its head while it sways, and flicks it back into its word. */
export const letterPlay: PetScene = {
  id: "letter-play",
  label: "Letter play",
  make: (env) => {
    const line = headlineTopLine(env);
    const el = line && toyLetter(line.chars, line.words);
    if (!el) return null;
    const S = env.S;
    const g = env.geometry;
    const MS = 5300;
    const word = el.parentElement ? [...el.parentElement.querySelectorAll<HTMLElement>("[data-split-char]")] : [el];
    const r = el.getBoundingClientRect();
    // The glyph's baseline, not the box's bottom (the box holds the descender room).
    const home = env.toStage(r.left + r.width / 2, r.bottom - 0.2 * r.height);
    // It flies over the pet: lifted above the stage while it plays.
    const restore = borrowStyles([[el, { transformOrigin: "50% 80%", position: "relative", zIndex: "4" }], ...unclipHeadline(env, el)]);
    const side = Math.sign(home.x - 0.5 * S) || 1;
    const UP = 1350;
    const FLICK = 3300;
    const DOWN = 3950;
    const pose = keys([
      [0, {}],
      [650, { y: 3, x: side * 4, r: side * 7, sx: 1.02, sy: 0.98 }, ease.out3],
      [1050, { y: 3, x: side * 4, r: side * 7 }],
      [1250, { y: 0, x: 0, r: 0, sx: 1.04, sy: 0.96 }, ease.out],
      [UP, { sx: 1, sy: 1 }],
      [UP + 90, { y: 2, sx: 1.1, sy: 0.9 }, ease.out],
      [1800, { y: 0, sx: 1, sy: 1 }, ease.settle],
      [3000, {}],
      [3130, { y: 2, sx: 1.08, sy: 0.92 }, ease.out],
      [FLICK, { y: -9, sx: 0.93, sy: 1.08, r: -side * 4 }, ease.out3],
      [3700, { y: 0, sx: 1, sy: 1, r: 0 }, ease.settle],
      [MS, {}],
    ]);
    const body = (t: number): PetPose => {
      const sway = osc(t, 1500, 1500, 9, 1.1, 0.9);
      return addPose(pose(t), { r: sway, x: sway * 0.25 });
    };
    const top = (t: number) => bodyPoint(S, g, body(t), 0.5, 0.03);
    const arc = (a: PetPoint, b: PetPoint, u: number, h: number) => ({ x: lerp(a.x, b.x, u), y: lerp(a.y, b.y, u) - h * 4 * u * (1 - u) });
    const where = (t: number): PetPoint => {
      if (t < 900) return home;
      if (t < UP) return arc(home, top(UP), seg(t, 900, UP), 0.3 * S);
      if (t < FLICK) return top(t);
      if (t < DOWN) return arc(top(FLICK), home, seg(t, FLICK, DOWN), 0.42 * S);
      return home;
    };
    const turn = (t: number) => {
      if (t < 900) return osc(t, 420, 480, 16, 4, 1.5);
      if (t < UP) return -side * 360 * seg(t, 900, UP, ease.out);
      if (t < FLICK) return body(t).r - osc(t, 1500, 1500, 6, 1.1, 0.9);
      return t < DOWN ? side * 360 * seg(t, FLICK, DOWN, ease.io) : 0;
    };
    const stretch = (t: number): [number, number] => {
      if (t >= 900 && t < UP) return [1, 1 + Math.sin(Math.PI * seg(t, 900, UP)) * 0.12];
      if (t >= UP && t < UP + 200) {
        const u = Math.sin(Math.PI * seg(t, UP, UP + 200));
        return [1 + u * 0.15, 1 - u * 0.25];
      }
      if (t < DOWN) return [1, 1];
      const u = seg(t, DOWN, DOWN + 500);
      const squash = u < 1 ? Math.exp(-5 * u) * Math.cos(u * Math.PI * 3.5) : 0;
      return [1 + squash * 0.2, 1 - squash * 0.3];
    };
    // The letter grows into a toy while it is up with the pet, back to type size on landing.
    const big = (t: number) => 1 + 0.6 * (t < 900 ? 0 : t < UP ? seg(t, 900, UP, ease.out) : t < FLICK ? 1 : 1 - seg(t, FLICK, DOWN, ease.in));
    const index = word.indexOf(el);
    return {
      ms: MS,
      cleanup: restore,
      body,
      drag: 0.18,
      tracks: [
        {
          el,
          frames: sample(MS, (t) => {
            const p = where(t);
            const [sx, sy] = stretch(t);
            return { transform: `translate(${p.x - home.x}px, ${p.y - home.y}px) rotate(${turn(t)}deg) scale(${sx * big(t)}, ${sy * big(t)})` };
          }),
        },
        // Its neighbours hop as it lands, the nearest first.
        ...word
          .filter((l) => l !== el)
          .map((l) => {
            const d = Math.abs(word.indexOf(l) - index);
            const t0 = DOWN + d * 55;
            return {
              el: l,
              frames: sample(MS, (t) => ({
                transform: `translateY(${t >= t0 && t <= t0 + 280 ? -Math.sin(Math.PI * seg(t, t0, t0 + 280)) * Math.max(0, 7 - d) : 0}px)`,
              })),
            };
          }),
      ],
      cues: [
        { at: 0, still: true, face: "tiny" },
        { at: 420, face: "wide" },
        ...followCues(env, 0, DOWN, (t) => {
          const p = where(t);
          return { x: p.x, y: p.y - (t >= UP && t < FLICK ? 0.1 * S : 0) };
        }),
        { at: UP, face: "wide o" },
        { at: UP + 450, face: "squint tiny" },
        { at: FLICK, face: "closed" },
        { at: FLICK + 250, face: "wide" },
        { at: DOWN, face: "smile blush", fx: "sparkle" },
        { at: 4900, fx: "base" },
        { at: MS - 20, face: "base", gaze: "base", still: "base" },
      ],
    };
  },
};
