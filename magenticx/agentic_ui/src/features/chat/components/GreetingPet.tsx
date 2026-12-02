import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useIsPresent, usePresenceData } from "framer-motion";

import { usePetStage } from "@/shared/hooks/usePetStage";
import { GREETING_SCENES, lookAround, sendJump } from "@/shared/lib/pet-motion";
import { Companion } from "@/shared/ui/companion";
import { PetStage } from "@/shared/ui/pet-stage";

type GreetingPetProps = {
  /** A run is streaming or thinking: it thinks, and no scene plays. */
  busy: boolean;
  /** The user is typing (or has a draft): it reads along, and no scene plays. */
  typing: boolean;
  /** The greeting's headline (SplitText's characters): the letter games play with it. */
  headlineRef: RefObject<HTMLElement | null>;
  /** The composer's card: the pet hides behind it. */
  composerRef: RefObject<HTMLElement | null>;
  className?: string;
};

/**
 * The new chat's pet: the Companion on a pet stage. It follows the pointer
 * with its eyes, reads along while the user types and thinks during a run;
 * when the user is idle it plays a little scene now and then (a bubble, a
 * falling star, peekaboo behind the composer, a game with the headline's
 * letters…), and after a long while it nods off. Hovered, it leans in and
 * sparkles; clicked, it giggles.
 *
 * When the greeting leaves because the user sent a message, the greeting's
 * AnimatePresence says so (`custom`): the pet does its send jump while the
 * greeting holds on for it, then fades out thinking.
 */
export function GreetingPet({ busy, typing, headlineRef, composerRef, className }: GreetingPetProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const targets = useCallback(() => ({ headline: headlineRef.current, composer: composerRef.current }), [headlineRef, composerRef]);
  const pet = usePetStage({ stageRef, scenes: GREETING_SCENES, filler: lookAround, targets, busy, typing });

  const present = useIsPresent();
  const sent = usePresenceData() === true;
  const { react } = pet;
  useEffect(() => {
    if (!present && sent) react(sendJump);
  }, [present, sent, react]);

  return (
    <PetStage stageRef={stageRef} hover={pet.hover} handlers={pet.handlers} className={className}>
      <Companion state={pet.state ?? (busy ? "thinking" : "idle")} glow followPointer watching={typing} />
    </PetStage>
  );
}
