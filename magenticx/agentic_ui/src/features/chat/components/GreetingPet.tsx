import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import { motion, useIsPresent, usePresenceData } from "framer-motion";

import { PersonaBody, PersonaFace, PersonaUnder } from "@/features/chat/components/private_pet_parts/PersonaOverlay";
import { PersonaPuff } from "@/features/chat/components/private_pet_parts/PersonaPuff";
import { PersonaWhisper } from "@/features/chat/components/private_pet_parts/PersonaWhisper";
import { usePersonaActing } from "@/features/chat/hooks/usePersonaActing";
import { usePetName } from "@/shared/hooks/usePetName";
import { usePetStage } from "@/shared/hooks/usePetStage";
import { PET_NAME } from "@/shared/lib/consts";
import { GREETING_SCENES, lookAround, sendJump } from "@/shared/lib/pet-motion";
import type { PetScene, PrivatePersonaId } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { Companion } from "@/shared/ui/companion";
import { PetBubble } from "@/shared/ui/pet-bubble";
import { PetStage } from "@/shared/ui/pet-stage";

/** In a private chat the persona does the acting: no greeting scenes. */
const NO_SCENES: PetScene[] = [];

type GreetingPetProps = {
  /** A run is streaming or thinking: it thinks, and no scene plays. */
  busy: boolean;
  /** The user is typing (or has a draft): it reads along, and no scene plays. */
  typing: boolean;
  /** The greeting's headline (SplitText's characters): the letter games play with it. */
  headlineRef: RefObject<HTMLElement | null>;
  /** The composer's card: the pet hides behind it. */
  composerRef: RefObject<HTMLElement | null>;
  /** The suggestions under the composer, when it has any: the pet peeks out from behind one. */
  chipsRef?: RefObject<HTMLElement | null>;
  /**
   * A private chat's persona (usePrivatePersona), null outside one: the pet
   * wears its disguise and acts the part instead of playing its scenes.
   */
  persona?: PrivatePersonaId | null;
  /** It is the platform's own pet and introduces itself (usePetName); not while it is disguised. */
  named?: boolean;
  /** Sizes the pet (its box); the pet fills it. */
  className?: string;
};

/**
 * The new chat's pet: the Companion on a pet stage. It follows the pointer
 * with its eyes, reads along while the user types and thinks during a run;
 * when the user is idle it plays a little scene now and then (a bubble, a
 * falling star, peekaboo behind the composer, a game with the headline's
 * letters, a peek from behind a suggestion…), and after a long while it nods
 * off. In between it notices the page: the suggestion under the pointer, the
 * send button, the headline, the caret. Hovered, it leans in and sparkles;
 * clicked, it giggles.
 *
 * In a private chat it goes undercover as the chat's persona: the disguise
 * is drawn in the Companion's overlay slots (private_pet_parts/), and the
 * persona's acts, glances and lines (usePersonaActing) replace the scenes.
 * Switching private off plays the disguise's exit back to the plain pet.
 * Outside a private chat nothing of this renders.
 *
 * When the greeting leaves because the user sent a message, the greeting's
 * AnimatePresence says so (`custom`): the pet does its send jump while the
 * greeting holds on for it, then fades out thinking.
 *
 * It is the first-visit welcome's landing spot (plan 49): `data-tour=
 * "greeting-pet"` marks its box, and while the story's pet flies in it stays
 * hidden (its layout box kept, so the flight can aim at it), then shows on
 * the spot the flying pet lands on.
 */
export function GreetingPet({ busy, typing, headlineRef, composerRef, chipsRef, persona = null, named = false, className }: GreetingPetProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const targets = useCallback(() => ({ headline: headlineRef.current, composer: composerRef.current, chips: chipsRef?.current ?? null }), [headlineRef, composerRef, chipsRef]);
  const pet = usePetStage({ stageRef, scenes: persona ? NO_SCENES : GREETING_SCENES, filler: lookAround, targets, busy, typing, aware: !persona });
  const acting = usePersonaActing({ persona, quiet: busy || typing });

  const present = useIsPresent();
  const sent = usePresenceData() === true;
  const { react } = pet;
  useEffect(() => {
    if (!present && sent) react(sendJump);
  }, [present, sent, react]);

  // The overlay slots mount with the first persona and stay (empty) after it
  // leaves, so its exit can play; a pet that never went private has none.
  const [disguised, setDisguised] = useState(Boolean(persona));
  if (persona && !disguised) setDisguised(true);
  const uid = `persona-${useId().replace(/:/g, "")}`;
  const slot = { persona: acting.worn, act: acting.act, reduce: acting.reduce, uid };
  const welcomeLanding = useWelcomeStore((s) => s.phase === "flying");
  const name = usePetName(!named || Boolean(persona) || welcomeLanding);

  return (
    <motion.div
      data-tour="greeting-pet"
      className={cn("relative", welcomeLanding && "invisible", className)}
      animate={acting.petControls}
      style={{ transformOrigin: "50% 85%" }}
      {...name.handlers}
      data-persona={acting.worn ?? undefined}
      data-persona-glance={acting.glance ?? undefined}
      data-persona-face={acting.face ?? undefined}
    >
      <PetStage stageRef={stageRef} hover={pet.hover} handlers={pet.handlers} className="size-full">
        <Companion
          state={pet.state ?? (busy ? "thinking" : "idle")}
          glow
          followPointer
          watching={typing}
          label={named && !persona ? PET_NAME : undefined}
          overlay={
            disguised
              ? { under: <PersonaUnder {...slot} />, face: <PersonaFace {...slot} />, body: <PersonaBody {...slot} /> }
              : undefined
          }
        />
      </PetStage>
      {acting.beat ? <PersonaPuff key={acting.beat} /> : null}
      {disguised ? <PersonaWhisper line={acting.line} reduce={acting.reduce} /> : null}
      {named ? <PetBubble line={name.line} reduce={acting.reduce} /> : null}
    </motion.div>
  );
}
