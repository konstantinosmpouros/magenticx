/**
 * What each state looks like, as numbers. Every character reads the same poses and plays them with its
 * own body, so a new character gets all ten states at once. Ported from avatar-3d/src/build.py (POSES).
 * Angles are degrees. `t` is the phase of a 4 second loop (0..1); `since` is seconds since the state began.
 */

export type AvatarState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "happy"
  | "surprised"
  | "sleeping"
  | "waking"
  | "muted"
  | "sad"
  | Emote;
/** Short acts on top of the ten states. Each knows how long it lasts. */
export type Emote = "wave" | "dance" | "yes" | "no" | "carried";
export const EMOTE_SECONDS: Record<Emote, number> = {
  wave: 2.2,
  dance: 8,
  yes: 1.4,
  no: 1.5,
  carried: 999,
};
/** How a sentence is said: its last mark decides the gesture. */
export type Tone = "plain" | "ask";

export type EyeShape = "open" | "happy" | "closed";
export type MouthShape = "smile" | "talk" | "o" | "frown" | "zip";

export type Pose = {
  hop: number;
  squash: number;
  yaw: number;
  pitch: number;
  roll: number;
  open: number;
  wide: number;
  gx: number;
  gz: number;
  smile: number;
  amp: number;
  armL: number;
  armR: number;
  swingL: number;
  swingR: number;
  ball: number;
  pulse: number;
  /** Eyebrows: how visible, how high, and how much they slope (+ worried, - cross). */
  brow: number;
  browY: number;
  browTilt: number;
  /** The whole body: a step sideways, a kick of the legs. */
  slide: number;
  legs: number;
};

export type Look = { pose: Partial<Pose>; eyes: EyeShape; mouth: MouthShape };

export const REST: Pose = {
  hop: 0,
  squash: 0,
  yaw: 0,
  pitch: 0,
  roll: 0,
  open: 1,
  wide: 1,
  gx: 0,
  gz: 0,
  smile: 1,
  amp: 0,
  armL: 0,
  armR: 0,
  swingL: 0,
  swingR: 0,
  ball: 0,
  pulse: 0,
  brow: 0,
  browY: 0,
  browTilt: 0,
  slide: 0,
  legs: 0,
};

export const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
export const ease = (x: number) => {
  const c = clamp(x);
  return c * c * (3 - 2 * c);
};
export const osc = (t: number, cycles: number, phase = 0) =>
  Math.sin(2 * Math.PI * (cycles * t + phase));
export const bump = (t: number, start: number, end: number, soft = 0.06) =>
  ease((t - start) / soft) * ease((end - t) / soft);
const blinks = (t: number, ...at: number[]) =>
  1 - 0.93 * Math.max(0, ...at.map((a) => 1 - Math.min(1, Math.abs(t - a) / 0.022)));

type Input = { t: number; since: number; level: number; tone: Tone };

export const LOOKS: Record<AvatarState, (i: Input) => Look> = {
  idle: ({ t }) => ({
    eyes: "open",
    mouth: "smile",
    pose: {
      squash: osc(t, 2),
      yaw: 5 * osc(t, 1),
      roll: 2 * osc(t, 1, 0.2),
      open: blinks(t, 0.3, 0.82),
      armR: 4 * osc(t, 2, 0.5),
      armL: 4 * osc(t, 2),
      ball: 0.3 * osc(t, 1),
    },
  }),
  listening: ({ t, level }) => {
    const nod = bump(t, 0.3, 0.46, 0.07) + bump(t, 0.74, 0.9, 0.07);
    return {
      eyes: "open",
      mouth: "smile",
      pose: {
        squash: 0.6 * osc(t, 2) + level,
        roll: 10 + 1.5 * osc(t, 2),
        yaw: -5,
        pitch: 3 + 8 * nod,
        wide: 1.13 + 0.08 * level,
        open: blinks(t, 0.2, 0.62),
        smile: 0.85,
        armR: 128 + 4 * osc(t, 2),
        swingR: 22,
        armL: 8,
        ball: 0.25 * osc(t, 1),
        pulse: 0.5 * level,
      },
    };
  },
  thinking: ({ t }) => ({
    eyes: "open",
    mouth: "smile",
    pose: {
      squash: 0.6 * osc(t, 2),
      yaw: 13 + 4 * osc(t, 1),
      roll: -7 + 3 * osc(t, 1, 0.25),
      pitch: -5,
      gx: 0.8,
      gz: 0.9 + 0.1 * osc(t, 2),
      brow: 1,
      browY: 0.5,
      browTilt: -0.35,
      open: 0.86 * blinks(t, 0.5),
      smile: 0.55,
      armL: 62 + 5 * osc(t, 3),
      swingL: 72,
      armR: 6,
      ball: 1 + 0.35 * osc(t, 2),
    },
  }),
  speaking: ({ t, since, level, tone }) => {
    // the hands never repeat themselves: two slow waves that don't meet
    const a = Math.sin(since * 1.7),
      b = Math.sin(since * 2.6 + 1);
    const base: Partial<Pose> = {
      squash: 0.4 * level,
      pitch: -1 + 3 * level,
      yaw: 5 * a,
      roll: 2 * b,
      gx: 0.2 * osc(t, 1),
      open: blinks(t, 0.25, 0.48, 0.86),
      amp: level,
      ball: 0.2 * osc(t, 2),
      pulse: level,
    };
    if (tone === "ask")
      return {
        eyes: "open",
        mouth: "talk",
        pose: {
          ...base,
          roll: 6 + a,
          brow: 1,
          browY: 0.5,
          browTilt: 0.1,
          armR: 46 + 6 * a,
          armL: 46 + 6 * b,
          swingR: 34,
          swingL: 34,
        },
      };
    return {
      eyes: "open",
      mouth: "talk",
      pose: {
        ...base,
        armR: 34 + 16 * a + 6 * b,
        swingR: 44 + 8 * b,
        armL: 24 - 14 * b + 6 * a,
        swingL: 38,
      },
    };
  },
  happy: ({ t, since }) => {
    const up = Math.abs(Math.sin(since * 4)) * Math.exp(-since * 1.1); // two small bounces, then just a smile
    return {
      eyes: "happy",
      mouth: "smile",
      pose: {
        hop: 0.5 * up,
        squash: up,
        roll: 3 * osc(t, 1),
        pitch: -3,
        smile: 1.18,
        armR: 38 + 5 * osc(t, 1),
        armL: 38 - 5 * osc(t, 1),
        swingL: 30,
        swingR: 30,
        ball: 0.4 * up,
        pulse: 0.4 * up,
      },
    };
  },
  surprised: ({ t, since }) => {
    const jolt = since < 0.42 ? Math.sin((Math.PI * since) / 0.42) : 0;
    return {
      eyes: "open",
      mouth: "o",
      pose: {
        hop: 0.25 * jolt,
        squash: 1.4 * jolt,
        pitch: -5,
        wide: 1.14,
        gz: 0.1,
        brow: 1,
        browY: 0.8,
        armR: 40 + 3 * osc(t, 2),
        armL: 40 - 3 * osc(t, 2),
        swingL: 24,
        swingR: 24,
        ball: 0.4,
      },
    };
  },
  sleeping: ({ t }) => ({
    eyes: "closed",
    mouth: "smile",
    pose: {
      squash: 1.6 * osc(t, 1),
      pitch: 13 + 2 * osc(t, 1),
      roll: 8,
      smile: 0.5,
      armL: -4,
      armR: -4,
      ball: -0.2,
    },
  }),
  waking: ({ t }) => {
    const stretch = bump(t, 0.35, 0.8, 0.14);
    return {
      eyes: "open",
      mouth: stretch > 0.5 ? "o" : "smile",
      pose: {
        squash: 0.8 * osc(t, 1) + 3 * stretch,
        pitch: 8 - 16 * stretch,
        roll: 4 * osc(t, 1, 0.4),
        open: 0.32 + 0.14 * osc(t, 2) - 0.18 * stretch,
        smile: 0.6,
        armL: 125 * stretch,
        armR: 125 * stretch,
        ball: stretch,
      },
    };
  },
  muted: ({ t }) => ({
    eyes: "open",
    mouth: "zip",
    pose: {
      squash: 0.7 * osc(t, 2),
      yaw: 5 * osc(t, 1),
      roll: 3 * osc(t, 1, 0.25),
      open: blinks(t, 0.35, 0.8),
      armL: 6,
      armR: 6,
    },
  }),
  sad: ({ t }) => ({
    eyes: "open",
    mouth: "frown",
    pose: {
      squash: -1.8 + 0.6 * osc(t, 1),
      pitch: 13,
      roll: -5 + 1.5 * osc(t, 1),
      yaw: 3 * osc(t, 1),
      gz: -0.7,
      open: 0.6 * blinks(t, 0.4),
      smile: 0.9,
      armL: -8,
      armR: -8,
      ball: -0.3,
      brow: 1,
      browY: 0.1,
      browTilt: 1,
    },
  }),
  wave: ({ since }) => ({
    eyes: "open",
    mouth: "smile",
    pose: { armR: 128 + 15 * Math.sin(since * 9), swingR: 12, armL: 6, roll: 4, smile: 1.12 },
  }),
  dance: ({ since }) => {
    // an easy sway to the beat, one arm at a time
    const beat = since * Math.PI,
      s = Math.sin(beat),
      up = Math.abs(s);
    return {
      eyes: "open",
      mouth: "smile",
      pose: {
        slide: 0.09 * s,
        roll: 6 * s,
        hop: 0.16 * up,
        squash: 0.8 * up - 0.5,
        yaw: 7 * Math.sin(beat / 2),
        smile: 1.15,
        legs: 0.4 * s,
        armR: 48 + 26 * s,
        armL: 48 - 26 * s,
        swingR: 34,
        swingL: 34,
        ball: 0.5 * up,
        pulse: 0.5 * up,
      },
    };
  },
  yes: ({ since }) => ({
    eyes: "open",
    mouth: "smile",
    pose: { pitch: 5 + 9 * Math.sin(since * 9), smile: 1.1 },
  }),
  no: ({ since }) => ({
    eyes: "open",
    mouth: "smile",
    pose: { yaw: 15 * Math.sin(since * 8.5), smile: 0.6, open: 0.9 },
  }),
  // in your hand it lets go: loose arms and legs, a calm look
  carried: ({ since }) => ({
    eyes: "open",
    mouth: "smile",
    pose: {
      armR: 20 + 4 * Math.sin(since * 2.2),
      armL: 20 - 4 * Math.sin(since * 2.2),
      legs: 0.35 * Math.sin(since * 2.6),
      brow: 0.9,
      browY: 0.45,
      smile: 0.7,
      squash: 1.2,
    },
  }),
};
