/**
 * The private-mode personas' contract: in a private chat the new chat's pet
 * (features/chat/components/GreetingPet.tsx) goes undercover as one of seven
 * personas, picked at random for each new private chat
 * (features/chat/lib/privatePersona.ts). A persona is a disguise drawn over
 * the real Companion (its overlay slots, `CompanionOverlay`), an entrance, an
 * exit, a few idle acts and the lines it whispers.
 */
import type { ReactNode } from "react";
import type { TargetAndTransition } from "framer-motion";

/** The personas a private chat may draw. */
export type PrivatePersonaId = "club" | "phantom" | "lookout" | "consigliere" | "informant" | "don" | "masked";

/** Where an act sends the pet's eyes (null: back to its own gaze). */
export type PersonaGlance = "l" | "r" | "up" | "down";

/**
 * A change to the pet's eyes while a persona is worn (styles/private-pet.css):
 * `lidded` half-closed, `wink` the right eye shut, `dark` the eyes dimmed
 * out, `glow` the eyes lit like lamps.
 */
export type PersonaFaceMode = "lidded" | "wink" | "dark" | "glow";

/** One act a persona plays: its parts move by the act's id (each part's variants). */
export type PersonaAct = {
  /** Also the variant name the disguise's parts animate to. */
  id: string;
  /** Length in ms; the parts return to rest after it. */
  ms: number;
  /** Eye glances: [where (null: back), ms from the start]. */
  glance?: [PersonaGlance | null, number][];
  /** Face modes: [mode (null: none), ms from the start]. */
  face?: [PersonaFaceMode | null, number][];
  /** Keyframes for the whole pet (a lean, a nod, a sidestep), transform only. */
  pet?: TargetAndTransition;
  /** The line it fits; otherwise the next one from the persona's quotes. */
  say?: string;
};

/** A persona's data: its look is drawn by the chat feature's private_pet_parts. */
export type PrivatePersona = {
  id: PrivatePersonaId;
  name: string;
  /** A face mode held for as long as the disguise is on. */
  face?: PersonaFaceMode;
  /** Its hat lands on the head: the pet squashes a little when it does. */
  land: boolean;
  /** Glances right after it arrives (it says an arrival line meanwhile). */
  entrance: PersonaAct;
  /** What it whispers on arriving: one of these, at random. */
  arrivals: string[];
  /** The lines it whispers while idle, one per act, none repeated until all are said. */
  quotes: string[];
  /** Its idle acts: one now and then while the chat is idle. */
  acts: PersonaAct[];
};

/** What a persona's art takes: the act playing (its parts' variant), reduced motion, a page-unique id prefix. */
export type PersonaArtProps = { act: string | null; reduce: boolean; uid: string };

/**
 * Things drawn over the Companion, in its body's own 100x100 space (the orb
 * fills about 95 of it, the eyes at 37,46 and 63,46): `under` sits between the
 * orb and the face, `face` rides with the eyes, `body` sits over the face.
 * All three move with the body (its float, hop, lean and scenes).
 */
export type CompanionOverlay = { under?: ReactNode; face?: ReactNode; body?: ReactNode };
