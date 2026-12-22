/**
 * The pet-motion engine's contract (shared/lib/pet-motion): poses, timed
 * plans, the scenes built from them and the scheduler that plays them.
 *
 * The engine drives any pet through a small interface. The pet's root (the
 * stage) carries `data-pet-*` channels; the pet marks the elements that read
 * the `--pet-*` values with `data-pet-vars` (they don't inherit) and its own
 * layers with `data-pet-part` (body, face, shadow, aura). The
 * pet's own CSS maps the channels onto its face, so the same scenes play on
 * the Companion today and on a custom agent's dot later.
 */
import type { PointerEvent as ReactPointerEvent, RefObject } from "react";

import type { CompanionState } from "./companion";

/** A body pose: offsets in % of the body box (negative y is up), scale, rotation in degrees. */
export type PetPose = { x: number; y: number; sx: number; sy: number; r: number };

/** An easing curve over 0..1. */
export type PetEase = (u: number) => number;

/** A key of a piecewise pose: time in ms, the fields that change, the ease into it. */
export type PetKey = [number, Partial<PetPose>, PetEase?];

/** A point in stage px (the stage box's top-left is 0,0). */
export type PetPoint = { x: number; y: number };

/** One hop of the travel wrapper: from the previous leg's end to `to` (px), an arc `h` px high, scaling to `s`. */
export type PetLeg = { t0: number; t1: number; to: PetPoint; h: number; s?: number };

/**
 * The head lean (the pet's pose layer): offsets in % of the body, a tilt in
 * degrees and a squish (sx, sy), eased by the pet's CSS.
 */
export type PetHead = { x: number; y: number; r: number; sx: number; sy: number };

/** A cue's value, or "base": hand the channel back to whatever drives it outside the act. */
export type PetBase<T> = T | "base";

/**
 * A timed change of the pet's channels during a plan. `face` and `fx` are
 * space-separated tokens (face: smile, blush, closed, wide, squint, sleepy,
 * o, O, pucker, tiny, grin, cross; fx: sparkle, burst).
 */
export type PetCue = {
  at: number;
  face?: PetBase<string | null>;
  gaze?: PetBase<[number, number] | null>;
  head?: PetBase<PetHead | null>;
  blink?: PetBase<boolean>;
  fx?: PetBase<string | null>;
  state?: PetBase<CompanionState>;
  still?: PetBase<boolean>;
};

/** Extra keyframes on an element for the length of a plan (props, the travel wrapper, letters). */
export type PetTrack = { el: Element | null; frames: Keyframe[]; options?: KeyframeAnimationOptions };

/**
 * A wait inside a plan: the clock stops at `at` until `until()` is true or
 * `max` ms pass (Boo! waits for the pointer).
 */
export type PetHold = {
  at: number;
  max: number;
  until: () => boolean;
  /** Where the eyes look while waiting. */
  gaze?: () => [number, number] | null;
  /** The wait began, and ended (released, timed out or cancelled): something to show meanwhile. */
  start?: () => void;
  stop?: () => void;
};

/** One act or scene, laid out against the live page. */
export type PetPlan = {
  ms: number;
  /** The body's pose over time; the face drag, shadow and halo follow it. */
  body?: (t: number) => PetPose;
  /** Rotation pivot above the feet, as a fraction of the body (0 = the feet). */
  pivot?: number;
  /** How much the face drags behind the body (0 = none). */
  drag?: number;
  /** Shadow override; ypx keeps it on the ground while the pet travels. */
  shadow?: (t: number) => { s: number; o: number; x: number; ypx?: number };
  /** Extra halo over time, -1 (hidden) .. 1 (bloomed). */
  glow?: (t: number) => number;
  cues?: PetCue[];
  tracks?: PetTrack[];
  holds?: PetHold[];
  /** Undoes any inline style the plan set on page elements, when it ends or is cancelled. */
  cleanup?: () => void;
};

/** Page elements a scene may play with; a scene that needs a missing one is skipped. */
export type PetTargets = {
  /** The greeting's headline: its characters are `[data-split-char]` spans. */
  headline: HTMLElement | null;
  /** The composer's card: the pet hides behind it. */
  composer: HTMLElement | null;
  /** The suggestions under the composer (their buttons), when it shows any. */
  chips?: HTMLElement | null;
};

/** Where the body sits in the stage box, as fractions of the box (the Companion: 15%, 14%, 70%). */
export type PetGeometry = { left: number; top: number; size: number };

/** What a plan is built against: the stage, its geometry and the page targets. */
export type PetEnv = {
  /** The stage root: it carries the channels and holds the pet's parts. */
  root: HTMLElement;
  /** The stage's edge length in px. */
  S: number;
  geometry: PetGeometry;
  targets: PetTargets;
  /** Page px → stage px. */
  toStage: (x: number, y: number) => PetPoint;
  /** A part of the pet (`data-pet-part`) or of the stage (`data-pet-prop`, the travel wrapper). */
  part: (name: string) => HTMLElement | null;
  prop: (name: string) => HTMLElement | null;
};

/** A named act or scene: `make` lays it out, or returns null when its target is missing. */
export type PetScene = { id: string; label: string; make: (env: PetEnv) => PetPlan | null };

/** The channels the engine writes on the stage root. */
export type PetChannels = {
  face: string | null;
  gaze: [number, number] | null;
  head: PetHead | null;
  blink: boolean;
  fx: string | null;
  state: CompanionState | null;
  still: boolean;
};

/** What the resting pet attends to: the channels its awareness drives (null = the pet's own). */
export type PetAttention = Pick<PetChannels, "face" | "gaze" | "head">;

/** The scheduler's timings, in ms (shared/lib/consts/petMotion.ts holds the defaults). */
export type PetScheduleConfig = {
  /** No input for this long (a random value in the range) before the first scene. */
  firstIdle: [number, number];
  /** Between the end of one scene and the next. */
  gap: [number, number];
  /** No input for this long before it nods off. */
  sleepAfter: [number, number];
  /** Between one look-around (the calm filler between scenes) and the next act. */
  fillerEvery: [number, number];
  /** A filler only plays when the next scene is at least this far off, and after this much quiet. */
  fillerQuiet: number;
};

/** What keeps scenes away: each true pauses them. */
export type PetConditions = {
  typing: boolean;
  busy: boolean;
  hidden: boolean;
  hovering: boolean;
};

/** The kinds of input the scheduler hears; only a key press ends a playing scene. */
export type PetInput = "move" | "press" | "key";

/** A plan that started on the rig: `done` resolves true when it ran to its end, false when it ended early. */
export type PetRun = { done: Promise<boolean> };

/** What the scheduler asks its owner to do. `play` returns false when the scene can't play (skipped). */
export type PetSchedulerHandlers = {
  play: (scene: PetScene) => boolean;
  cancel: () => void;
  sleep: () => void;
  wake: () => void;
};

/** How a scheduler is set up (shared/lib/pet-motion/scheduler.ts). */
export type PetSchedulerOptions = {
  scenes: PetScene[];
  /** The calm act that may fill the gaps (also in the bag as a scene of its own). */
  filler?: PetScene;
  config: PetScheduleConfig;
  reducedMotion: boolean;
  handlers: PetSchedulerHandlers;
  /** The clock at creation, in ms. */
  now: number;
  random?: () => number;
};

/** What a pet stage needs from its owner (shared/hooks/usePetStage.ts). */
export type PetStageOptions = {
  /** The stage root (shared/ui/pet-stage.tsx). */
  stageRef: RefObject<HTMLElement | null>;
  /** The scenes it may play, drawn from a shuffle bag. */
  scenes: PetScene[];
  /** The calm act that may fill the gaps between scenes. */
  filler?: PetScene;
  /** The page elements the scenes play with, read when a scene starts. */
  targets: () => PetTargets;
  /** A run is streaming or thinking. */
  busy: boolean;
  /** The user is typing or has a draft. */
  typing: boolean;
  /** Notices the page between scenes: suggestions, the send button, the headline, the caret, the pointer. */
  aware?: boolean;
};

/** What the stage hook gives back: the state override, hover, the stage's pointer handlers, a way to react. */
export type PetStageHandle = {
  /** A state the engine imposes (asleep, a scene's cue), or null: the owner's own state. */
  state: CompanionState | null;
  /** The pointer is on the pet: the stage blooms and sparkles orbit it. */
  hover: boolean;
  handlers: {
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
    onPointerLeave: () => void;
    onClick: () => void;
  };
  /** Plays an act now (the send jump), over whatever is playing. */
  react: (scene: PetScene) => void;
};
