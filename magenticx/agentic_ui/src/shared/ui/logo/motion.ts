/**
 * How an animated artwork moves (`AnimatedLogo`): amplitudes of the effects
 * `logo-renderer.ts` applies to its pixels, in texture units (1 = the artwork's
 * width) or radians. Every effect is a periodic function of the loop, zero at
 * its start, so the first frame is the image and the loop has no seam.
 */
export type MotionPreset = {
  /** Seconds per loop. */
  period: number;
  /** Interior flow: the inside drifts like a fluid while the outline stays. */
  flow: number;
  /** Interior swirl around the center (radians at the center). */
  swirl: number;
  /** A soft light passing over the glass, and its direction (radians, 0 = left to right). */
  sweep: number;
  sweepAngle: number;
  /** The sweep circles the artwork instead of crossing it. */
  sweepSpin: boolean;
  /** Floating up and down. */
  float: number;
  /** Breathing scale. */
  breath: number;
  /** Three one-third turns per loop (for three-fold symmetric marks). */
  turn: boolean;
  /** The artwork's size in the canvas, leaving room for the motion. */
  scale: number;
  /**
   * 0..1: a calm patch where a face sits (the companion's) — the liquid there
   * all but stops and is darkened, so the face reads on any colour.
   */
  calm: number;
};

const STILL: MotionPreset = {
  period: 10,
  flow: 0,
  swirl: 0,
  sweep: 0,
  sweepAngle: 0.5,
  sweepSpin: false,
  float: 0,
  breath: 0,
  turn: false,
  scale: 0.9,
  calm: 0,
};

/**
 * The AI orb (the Fluid Orb, same artwork as cybermem-gov): only the liquid
 * inside moves — it flows and swirls, and a soft light passes over the glass.
 * The sphere itself never floats or breathes here; its state cues (the pulse
 * while the AI works, the voice states) are styles/orb.css's and the
 * per-state liquid in LIQUID_MODES.
 */
export const ORB_MOTION: MotionPreset = {
  ...STILL,
  period: 10,
  flow: 0.022,
  swirl: 0.45,
  sweep: 0.3,
  sweepSpin: true,
  scale: 0.95,
};

/**
 * The companion's body (shared/ui/companion.tsx): the orb's motion, with the
 * liquid calmed and darkened behind the face so its eyes and mouth read.
 */
export const COMPANION_MOTION: MotionPreset = { ...ORB_MOTION, calm: 1 };

/**
 * The soft-node brand mark: a calm flow and a light passing. No turns: the
 * artwork is not three-fold symmetric (wider than tall, its hole below the
 * centre, its light drawn in), so a third of a turn showed a different,
 * lopsided shape instead of the same knot.
 */
export const MARK_MOTION: MotionPreset = { ...STILL, period: 15, flow: 0.014, sweep: 0.22 };

/**
 * How the liquid moves in each mode, as multipliers of the preset (`speed` of
 * its tempo, `flow` and `swirl` of its amplitudes) plus an absolute `breath`.
 * AnimatedLogo eases between them, so a mode change never jumps.
 */
export type LiquidMode = "idle" | "thinking" | "listening" | "speaking" | "asleep";

export type LiquidLevels = { speed: number; flow: number; swirl: number; breath: number };

export const LIQUID_MODES: Record<LiquidMode, LiquidLevels> = {
  /** The calm flow everywhere the AI is not busy. */
  idle: { speed: 1, flow: 1, swirl: 1, breath: 0 },
  /** At work: quicker and fuller (the pulse itself is the orb's CSS). */
  thinking: { speed: 2, flow: 1.45, swirl: 1.2, breath: 0 },
  /** Hearing the user: the flow settles and the liquid turns inward, gathering. */
  listening: { speed: 0.85, flow: 0.7, swirl: 2.2, breath: 0 },
  /** Talking: lively, churning liquid that swells with the voice. */
  speaking: { speed: 2.6, flow: 1.9, swirl: 1.4, breath: 0.03 },
  /** Muted or dropped: the liquid all but stops, drifting slowly. */
  asleep: { speed: 0.3, flow: 0.45, swirl: 0.4, breath: 0 },
};
