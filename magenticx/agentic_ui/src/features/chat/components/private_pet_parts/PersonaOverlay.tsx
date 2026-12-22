/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The persona's disguise, split over the Companion's three
 * overlay slots (shared/ui/companion.tsx `overlay`): under the face, on the
 * face, over the face. Each slot keeps its own AnimatePresence, so a persona
 * that leaves plays its exit while the next one (if any) arrives.
 */
import { AnimatePresence } from "framer-motion";

import { ClubOwnerBody, ClubOwnerFace } from "@/features/chat/components/private_pet_parts/ClubOwnerDisguise";
import { ConsigliereBody, ConsigliereFace } from "@/features/chat/components/private_pet_parts/ConsigliereDisguise";
import { DonBody, DonFace } from "@/features/chat/components/private_pet_parts/DonDisguise";
import { InformantBody } from "@/features/chat/components/private_pet_parts/InformantDisguise";
import { LookoutBody, LookoutFace } from "@/features/chat/components/private_pet_parts/LookoutDisguise";
import { MaskedBody, MaskedFace } from "@/features/chat/components/private_pet_parts/MaskedDisguise";
import { PhantomBossBody, PhantomBossUnder } from "@/features/chat/components/private_pet_parts/PhantomBossDisguise";
import type { PrivatePersonaId } from "@/shared/lib/types";

type PersonaSlotProps = {
  /** The persona worn now (null: none, the last one leaves). */
  persona: PrivatePersonaId | null;
  /** The act playing (each part moves if it has a variant of that name). */
  act: string | null;
  reduce: boolean;
  /** A page-unique prefix for the SVG ids (gradients, clip paths). */
  uid: string;
};

/** Under the face, over the orb: the Phantom Boss's dimmed silhouette. */
export function PersonaUnder({ persona, act, reduce, uid }: PersonaSlotProps) {
  const art = { act, reduce, uid: `${uid}-${persona}-under` };
  return <AnimatePresence>{persona === "phantom" ? <PhantomBossUnder key="phantom" {...art} /> : null}</AnimatePresence>;
}

/** On the face, riding with the eyes: glasses, brows, the newspaper, the gold tooth, the eye-mask. */
export function PersonaFace({ persona, act, reduce, uid }: PersonaSlotProps) {
  const art = { act, reduce, uid: `${uid}-${persona}-face` };
  return (
    <AnimatePresence>
      {persona === "club" ? <ClubOwnerFace key="club" {...art} /> : null}
      {persona === "lookout" ? <LookoutFace key="lookout" {...art} /> : null}
      {persona === "consigliere" ? <ConsigliereFace key="consigliere" {...art} /> : null}
      {persona === "don" ? <DonFace key="don" {...art} /> : null}
      {persona === "masked" ? <MaskedFace key="masked" {...art} /> : null}
    </AnimatePresence>
  );
}

/** Over the face: hats, collars, the scarf, the bow tie, the rose. */
export function PersonaBody({ persona, act, reduce, uid }: PersonaSlotProps) {
  const art = { act, reduce, uid: `${uid}-${persona}-body` };
  return (
    <AnimatePresence>
      {persona === "club" ? <ClubOwnerBody key="club" {...art} /> : null}
      {persona === "phantom" ? <PhantomBossBody key="phantom" {...art} /> : null}
      {persona === "lookout" ? <LookoutBody key="lookout" {...art} /> : null}
      {persona === "consigliere" ? <ConsigliereBody key="consigliere" {...art} /> : null}
      {persona === "informant" ? <InformantBody key="informant" {...art} /> : null}
      {persona === "don" ? <DonBody key="don" {...art} /> : null}
      {persona === "masked" ? <MaskedBody key="masked" {...art} /> : null}
    </AnimatePresence>
  );
}
