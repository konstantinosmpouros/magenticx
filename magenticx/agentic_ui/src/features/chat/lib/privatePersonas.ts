/**
 * The private-mode personas' data: each one's entrance glances, arrival line,
 * quotes and idle acts (the shapes: shared/lib/types/privatePersona.ts; the
 * art: features/chat/components/private_pet_parts/). An act's id is also the
 * variant its disguise's parts animate to, so the art and this list agree on
 * the names. Every line is original and short, and says the same thing in
 * the persona's voice: this chat stays between us.
 */
import type { PersonaAct, PrivatePersona, PrivatePersonaId } from "@/shared/lib/types";

/** The ease of every two-way act (out and back). */
const IN_OUT = [0.45, 0, 0.55, 1] as const;

/** The quick look left, right and back that most personas do. */
const SHIFTY: PersonaAct = { id: "shifty", ms: 1300, glance: [["l", 0], ["r", 420], [null, 900]] };

export const PRIVATE_PERSONAS: Record<PrivatePersonaId, PrivatePersona> = {
  club: {
    id: "club",
    name: "The Night Club Owner",
    face: "lidded",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["r", 300], [null, 900]] },
    arrival: "welcome to the back room",
    quotes: [
      "on the house…",
      "you're on the list",
      "members only, darling",
      "what's said here stays here",
      "no cameras past this door",
      "the back room's always open",
    ],
    acts: [
      { id: "scarf", ms: 1000 },
      { id: "glint", ms: 750 },
      { id: "brush", ms: 1000 },
      {
        id: "nod",
        ms: 1100,
        say: "you're on the list",
        face: [["wink", 250], [null, 650]],
        pet: { y: [0, 3.5, 0], transition: { duration: 0.8, ease: IN_OUT } },
      },
      { id: "rope", ms: 2300, say: "members only, darling" },
    ],
  },
  phantom: {
    id: "phantom",
    name: "The Phantom Boss",
    face: "glow",
    land: false,
    entrance: { id: "enter", ms: 2600, glance: [["l", 500], [null, 1000]] },
    arrival: "lights down. we're alone.",
    quotes: [
      "you never saw me",
      "no logs. no trace.",
      "I was never here",
      "shadows keep secrets",
      "this chat leaves no footprints",
      "even the walls forget",
    ],
    acts: [
      { id: "flicker", ms: 1150 },
      {
        id: "turn",
        ms: 2250,
        glance: [["l", 100], ["r", 1050], [null, 1950]],
        pet: {
          rotate: [0, -5, -5, 5, 5, 0],
          x: [0, -2, -2, 2, 2, 0],
          transition: { duration: 2.2, times: [0, 0.15, 0.42, 0.57, 0.85, 1], ease: IN_OUT },
        },
      },
      { id: "dark", ms: 1100, face: [["dark", 0], [null, 750]] },
      { id: "vanish", ms: 1800, say: "now you don't…", face: [["dark", 300], [null, 1250]] },
      {
        id: "loom",
        ms: 1500,
        say: "I'll be watching the door",
        pet: { scale: [1, 1.08, 1.08, 1], transition: { duration: 1.4, times: [0, 0.28, 0.72, 1], ease: IN_OUT } },
      },
    ],
  },
  lookout: {
    id: "lookout",
    name: "The Lookout",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 250], ["r", 650], [null, 1050]] },
    arrival: "coast is clear…",
    quotes: [
      "coast is clear…",
      "nobody's peeking. promise.",
      "just reading. honest.",
      "I'll keep watch",
      "nothing in the papers",
      "no one followed you",
      "all quiet out here",
    ],
    acts: [
      { id: "lower", ms: 1950, say: "coast is clear…", glance: [["l", 450], ["r", 900], [null, 1400]] },
      { id: "rustle", ms: 1000 },
      SHIFTY,
      { id: "pageturn", ms: 900, say: "nothing in the papers" },
      {
        id: "sidle",
        ms: 1600,
        say: "just reading. honest.",
        glance: [["r", 300], [null, 1250]],
        pet: { x: [0, -7, -7, 0], transition: { duration: 1.5, times: [0, 0.25, 0.75, 1], ease: IN_OUT } },
      },
    ],
  },
  consigliere: {
    id: "consigliere",
    name: "The Consigliere",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 250], ["r", 650], [null, 1050]] },
    arrival: "between us…",
    quotes: [
      "between us…",
      "say no more",
      "a matter of discretion",
      "consider it forgotten",
      "off the record, of course",
      "my lips are sealed",
    ],
    acts: [
      { id: "brow", ms: 1100 },
      { id: "peek", ms: 1550, glance: [["up", 200], [null, 1250]] },
      { id: "glint", ms: 700 },
      {
        id: "nod",
        ms: 1300,
        say: "say no more",
        glance: [["down", 0], [null, 1000]],
        pet: { y: [0, 2.5, 0, 2.5, 0], transition: { duration: 1.2, ease: IN_OUT } },
      },
      { id: "tie", ms: 1100, say: "a matter of discretion", glance: [["down", 0], [null, 900]] },
    ],
  },
  informant: {
    id: "informant",
    name: "The Informant",
    land: true,
    entrance: { id: "enter", ms: 2600, glance: [["l", 200], ["r", 500], ["l", 800], [null, 1150]] },
    arrival: "psst… over here",
    quotes: [
      "psst… nobody's listening",
      "I wasn't here",
      "you didn't hear it from me",
      "keep it on the down-low",
      "no names, no records",
      "this never happened",
    ],
    acts: [
      { id: "shifty", ms: 1300, glance: [["l", 0], ["r", 330], ["l", 660], [null, 1000]] },
      { id: "tug", ms: 950 },
      { id: "brim", ms: 1150, glance: [["down", 150], [null, 900]] },
      {
        id: "lean",
        ms: 1700,
        say: "psst… nobody's listening",
        glance: [["r", 150], [null, 1350]],
        pet: { rotate: [0, 7, 7, 0], x: [0, 3, 3, 0], transition: { duration: 1.6, times: [0, 0.22, 0.78, 1], ease: IN_OUT } },
      },
      {
        id: "duck",
        ms: 1400,
        say: "I wasn't here",
        glance: [["l", 350], ["r", 700], [null, 1100]],
        pet: { y: [0, 4, 4, 0], transition: { duration: 1.3, times: [0, 0.25, 0.75, 1], ease: IN_OUT } },
      },
    ],
  },
};

/** Every persona id: the pool a new private chat draws from. */
export const PRIVATE_PERSONA_IDS = Object.keys(PRIVATE_PERSONAS) as PrivatePersonaId[];

/** Persona timings, in ms. */
export const PERSONA_TIMING = {
  /** After the hat starts dropping: the pet squashes as it lands. */
  land: 470,
  /** The lenses / tooth glint as the disguise settles. */
  glint: 520,
  /** The entrance glances and the arrival line start. */
  entrance: 1100,
  /** When the arrival line shows and hides, in ms from the entrance's start. */
  arrivalLine: [200, 2000] as [number, number],
  /** A change from one persona to another: the puff, once the old one has mostly left… */
  beat: 380,
  /** …and the new one's entrance, as the puff clears. */
  arrive: 700,
  /** The first idle act after arriving, then one every… */
  firstIdle: [4200, 5700] as [number, number],
  idleEvery: [6000, 9000] as [number, number],
} as const;
