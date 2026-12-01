/**
 * The animated companion's contract (shared/ui/companion.tsx): what it is
 * doing, which decides its pose, its face and the liquid inside its body.
 *
 * - `idle`       floats, blinks and glances around (or follows the pointer)
 * - `listening`  leans in with wide eyes; sound arcs breathe out at its sides
 * - `thinking`   tilts its head, eyes up and narrowed; a thought bubble rises
 * - `speaking`   its mouth moves in a speech rhythm; the liquid churns
 * - `happy`      hops, eyes curved into smiles, cheeks blushing, sparkles
 * - `surprised`  eyes wide and round, a small "o" mouth, a startled jolt
 * - `sleeping`   eyes closed, slow breathing, dimmed; "z"s drift up
 */
export type CompanionState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "happy"
  | "surprised"
  | "sleeping";

/** Where the eyes look, each axis -1..1 (left/up negative). */
export type CompanionGaze = { x: number; y: number };
