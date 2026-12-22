/**
 * The pet-motion engine: a rig that plays timed acts and scenes on any pet
 * through its stage (`data-pet-*` channels, `data-pet-part` layers), the
 * scenes themselves, and the scheduler that decides when they play. Shared,
 * so the greeting's Companion and, later, a custom agent's dot play the same
 * scenes. Consumers import from here; modules inside import their siblings.
 */
import type { PetScene } from "@/shared/lib/types/petMotion";

import { lookAround } from "./acts";
import { balloonRide, bubble, bubbleTrampoline, catchStar, dandelion, wish } from "./scenes-objects";
import { hideAndSeek, hopWords, letterPlay, peekHeadline } from "./scenes-headline";
import { boo, peekChip, peekaboo } from "./scenes-hiding";
import { juggleStop, tipLetter } from "./scenes-letters";
import { firefly, idea, juggleSparkles, paperPlane } from "./scenes-play";

export { PetRig } from "./rig";
export { PetAwareness } from "./awareness";
export { PetScheduler } from "./scheduler";
export { trackPointer } from "./pointer";
export { giggle, hoverLeave, lookAround, nodOff, perk, sendJump, wake } from "./acts";
export { PET_SEEDS } from "./scenes-objects";
export { PET_SPARKS } from "./scenes-play";
export { hoverLean } from "./math";

/**
 * The new chat's scenes, in no particular order: the scheduler draws them
 * from a shuffle bag. The look-around is in the bag too, and also fills the
 * gaps between scenes.
 */
export const GREETING_SCENES: PetScene[] = [
  bubble,
  catchStar,
  peekaboo,
  boo,
  wish,
  dandelion,
  bubbleTrampoline,
  tipLetter,
  juggleStop,
  balloonRide,
  juggleSparkles,
  idea,
  firefly,
  paperPlane,
  peekHeadline,
  hideAndSeek,
  hopWords,
  letterPlay,
  peekChip,
  lookAround,
];
