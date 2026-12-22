/**
 * Brings a private persona to life on the new chat's pet (GreetingPet).
 *
 * - Wearing: when a persona is put on, its disguise arrives (each part's
 *   entrance), the pet squashes as a hat lands, the lenses glint, then it
 *   glances around and whispers one of its arrival lines. Taken off, the disguise's
 *   own exit plays. From one persona straight to another, the old one leaves
 *   first, a puff covers the change (`beat`), then the new one arrives.
 * - Idle acting: while the chat is idle (`quiet` false: nobody typing, no
 *   run), one of its acts every 6–9 s, each with one of its quotes, none
 *   repeated until all are said; an act with its own line says that one.
 * - Reduced motion: the disguise swaps in and out at once; no acting, no
 *   glances, no lines.
 *
 * It returns what the pet shows: the persona worn, the act playing (the
 * disguise parts' variant), the eye glance and face mode (styles/
 * private-pet.css), the line in the whisper bubble, the puff's key and the
 * controls for whole-pet moves.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useAnimationControls, useReducedMotion } from "framer-motion";

import { drawQuote } from "@/features/chat/lib/privatePersona";
import { PERSONA_TIMING, PRIVATE_PERSONAS } from "@/features/chat/lib/privatePersonas";
import type { PersonaAct, PersonaFaceMode, PersonaGlance, PrivatePersonaId } from "@/shared/lib/types";

type PersonaActing = {
  worn: PrivatePersonaId | null;
  act: string | null;
  glance: PersonaGlance | null;
  /** The face modes on now, space-separated (the persona's own and the act's). */
  face: string | null;
  line: string | null;
  /** Bumped for each change between two personas: mount a puff keyed by it (0: none yet). */
  beat: number;
  petControls: ReturnType<typeof useAnimationControls>;
  reduce: boolean;
};

/** A random delay in [min, max) ms. */
const between = ([min, max]: readonly [number, number]) => min + Math.random() * (max - min);

/** One of a list, at random. */
const anyOf = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)];

export function usePersonaActing({ persona, quiet }: { persona: PrivatePersonaId | null; quiet: boolean }): PersonaActing {
  const reduce = useReducedMotion() ?? false;
  const petControls = useAnimationControls();
  const [worn, setWorn] = useState<PrivatePersonaId | null>(persona);
  const [act, setAct] = useState<string | null>(null);
  const [glance, setGlance] = useState<PersonaGlance | null>(null);
  const [actFace, setActFace] = useState<PersonaFaceMode | null>(null);
  const [line, setLine] = useState<string | null>(null);
  const [beat, setBeat] = useState(0);

  // Every pending step of the current act (or change), cleared together.
  const timers = useRef<number[]>([]);
  const later = useCallback((fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  }, []);
  const clearTimers = useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);
  useEffect(() => clearTimers, [clearTimers]);

  // A change between personas runs on its own timers, so starting an act never
  // cancels it; a newer request cancels it (the effect's cleanup).
  useEffect(() => {
    if (persona === worn) return;
    if (!persona || !worn || reduce) {
      setWorn(persona);
      return;
    }
    setWorn(null);
    const ids = [
      window.setTimeout(() => setBeat((b) => b + 1), PERSONA_TIMING.beat),
      window.setTimeout(() => setWorn(persona), PERSONA_TIMING.arrive),
    ];
    return () => ids.forEach((id) => window.clearTimeout(id));
    // `worn` is read, not watched: only a new request starts a change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [persona, reduce]);

  /** Plays one act: its parts' variant, its glances and face, its whole-pet move and its line. */
  const play = useCallback(
    (a: PersonaAct, say: string | undefined, sayAt: readonly [number, number]) => {
      clearTimers();
      setAct(a.id);
      setGlance(null);
      setActFace(null);
      setLine(null);
      a.glance?.forEach(([g, t]) => later(() => setGlance(g), t));
      a.face?.forEach(([f, t]) => later(() => setActFace(f), t));
      if (a.pet) void petControls.start(a.pet);
      if (say) {
        later(() => setLine(say), sayAt[0]);
        later(() => setLine(null), sayAt[1]);
      }
      later(() => setAct(null), a.ms);
    },
    [clearTimers, later, petControls],
  );

  // Putting a persona on: land, glint, then the entrance with its arrival line.
  useEffect(() => {
    clearTimers();
    setAct(null);
    setGlance(null);
    setActFace(null);
    setLine(null);
    if (!worn || reduce) return;
    const persona = PRIVATE_PERSONAS[worn];
    if (persona.land) {
      later(() => {
        void petControls.start({ scaleX: [1, 1.045, 1], scaleY: [1, 0.94, 1], transition: { duration: 0.32, ease: "easeOut" } });
      }, PERSONA_TIMING.land);
    }
    later(() => setAct("glint"), PERSONA_TIMING.glint);
    later(() => play(persona.entrance, anyOf(persona.arrivals), PERSONA_TIMING.arrivalLine), PERSONA_TIMING.entrance);
  }, [worn, reduce, clearTimers, later, play, petControls]);

  // The beat of a change: the pet ducks into the puff.
  useEffect(() => {
    if (!beat || reduce) return;
    void petControls.start({ y: [0, 7, 0], scaleY: [1, 0.9, 1], scaleX: [1, 1.05, 1], transition: { duration: 0.4, ease: "easeInOut" } });
  }, [beat, reduce, petControls]);

  // Idle acting: one act every 6–9 s while nothing else is going on.
  const busy = useRef(false);
  busy.current = act !== null;
  // The quotes not yet said, per persona worn (a new persona starts a fresh bag).
  const bag = useRef<string[]>([]);
  useEffect(() => {
    bag.current = [];
  }, [worn]);
  useEffect(() => {
    if (!worn || reduce || quiet) return;
    const persona = PRIVATE_PERSONAS[worn];
    let last = "";
    let timer = 0;
    const next = (delay: number) => {
      timer = window.setTimeout(() => {
        if (!document.hidden && !busy.current) {
          const pool = persona.acts.filter((a) => a.id !== last);
          const a = pool[Math.floor(Math.random() * pool.length)];
          last = a.id;
          const drawn = drawQuote(bag.current, persona.quotes, a.say);
          bag.current = drawn.bag;
          play(a, drawn.line, [250, Math.max(a.ms + 500, 2000)]);
        }
        next(between(PERSONA_TIMING.idleEvery));
      }, delay);
    };
    next(between(PERSONA_TIMING.firstIdle));
    return () => window.clearTimeout(timer);
  }, [worn, reduce, quiet, play]);

  const face = [worn ? PRIVATE_PERSONAS[worn].face : undefined, actFace].filter(Boolean).join(" ") || null;
  return { worn, act, glance, face, line, beat, petControls, reduce };
}
