/**
 * Timings and geometry for the pet-motion engine (shared/lib/pet-motion):
 * when the greeting's scenes play and when the pet nods off, and where the
 * Companion's body sits in its box.
 */
import type { PetGeometry, PetScheduleConfig } from "@/shared/lib/types/petMotion";

/**
 * The greeting's rhythm: the first scene after 8-12 s with no input, then one
 * every 15-25 s; between them, now and then (never more often than every 8 s)
 * a calm look-around; it nods off after 45-60 s with no input. Ranges, so it
 * never feels like a metronome.
 */
export const PET_SCHEDULE: PetScheduleConfig = {
  firstIdle: [8000, 12000],
  gap: [15000, 25000],
  sleepAfter: [45000, 60000],
  fillerEvery: [8000, 14000],
  fillerQuiet: 4000,
};

/**
 * What the resting pet notices (shared/lib/pet-motion/awareness.ts), in ms:
 * how long a pointer move or a key keeps its attention, how long the pointer
 * lingers close by before it gets curious, and the least time between perks.
 * `nearStages`: how close is close, in stage widths from its middle.
 */
export const PET_AWARE = {
  pointerFresh: 3500,
  typingFresh: 1500,
  curiousAfter: 700,
  perkEvery: 700,
  nearStages: 1.25,
};

/** How often the scheduler looks at the clock. */
export const PET_TICK_MS = 250;

/** A pointer move shorter than this (px) is jitter, not input. */
export const PET_MOVE_THRESHOLD_PX = 3;

/** How long anything playing eases home when input interrupts it. */
export const PET_EASE_HOME_MS = 420;

/** The Companion's body in its box (styles/companion.css: left 15%, top 14%, 70% wide). */
export const COMPANION_PET_GEOMETRY: PetGeometry = { left: 0.15, top: 0.14, size: 0.7 };

/** How far the eyes travel at a full glance, in face units (the face is 100 wide). */
export const PET_GAZE_REACH = { x: 4.6, y: 3.6 };
