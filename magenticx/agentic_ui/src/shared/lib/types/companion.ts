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
 * - `waking`     coming up (voice connecting): drowsy eyes opening, a
 *                stretch, signal arcs lighting up over its head
 * - `muted`      awake and attentive with its mouth zipped; a mic-off sign
 * - `sad`        drooping eyes and brows, a frown, slumped and dimmed; a
 *                little rain cloud (voice session failed)
 */
export type CompanionState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "happy"
  | "surprised"
  | "sleeping"
  | "waking"
  | "muted"
  | "sad";

/**
 * A one-off act a playful companion plays while idle (useCompanionPlay), on
 * top of its state: it never changes what the companion is doing, only adds a
 * moment of life.
 *
 * - `hello`    a hop with smiling eyes, on first appearing
 * - `hop`      two little hops
 * - `roll`     a full roll, squashing as it lands
 * - `wiggle`   a jelly wobble
 * - `peek`     leans aside and looks down, as if at the text below
 * - `yawn`     stretches up, eyes shut, mouth wide
 * - `wink`     one eye winks with a smile
 * - `sparkle`  a happy beat with sparkles and blush
 * - `giggle`   a quick happy shake (when poked or hovered)
 */
export type CompanionAct =
  | "hello"
  | "hop"
  | "roll"
  | "wiggle"
  | "peek"
  | "yawn"
  | "wink"
  | "sparkle"
  | "giggle";

/** Where the eyes look, each axis -1..1 (left/up negative). */
export type CompanionGaze = { x: number; y: number };
