/**
 * The pet's short acts: reactions to the user (a giggle when clicked,
 * the wobble when the pointer leaves), dozing off and waking, and a
 * calm look-around. Each is a timed pose with cues, built the same way as a
 * scene, so any pet the engine drives plays them.
 */
import type { PetScene } from "@/shared/lib/types/petMotion";

import { addPose, ease, jelly, keys, osc } from "./math";

/** A little hop of interest: something caught its eye. */
export const perk: PetScene = {
  id: "perk",
  label: "Perk up",
  make: () => ({
    ms: 620,
    body: keys([
      [0, {}],
      [110, { sx: 1.06, sy: 0.94 }, ease.out],
      [250, { y: -8, sx: 0.95, sy: 1.06 }, ease.out3],
      [360, { y: -9, sx: 1, sy: 1 }, ease.out],
      [470, { y: 0, sx: 1.05, sy: 0.95 }, ease.in],
      [620, { y: 0, sx: 1, sy: 1 }, ease.settle],
    ]),
    cues: [
      { at: 0, face: "wide" },
      { at: 600, face: "base" },
    ],
  }),
};

/** Dozing off: the head sinks, a jerk awake, sinking again (it then sleeps). */
export const nodOff: PetScene = {
  id: "nod-off",
  label: "Nod off",
  make: () => ({
    ms: 3000,
    drag: 0.2,
    body: keys([
      [0, {}],
      [1500, { y: 7, r: -10, sx: 1.03, sy: 0.94 }, ease.sine],
      [1640, { y: -3, r: 1, sx: 0.97, sy: 1.04 }, ease.out3],
      [2200, { y: 0, r: 0, sx: 1, sy: 1 }, ease.soft],
      [3000, { y: 5, r: -7, sx: 1.02, sy: 0.96 }, ease.sine],
    ]),
    cues: [
      { at: 0, face: "sleepy" },
      { at: 1000, face: "closed" },
      { at: 1640, face: "wide" },
      { at: 1900, blink: true },
      { at: 2010, blink: false, face: "sleepy" },
      { at: 2700, face: "closed" },
    ],
  }),
};

/** Woken: a startle, a double blink, bright again. */
export const wake: PetScene = {
  id: "wake",
  label: "Wake up",
  make: () => ({
    ms: 1500,
    body: keys([
      [0, { y: 3, sy: 0.96, sx: 1.03 }],
      [130, { y: -12, sx: 0.92, sy: 1.1 }, ease.out3],
      [520, { y: 0, sx: 1, sy: 1 }, ease.settle],
      [1500, {}],
    ]),
    cues: [
      { at: 0, state: "surprised", face: "wide o" },
      { at: 560, state: "base", face: "wide" },
      { at: 700, blink: true },
      { at: 800, blink: false },
      { at: 930, blink: true },
      { at: 1030, blink: false, face: "tiny" },
      { at: 1490, face: "base" },
    ],
  }),
};

/** A click: a jelly wobble with a giggle and sparkles. */
export const giggle: PetScene = {
  id: "giggle",
  label: "Giggle",
  make: () => ({
    ms: 1000,
    body: (t) =>
      addPose(
        keys([
          [0, {}],
          [110, { sx: 1.1, sy: 0.9 }, ease.out],
          [1000, { sx: 1, sy: 1 }, ease.out],
        ])(t),
        jelly(t, 110, 880, 0.09),
      ),
    cues: [
      { at: 0, face: "smile blush", fx: "sparkle" },
      { at: 980, face: "base", fx: "base" },
    ],
  }),
};

/** The pointer leaves: a small wobble back to rest. */
export const hoverLeave: PetScene = {
  id: "hover-leave",
  label: "Wobble back",
  make: () => ({
    ms: 700,
    drag: 0.2,
    body: (t) => ({ x: 0, y: 0, sx: 1 + osc(t, 0, 700, 0.05, 4.5, 3), sy: 1 - osc(t, 0, 700, 0.05, 4.5, 3), r: osc(t, 0, 700, 5, 3, 3) }),
  }),
};

/** A calm, curious look around: the eyes lead, the head follows, a "hm?" tilt at the end. */
export const lookAround: PetScene = {
  id: "look-around",
  label: "Look around",
  make: () => ({
    ms: 2800,
    drag: 0.2,
    body: keys([
      [0, {}],
      [120, {}],
      [560, { x: -7, r: -11 }, ease.out3],
      [1050, { x: -7, r: -11 }],
      [1150, { x: -9, r: -13 }, ease.out],
      [1650, { x: 7, r: 10 }, ease.settle],
      [2000, { x: 7, r: 10 }],
      [2250, { x: 0, r: 9 }, ease.out3],
      [2800, { r: 0 }, ease.soft],
    ]),
    cues: [
      { at: 0, gaze: [-0.95, 0.05] },
      { at: 1100, blink: true },
      { at: 1190, blink: false, gaze: [0.95, 0] },
      { at: 2000, gaze: [0, -0.1], face: "o" },
      { at: 2600, face: "base", gaze: "base" },
    ],
  }),
};
